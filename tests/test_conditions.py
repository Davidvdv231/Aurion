from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from backend.services.conditions import measure_conditions


def _prices(daily_moves: list[float]) -> pd.Series:
    signs = np.where(np.arange(len(daily_moves)) % 2 == 0, 1.0, -1.0)
    closes = 100 * np.exp(np.cumsum(np.array(daily_moves) * signs))
    return pd.Series(closes, index=pd.bdate_range("2025-01-01", periods=len(closes)))


@pytest.mark.parametrize(("recent_move", "state"), [(0.002, "calm"), (0.05, "turbulent")])
def test_recent_volatility_is_ranked_against_the_assets_own_past(
    recent_move: float, state: str
) -> None:
    conditions = measure_conditions(_prices([0.01] * 200 + [recent_move] * 25))
    assert conditions is not None
    assert conditions.state == state
    assert conditions.daily_move_pct == pytest.approx(recent_move * 100, rel=0.05)


def test_volatility_in_the_middle_of_its_past_range_is_typical() -> None:
    conditions = measure_conditions(_prices([0.005] * 100 + [0.02] * 100 + [0.01] * 25))
    assert conditions is not None
    assert conditions.state == "typical"
    assert conditions.compared_days == 204


def test_short_history_has_no_verdict() -> None:
    assert measure_conditions(_prices([0.01] * 70)) is None


def test_flat_prices_do_not_divide_by_zero() -> None:
    flat = pd.Series([5.0] * 200, index=pd.bdate_range("2025-01-01", periods=200))
    conditions = measure_conditions(flat)
    assert conditions is not None
    assert conditions.state == "calm"
    assert conditions.daily_move_pct == 0.0
