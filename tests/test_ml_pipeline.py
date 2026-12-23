"""The similar-periods model: its indicators, the periods it picks, and its replay of past days."""

from __future__ import annotations

import warnings
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest
from market_fixtures import ohlcv_from, random_walk

import backend.ml.service as ml_service
from backend.ml.features import FEATURE_COLUMNS, FEATURE_WARMUP_ROWS, compute_features
from backend.ml.model import (
    LOOKBACK,
    MIN_SEPARATION,
    NEIGHBORS,
    NotEnoughHistory,
    build_feature_table,
    find_similar_stretches,
    replay_midpoints,
    shrink_toward_no_change,
)
from backend.services.explanation import FEATURE_LABELS, tell_similar_periods


@pytest.fixture(autouse=True)
def empty_analysis_cache():
    ml_service.clear_analysis_cache()
    yield
    ml_service.clear_analysis_cache()


def _prices(days: int = 420) -> tuple[pd.Series, pd.DataFrame]:
    close = random_walk(days, seed=7)
    return close, ohlcv_from(close)


# --- Indicators -------------------------------------------------------------


def test_every_indicator_is_computed_and_has_a_label() -> None:
    features = compute_features(_prices()[1])

    assert set(FEATURE_COLUMNS) <= set(features.columns)
    assert features["rsi_14"].between(0.0, 100.0).all()
    assert set(FEATURE_LABELS) == set(FEATURE_COLUMNS)


def test_warmup_rows_are_removed_instead_of_filled() -> None:
    _, ohlcv = _prices(200)
    features = compute_features(ohlcv)

    assert features.index[0] == ohlcv.index[FEATURE_WARMUP_ROWS]
    assert not features.isna().any().any()
    # Equal values would mean a half-warm average was carried forward.
    assert features.iloc[0]["sma_50"] != features.iloc[0]["sma_5"]


def test_indicators_use_no_later_day() -> None:
    _, ohlcv = _prices(300)
    full, early = compute_features(ohlcv), compute_features(ohlcv.iloc[:200])

    pd.testing.assert_frame_equal(full.loc[early.index], early)


def test_close_only_input_works_without_volume_warnings() -> None:
    close, _ = _prices(240)
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        features = compute_features(close.to_frame("Close"))

    assert not features.empty and not features.isna().any().any()
    assert (features["volume_change_5"] == 0).all()
    assert (features["volume_zscore_20"] == 0).all()


@pytest.mark.parametrize("closes, rsi", [(np.full(80, 5.0), 50.0), (np.arange(1.0, 81.0), 100.0)])
def test_rsi_is_defined_when_prices_only_rise_or_stand_still(closes, rsi) -> None:
    index = pd.bdate_range("2024-01-02", periods=80)
    features = compute_features(pd.DataFrame({"Close": closes}, index=index))

    assert (features["rsi_14"] == rsi).all()


# --- Choosing periods -------------------------------------------------------


def test_similar_periods_are_distinct_sorted_and_finished_before_today() -> None:
    close, ohlcv = _prices()
    horizon = 30
    result = find_similar_stretches(build_feature_table(close, ohlcv), horizon)

    ends = np.array([stretch.last_row for stretch in result.stretches])
    distances = [stretch.distance for stretch in result.stretches]
    assert 1 < len(ends) <= NEIGHBORS
    assert np.diff(np.sort(ends)).min() >= MIN_SEPARATION
    assert distances == sorted(distances)
    assert ends.max() + horizon < len(close)
    assert all(s.last_row - s.first_row == LOOKBACK - 1 for s in result.stretches)


def test_path_is_what_really_followed_the_period() -> None:
    close, ohlcv = _prices()
    result = find_similar_stretches(build_feature_table(close, ohlcv), 10)

    for stretch in result.stretches:
        after = close.iloc[stretch.last_row + 1 : stretch.last_row + 11].to_numpy()
        assert stretch.path == pytest.approx(after / close.iloc[stretch.last_row] - 1)


def test_a_repeated_pattern_is_recognised() -> None:
    # The same 100 days three times: the closest match to today is exactly one cycle ago.
    steps = np.random.default_rng(1).normal(0, 0.02, 100)
    close = pd.Series(
        100 * np.exp(np.cumsum(np.tile(steps - steps.mean(), 4))),
        index=pd.bdate_range("2024-01-02", periods=400),
    )
    result = find_similar_stretches(build_feature_table(close), 20)

    assert result.stretches[0].last_row == 399 - 100


def test_too_little_history_is_refused() -> None:
    close, ohlcv = _prices(130)
    with pytest.raises(NotEnoughHistory):
        find_similar_stretches(build_feature_table(close, ohlcv), 30)
    with pytest.raises(NotEnoughHistory):
        ml_service.analyse_similar_periods(close, ohlcv, 7)


def test_shrinkage_drops_noise_and_keeps_consistent_signal() -> None:
    weights = np.full(12, 1.0 / 12)
    noisy = np.array([[0.08], [-0.09], [0.07], [-0.06], [0.1], [-0.1]] * 2)
    consistent = np.array([[0.031], [0.029], [0.030], [0.032], [0.028], [0.030]] * 2)

    assert shrink_toward_no_change(noisy, weights, weights @ noisy)[0] == 0.0
    assert shrink_toward_no_change(consistent, weights, weights @ consistent)[0] == pytest.approx(
        0.030, rel=0.01
    )


