"""The volatility range: its shape, its honesty about the past, and the frozen constants."""

from __future__ import annotations

import numpy as np
import pytest

from backend.services.range_forecast import (
    MIN_TRAIN_ROWS,
    MULTIPLIERS,
    backtest_range,
    forecast_range,
    measure_volatility,
)


def _walk(days: int = 500, daily: float = 0.01, seed: int = 3, drift: float = 0.0) -> np.ndarray:
    steps = np.random.default_rng(seed).normal(drift, daily, days)
    return 100 * np.exp(np.cumsum(steps))


def test_midpoint_is_the_last_price_and_ranges_are_nested() -> None:
    close = _walk()
    result = forecast_range(close, 30, "stock")
    assert result.center == pytest.approx(np.full(30, close[-1]))
    lower_80, upper_80 = result.ranges[80]
    assert (result.ranges[95][0] < lower_80).all() and (lower_80 < result.ranges[50][0]).all()
    assert (result.ranges[50][1] < upper_80).all() and (upper_80 < result.ranges[95][1]).all()


def test_range_grows_with_the_square_root_of_time() -> None:
    _, upper = forecast_range(_walk(), 28, "stock").ranges[80]
    moves = np.log(upper / _walk()[-1])
    assert moves[27] == pytest.approx(2 * moves[6])


def test_known_volatility_is_recovered() -> None:
    assert measure_volatility(_walk(daily=0.02), "crypto").sigma == pytest.approx(0.02, rel=0.2)


def test_a_recent_fall_widens_the_range_for_stocks_only() -> None:
    fall = np.exp(np.cumsum(np.concatenate([np.tile([0.01, -0.01], 200), np.full(15, -0.01)])))
    assert measure_volatility(fall, "stock").fall_factor > 1.05
    assert measure_volatility(fall, "crypto").fall_factor == 1.0


def test_midpoint_can_be_supplied() -> None:
    close = _walk()
    path = np.linspace(0.001, 0.02, 10)
    result = forecast_range(close, 10, "stock", path)
    assert result.center == pytest.approx(close[-1] * np.exp(path))
    with pytest.raises(ValueError):
        forecast_range(close, 12, "stock", path)


def test_backtest_uses_no_later_price() -> None:
    # Changing the future of the last test window must not change any earlier window.
    close = _walk()
    changed = close.copy()
    changed[-30:] *= 1.5
    before, after = backtest_range(close, 30, "stock"), backtest_range(changed, 30, "stock")
    assert before is not None and after is not None
    untouched = before.origins + 30 < len(close) - 30
    assert (before.moves[untouched] == after.moves[untouched]).all()


def test_backtest_scores_every_past_day() -> None:
    close = _walk(days=500)
    result = backtest_range(close, 30, "stock")
    assert result is not None
    assert result.windows == 500 - 30 - MIN_TRAIN_ROWS + 1
    assert result.origins[-1] == 500 - 1 - 30
    assert result.independent_windows == 1 + (result.windows - 1) // 30
    assert result.held[80] == pytest.approx(np.mean(np.abs(result.moves) <= 1))


def test_range_holds_about_as_often_as_intended_on_steady_prices() -> None:
    held = [backtest_range(_walk(seed=seed), 14, "crypto") for seed in range(12)]
    average = {level: np.mean([r.held[level] for r in held if r]) for level in MULTIPLIERS}
    assert average[50] == pytest.approx(0.5, abs=0.06)
    assert average[80] == pytest.approx(0.8, abs=0.05)
    assert average[95] == pytest.approx(0.97, abs=0.03)


def test_too_short_or_broken_history_is_refused() -> None:
    assert backtest_range(_walk(days=160), 30, "stock") is None
    for bad in (_walk(days=20), np.append(_walk(), np.nan), np.append(_walk(), 0.0)):
        with pytest.raises(ValueError):
            forecast_range(bad, 30, "stock")


def test_flat_prices_still_get_a_range() -> None:
    lower, upper = forecast_range(np.full(200, 5.0), 7, "stock").ranges[80]
    assert (lower < 5.0).all() and (upper > 5.0).all()


def test_frozen_study_result_is_reproduced() -> None:
    # Hand-computed from the published formula; guards against silent changes to a constant.
    close = 100 * np.exp(np.cumsum(np.tile([0.02, -0.02], 60)))
    move = np.sqrt(np.pi / 2) * 0.02
    volatility = measure_volatility(close, "crypto")
    assert volatility.sigma == pytest.approx(move)
    assert forecast_range(close, 4, "crypto").ranges[80][1][3] == pytest.approx(
        close[-1] * np.exp(1.34 * move * 2)
    )
