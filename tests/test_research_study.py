"""The published range study: its summary follows from its results, and it scored what ships."""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import pytest

from backend.services import range_forecast, yahoo

ROOT = Path(__file__).resolve().parents[1]
STUDY = ROOT / "research" / "2026-12-range-study"
PROTOCOL_SHA256 = "1a2b5d2fb12b543eaaa247e0d79ab20f3519d28158e787bed4ea147793cf2df1"
ADDED_LATER = "\n---\n\n# Added after the holdout was scored\n"
sys.path.insert(0, str(STUDY))

import draw_figures  # noqa: E402
import run_study  # noqa: E402
import study_data  # noqa: E402
from check_range import second_sigma  # noqa: E402
from study_engines import shipped_range  # noqa: E402
from study_scores import Outcome, interval_score, mean, ratio  # noqa: E402
from study_summary import summarize  # noqa: E402


def _results(name: str) -> pd.DataFrame:
    return pd.read_csv(STUDY / "results" / f"{name}.csv")


@pytest.fixture(scope="module")
def summary() -> dict[str, Any]:
    return json.loads((STUDY / "results" / "summary.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def forecasts() -> pd.DataFrame:
    return _results("forecasts")


def _made_up_prices(rows: int, seed: int = 5) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    close = 50 * np.exp(np.cumsum(rng.standard_t(5, rows) * 0.01))
    return pd.DataFrame(
        {
            "Open": close * 0.999,
            "High": close * 1.008,
            "Low": close * 0.993,
            "Close": close,
            "Volume": rng.integers(1_000, 9_000, rows).astype(float),
        },
        index=pd.bdate_range(end="2026-12-18", periods=rows),
    )


def test_the_summary_follows_from_the_published_results(
    summary: dict[str, Any], forecasts: pd.DataFrame
) -> None:
    again = summarize(_results("days"), forecasts, _results("gates"))
    assert json.loads(json.dumps(again)) == summary


def test_the_headline_numbers_can_be_recomputed_by_hand(
    summary: dict[str, Any], forecasts: pd.DataFrame
) -> None:
    after = forecasts[forecasts["date"] >= "2022"]
    found = summary["after_2021"]
    assert len(after) == 3 * found["past_days"] == 3 * 2_831
    assert after["symbol"].nunique() == found["assets"] == 48
    held = (after["held_80"] / after["horizon"]).mean()
    assert held == pytest.approx(found["range"]["held"]["80"][0], abs=1e-4)
    old = after["score_similar"].where(~after["symbol"].str.endswith("-USD"), after["score_trend"])
    assert after["score_range"].mean() / old.mean() == pytest.approx(
        found["range"]["score_vs"]["old_default"][0], abs=1e-4
    )
    assert after["miss_similar"].mean() / after["miss_last"].mean() == pytest.approx(
        found["midpoints"]["similar"]["miss_vs_last_price"][0], abs=1e-4
    )


def test_the_shipped_constants_are_the_frozen_ones() -> None:
    frozen = json.loads((STUDY / "frozen.json").read_text(encoding="utf-8"))["primary"]
    assert range_forecast.DECAY == frozen["decay"]
    assert range_forecast.RECENT_WEIGHT == frozen["recent_weight"]
    assert range_forecast.FALL_SENSITIVITY == frozen["fall_sensitivity"]
    assert range_forecast.FALL_CAP == frozen["fall_cap"]
    assert range_forecast.MULTIPLIERS == {
        int(level): value for level, value in frozen["multipliers"].items()
    }


def test_the_frozen_protocol_is_unchanged() -> None:
    text = (STUDY / "protocol.md").read_text(encoding="utf-8")
    frozen, marker, _ = text.partition(ADDED_LATER)
    assert marker
    # read_text turned any Windows line endings back into the ones that were hashed.
    assert hashlib.sha256(frozen.encode()).hexdigest() == PROTOCOL_SHA256


def test_the_unseen_assets_were_drawn_by_lot() -> None:
    rng = np.random.default_rng(20261222)
    stocks = rng.choice(sorted(study_data.STOCKS), 6, replace=False)
    crypto = rng.choice(sorted(study_data.CRYPTO), 2, replace=False)
    assert {*stocks.tolist(), *crypto.tolist()} == set(study_data.UNSEEN)


@pytest.mark.parametrize("asset_type", ["stock", "crypto"])
def test_a_second_implementation_gives_the_shipped_range(asset_type: Any) -> None:
    close = _made_up_prices(501)["Close"].to_numpy()
    sigma = second_sigma(close, asset_type == "stock")
    lower, upper = shipped_range(close, 30, asset_type)[80]
    expected = 1.34 * sigma * np.sqrt(np.arange(1, 31))
    np.testing.assert_allclose(upper, expected, rtol=1e-9)
    np.testing.assert_allclose(lower, -expected, rtol=1e-9)


def test_the_interval_score_charges_width_and_ten_times_the_miss() -> None:
    lower, upper = np.array([-1.0, -1.0]), np.array([1.0, 1.0])
    scores = interval_score(lower, upper, np.array([0.5, 1.5]))
    np.testing.assert_allclose(scores, [2.0, 7.0])
    seen = Outcome(moves=np.array([0.5, 1.5]), usual=np.array([1.0, 2.0]))
    assert seen.score(lower, upper) == pytest.approx((2.0 + 3.5) / 2)
    assert seen.days_held(lower, upper) == 1


def test_intervals_come_from_dates_and_not_from_single_forecasts() -> None:
    rng = np.random.default_rng(1)
    by_date = rng.normal(size=60)
    once, many = (
        mean(by_date, np.arange(60)),
        mean(np.repeat(by_date, 40), np.repeat(range(60), 40)),
    )
    # Forty assets that move as one say no more than one asset.
    np.testing.assert_allclose(once, many)
    assert ratio(by_date**2 + 1, by_date**2 + 1, np.arange(60)) == pytest.approx((1, 1, 1))


def test_the_rerun_scores_every_past_day_of_an_asset(tmp_path: Path) -> None:
    prices = _made_up_prices(640)
    prices.to_csv(tmp_path / "AMD.csv")
    days, details = run_study.run_asset(tmp_path, False, ("after_2021", "AMD"))
    assert len(days) >= 3
    assert len(details) == 3 * len(days)
    assert set(details[0]) == set(_results("forecasts").columns)
    assert set(days[0]) == set(_results("days").columns)
    gates, _ = run_study.run_asset(tmp_path, True, ("after_2021", "AMD"))
    assert set(gates[0]) == set(_results("gates").columns)


def test_downloaded_prices_can_be_read_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    prices = _made_up_prices(30)
    monkeypatch.setattr(study_data, "SYMBOLS", ("AMD",))
    monkeypatch.setattr(yahoo, "fetch_daily_bars", lambda *_, **__: yahoo.DailyBars(frame=prices))
    study_data.download_prices(tmp_path)
    pd.testing.assert_frame_equal(
        study_data.load_prices(tmp_path, "AMD"), prices, check_freq=False, check_names=False
    )


def test_the_figures_follow_from_the_summary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(draw_figures, "FIGURES", tmp_path)
    draw_figures.main()
    for drawn in tmp_path.glob("*.svg"):
        published = STUDY / "figures" / drawn.name
        assert drawn.read_text(encoding="utf-8") == published.read_text(encoding="utf-8")
    assert len(list(tmp_path.glob("*.svg"))) == 2
