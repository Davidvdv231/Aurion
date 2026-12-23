"""How a forecast is judged: verdicts, checks, and which midpoint is served."""

from __future__ import annotations

import numpy as np
import pytest
from market_fixtures import random_walk
from test_prediction_service import service_settings

from backend.services.assessment import (
    check_similar_periods,
    compare_midpoints,
    evaluate,
    first_failure,
    judge_range,
)
from backend.services.range_forecast import RangeBacktest, backtest_range, score_forecasts


def _scores(*, mape: float = 4.0, direction: float | None = 0.55, windows: int = 10):
    return RangeBacktest(
        origins=np.arange(windows * 30),
        moves=np.zeros((windows * 30, 30)),
        independent_windows=windows,
        held={50: 0.5, 80: 0.8, 95: 0.95},
        mae=1.0,
        rmse=1.5,
        mape=mape,
        directional_accuracy=direction,
    )


LAST_PRICE = _scores(mape=4.0, direction=None)


@pytest.mark.parametrize(
    "held, windows, verdict",
    [
        (0.80, 12, "as_intended"),
        # One standard error is 11.5 points for 12 windows and 5.3 points for 57.
        (0.69, 12, "as_intended"),
        (0.68, 12, "too_narrow"),
        (0.92, 12, "too_wide"),
        (0.74, 57, "too_narrow"),
        (0.99, 0, "untested"),
    ],
)
def test_range_verdict_allows_for_luck(held, windows, verdict) -> None:
    assert judge_range(held, windows) == verdict


@pytest.mark.parametrize(
    "similar, code",
    [
        (None, "model_validation_insufficient"),
        (_scores(windows=2), "model_validation_insufficient"),
        (_scores(direction=0.44), "model_quality_insufficient"),
        (_scores(mape=4.01), "model_baseline_underperforming"),
    ],
)
def test_each_failed_check_has_its_own_code(similar, code) -> None:
    failure = first_failure(check_similar_periods(similar, LAST_PRICE, service_settings()))
    assert failure is not None and failure.code == code
    assert "last price" in failure.message


def test_midpoint_that_passes_every_check_is_accepted() -> None:
    checks = check_similar_periods(_scores(mape=4.0), LAST_PRICE, service_settings())
    assert [check.code for check in checks] == [
        "validation_windows",
        "directional_accuracy",
        "error_vs_no_change",
    ]
    assert first_failure(checks) is None


def test_configured_thresholds_are_used() -> None:
    strict = service_settings(ml_min_directional_accuracy=0.6)
    lenient = service_settings(ml_max_mape_vs_baseline=1.5)
    assert first_failure(check_similar_periods(_scores(), LAST_PRICE, strict)) is not None
    assert first_failure(check_similar_periods(_scores(mape=5.9), LAST_PRICE, lenient)) is None


@pytest.mark.parametrize("mape, passes", [(0.0, True), (0.1, False)])
def test_price_that_never_moved_cannot_be_improved_on(mape, passes) -> None:
    checks = check_similar_periods(_scores(mape=mape), _scores(mape=0.0), service_settings())
    assert checks[-1].passed is passes


def test_last_price_midpoint_claims_no_direction() -> None:
    result = evaluate(LAST_PRICE, LAST_PRICE)
    assert result.directional_accuracy is None
    assert result.beats_no_change is None
    assert result.mape == result.no_change_mape == 4.0


def test_similar_periods_are_compared_with_the_last_price() -> None:
    assert evaluate(_scores(mape=3.9), LAST_PRICE).beats_no_change is True
    assert evaluate(_scores(mape=4.0), LAST_PRICE).beats_no_change is False


def test_untested_forecast_says_so() -> None:
    result = evaluate(None, None)
    assert result.range_verdict == "untested"
    assert result.validation_windows == 0
    assert result.range_held is None
    assert result.range_held_last_day is None


def test_comparison_marks_exactly_one_midpoint_as_served() -> None:
    for similar_served in (True, False):
        rows = compare_midpoints(_scores(), LAST_PRICE, similar_served=similar_served)
        assert [row.served for row in rows] == [not similar_served, similar_served]
    assert compare_midpoints(None, None, similar_served=False) == []


def test_flat_midpoints_score_the_same_as_the_last_price() -> None:
    close = random_walk().to_numpy()
    past = backtest_range(close, 14, "stock")
    assert past is not None
    flat = score_forecasts(close, 14, "stock", past.origins, np.zeros((past.windows, 14)))
    assert flat.mape == past.mape and flat.held == past.held
    # A forecast that picks no direction is right half the time.
    assert flat.directional_accuracy == 0.5 and past.directional_accuracy is None


def test_direction_is_scored_against_the_starting_price() -> None:
    close = 100 * np.exp(0.001 * np.arange(200))
    origins = np.array([100, 120])
    up = np.tile(0.001 * np.arange(1, 11), (2, 1))
    assert score_forecasts(close, 10, "stock", origins, up).directional_accuracy == 1.0
    assert score_forecasts(close, 10, "stock", origins, -up).directional_accuracy == 0.0
    assert score_forecasts(close, 10, "stock", origins, up).mape == pytest.approx(0.0, abs=1e-9)
