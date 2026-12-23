"""The opening tells what the current engine would have drawn on 19 February 2020.

These tests recompute that from the stored closes, so a change of the engine cannot leave an
outdated story behind. After such a change, run scripts/build_opening.py again.
"""

from __future__ import annotations

import json
import re
from datetime import date
from typing import Any

import numpy as np
import pandas as pd
import pytest

from backend.services.range_forecast import backtest_range, forecast_range
from backend.services.trading_calendar import exchange_for, is_session
from scripts.build_opening import HORIZON, OUTPUT, REPLAY_DAY, module_text, replay

# The stored closes are rounded to 0.01%, which moves the edges a little.
ROUNDING = 0.03


@pytest.fixture(scope="module")
def stored() -> dict[str, Any]:
    fields = re.findall(r"^  (\w+): (.+),$", OUTPUT.read_text(encoding="utf-8"), re.MULTILINE)
    return {name: json.loads(value) for name, value in fields}


@pytest.fixture(scope="module")
def past(stored: dict[str, Any]) -> np.ndarray:
    return 1.0 + np.array(stored["past"], dtype=np.float64) / 100.0


def test_the_engine_still_draws_the_stored_range(stored: dict[str, Any], past: np.ndarray) -> None:
    ranges = forecast_range(past, stored["horizon"], "stock").ranges

    assert {str(level) for level in ranges} == set(stored["edges"])
    for level, edges in ranges.items():
        for name, edge in zip(("lower", "upper"), edges, strict=True):
            expected = stored["edges"][str(level)][name]
            assert (edge - 1.0) * 100.0 == pytest.approx(expected, abs=ROUNDING), (level, name)


def test_the_hold_rate_before_the_replay_day_is_measured(
    stored: dict[str, Any], past: np.ndarray
) -> None:
    tests = backtest_range(past, stored["horizon"], "stock")

    assert tests is not None
    assert tests.windows == stored["heldBefore"]["tests"]
    assert tests.independent_windows == stored["heldBefore"]["independent"]
    assert tests.held[80] == pytest.approx(stored["heldBefore"]["share"], abs=0.002)


def test_the_facts_follow_from_the_recomputed_range(
    stored: dict[str, Any], past: np.ndarray
) -> None:
    after = 1.0 + np.array(stored["after"]) / 100.0
    ranges = forecast_range(past, stored["horizon"], "stock").ranges
    outside = {level: (after < low) | (after > high) for level, (low, high) in ranges.items()}

    assert int(np.argmax(outside[80])) + 1 == stored["firstOutside"]["80"] == 2
    assert int(np.argmax(outside[95])) + 1 == stored["firstOutside"]["95"] == 3
    assert int(outside[80].sum()) == stored["daysOutside"] == 29
    low = int(np.argmin(after))
    assert low + 1 == stored["low"]["day"]
    assert stored["afterDays"][low] == "2020-03-23"
    assert stored["afterDays"][stored["firstOutside"]["80"] - 1] == "2020-02-21"


def test_the_days_are_trading_days(stored: dict[str, Any]) -> None:
    days = [date.fromisoformat(day) for day in stored["pastDays"] + stored["afterDays"]]

    assert days == sorted(set(days))
    exchange = exchange_for(stored["symbol"], "stock")
    assert exchange is not None
    assert all(is_session(day, exchange) for day in days)
    assert stored["pastDays"][-1] == stored["day"] == REPLAY_DAY.isoformat()


def test_the_module_has_percentages_and_no_dollar_prices(stored: dict[str, Any]) -> None:
    text = OUTPUT.read_text(encoding="utf-8")

    assert stored["past"][-1] == 0
    assert "$" not in text
    assert "percentage above or below the close" in text
    assert module_text(stored) == text


def _bars(sessions_after: int) -> pd.Series:
    index = pd.bdate_range(end=pd.Timestamp(REPLAY_DAY), periods=500)
    later = pd.bdate_range(start=pd.Timestamp(REPLAY_DAY), periods=sessions_after + 1)[1:]
    steps = np.random.default_rng(3).normal(0.0, 0.01, len(index) + len(later))
    return pd.Series(100.0 * np.exp(np.cumsum(steps)), index=index.append(later))


def test_prices_after_the_replay_day_do_not_change_the_forecast() -> None:
    close = _bars(HORIZON)
    crash = close.where(close.index <= pd.Timestamp(REPLAY_DAY), close * 0.5)

    calm, fallen = replay(close), replay(crash)

    assert fallen["edges"] == calm["edges"]
    assert fallen["heldBefore"] == calm["heldBefore"]
    assert fallen["firstOutside"] == {"80": 1, "95": 1}
    assert fallen["daysOutside"] == HORIZON


def test_bars_that_end_too_early_are_refused() -> None:
    with pytest.raises(ValueError, match="sessions after it"):
        replay(_bars(HORIZON - 1))