# --- Replay of past days ----------------------------------------------------


def test_replay_gives_what_the_model_would_have_said_that_day() -> None:
    close, ohlcv = _prices()
    replay = replay_midpoints(build_feature_table(close, ohlcv), 14)

    assert replay is not None
    for index in (0, len(replay.origins) // 2, -1):
        known = replay.origins[index] + 1
        that_day = find_similar_stretches(
            build_feature_table(close.iloc[:known], ohlcv.iloc[:known]), 14
        )
        assert replay.centers[index] == pytest.approx(that_day.center, abs=1e-12)


def test_replay_leaves_room_for_the_outcome_and_needs_enough_past() -> None:
    close, ohlcv = _prices()
    replay = replay_midpoints(build_feature_table(close, ohlcv), 30)

    assert replay is not None
    assert replay.origins[-1] == len(close) - 1 - 30
    assert (np.diff(replay.origins) > 0).all()
    assert replay_midpoints(build_feature_table(close.iloc[:200], ohlcv.iloc[:200]), 30) is None


# --- Caching ----------------------------------------------------------------


def _count_searches(monkeypatch) -> list[int]:
    calls: list[int] = []
    original = ml_service.find_similar_stretches

    def counted(table, horizon):
        calls.append(horizon)
        return original(table, horizon)

    monkeypatch.setattr(ml_service, "find_similar_stretches", counted)
    return calls


def test_analysis_is_reused_per_horizon(monkeypatch) -> None:
    calls = _count_searches(monkeypatch)
    close, ohlcv = _prices(260)

    for horizon in (7, 7, 14, 7):
        ml_service.analyse_similar_periods(close, ohlcv, horizon)

    assert calls == [7, 14]


@pytest.mark.parametrize("column, position", [("Close", -1), ("Close", 20), ("Volume", 20)])
def test_analysis_is_redone_when_the_provider_corrects_a_value(
    monkeypatch, column, position
) -> None:
    calls = _count_searches(monkeypatch)
    close, ohlcv = _prices(260)
    corrected = ohlcv.copy()
    corrected.iloc[position, corrected.columns.get_loc(column)] *= 1.05

    ml_service.analyse_similar_periods(close, ohlcv, 7)
    ml_service.analyse_similar_periods(corrected["Close"], corrected, 7)

    assert calls == [7, 7]


def test_analysis_cache_is_bounded(monkeypatch) -> None:
    monkeypatch.setattr(ml_service, "MAX_CACHED_ANALYSES", 2)
    close, ohlcv = _prices(260)
    for horizon in (7, 8, 9):
        ml_service.analyse_similar_periods(close, ohlcv, horizon)

    assert [key[0] for key in ml_service._analyses] == [8, 9]


# --- Words ------------------------------------------------------------------


def test_narrative_counts_periods_and_names_the_right_kind_of_day() -> None:
    close, ohlcv = _prices()
    result = find_similar_stretches(build_feature_table(close, ohlcv), 10)
    higher = sum(stretch.path[-1] > 0 for stretch in result.stretches)

    stock = tell_similar_periods(result, 10, "stock")
    assert f"Of the {len(result.stretches)} stretches" in stock
    assert f"{higher} ended higher 10 trading days later" in stock
    assert "trading days" not in tell_similar_periods(result, 10, "crypto")


@pytest.mark.parametrize(
    ("mean_return", "sentence"),
    [
        (0.0004, "On average they ended about where they started, "),
        (-0.0004, "On average they ended about where they started, "),
        (0.0006, "On average they gained 0.1%, "),
        (-0.012, "On average they lost 1.2%, "),
    ],
)
def test_narrative_never_speaks_of_a_gain_or_loss_of_nothing(mean_return, sentence) -> None:
    close, ohlcv = _prices()
    result = find_similar_stretches(build_feature_table(close, ohlcv), 10)
    assert sentence in tell_similar_periods(replace(result, mean_return=mean_return), 10, "stock")


@pytest.mark.parametrize(
    ("last_move", "mean_return", "told"),
    [
        (-0.078, -0.078, "ended lower 45 trading days later. It lost 7.8%."),
        (0.031, 0.031, "ended higher 45 trading days later. It gained 3.1%."),
        (0.0, 0.0, "ended about where it started 45 trading days later."),
    ],
)
def test_narrative_of_a_single_period_speaks_of_one(last_move, mean_return, told) -> None:
    # Regression: "Of the 1 stretches most like the last 60 trading days, 0 ended higher".
    close, ohlcv = _prices()
    result = find_similar_stretches(build_feature_table(close, ohlcv), 10)
    only = replace(result.stretches[0], path=np.array([last_move]))
    one = replace(
        result,
        stretches=(only,),
        share_higher=float(last_move > 0),
        mean_return=mean_return,
        shrunk_toward_no_change=False,
    )
    assert tell_similar_periods(one, 45, "stock") == (
        f"The one stretch most like the last 60 trading days {told}"
    )
