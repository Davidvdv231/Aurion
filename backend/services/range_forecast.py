"""How far a price could move: a volatility range around a midpoint, and how often it held.

The volatility of one day, sigma, blends how much the price moved lately with how much it usually
moves. For stocks a recent fall widens it, because falls are followed by larger moves there. The
range after n days is sigma * sqrt(n) times a multiplier, in log prices.

The constants were fitted on 39 assets from 2015 to 2021 and frozen before they were scored on 2022
to 2026. See research/2026-12-range-study before changing one.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

import numpy as np
from numpy.typing import NDArray

from backend.ticker_catalog import AssetType

FloatArray = NDArray[np.float64]
IntArray = NDArray[np.int64]

DECAY: Final = 0.94
RECENT_WEIGHT: Final = 0.60
FALL_SENSITIVITY: Final = 0.50
FALL_CAP: Final = 0.60
SEED_ROWS: Final = 20
MIN_SIGMA: Final = 1e-4
# Turns a mean absolute move into a standard deviation under a normal law. It only sets the unit.
ABS_TO_STD: Final = float(np.sqrt(np.pi / 2.0))
RANGE_LEVEL: Final = 80
# How many sigmas hold 50, 80 and 95% of moves.
MULTIPLIERS: Final[dict[int, float]] = {50: 0.67, 80: 1.34, 95: 2.39}
# Rows needed before a past day may be scored.
MIN_TRAIN_ROWS: Final = 140


@dataclass(frozen=True, slots=True)
class Volatility:
    """The volatility of one day, and what it was made from. All as fractions of the price."""

    sigma: float
    recent_move: float
    usual_move: float
    # 1.06: a recent fall made the range 6% wider.
    fall_factor: float


@dataclass(frozen=True, slots=True)
class RangeForecast:
    """Prices for days 1..horizon. `ranges` maps 50, 80 and 95 to (lower, upper)."""

    center: FloatArray
    ranges: dict[int, tuple[FloatArray, FloatArray]]
    volatility: Volatility


@dataclass(frozen=True, slots=True)
class RangeBacktest:
    """A forecast drawn on many past days and compared with what followed."""

    # Row of the close each past forecast started from, oldest first.
    origins: IntArray
    # (windows, horizon): distance from the midpoint in units of the 80% range edge. Beyond 1 or
    # -1 is a miss.
    moves: FloatArray
    # How many windows fit side by side. Neighbours overlap almost entirely.
    independent_windows: int
    held: dict[int, float]
    mae: float
    rmse: float
    mape: float
    # Share of days on the forecast side of the starting price. None for a flat midpoint.
    directional_accuracy: float | None

    @property
    def windows(self) -> int:
        return len(self.origins)

    @property
    def held_by_day(self) -> FloatArray:
        """The share of the 80% ranges that held one day ahead, two days ahead, and so on."""
        return np.asarray((np.abs(self.moves) <= 1).mean(axis=0), dtype=np.float64)


@dataclass(frozen=True, slots=True)
class _VolatilityPath:
    """Volatility as it would have been measured on each row, from rows up to that row."""

    sigma: FloatArray
    recent: FloatArray
    usual: FloatArray
    fall_factor: FloatArray


def _checked_prices(close: FloatArray) -> FloatArray:
    prices = np.asarray(close, dtype=np.float64)
    if len(prices) <= SEED_ROWS or not np.isfinite(prices).all() or (prices <= 0).any():
        raise ValueError(f"A range needs more than {SEED_ROWS} finite, strictly positive prices.")
    return prices


def _exponential_average(values: FloatArray) -> FloatArray:
    """Exponential average, seeded with the plain mean of the first rows."""
    level = float(values[:SEED_ROWS].mean())
    averages = np.full(len(values), level, dtype=np.float64)
    for row, value in enumerate(values[SEED_ROWS:].tolist(), start=SEED_ROWS):
        level = DECAY * level + (1.0 - DECAY) * value
        averages[row] = level
    return averages


def _volatility_path(prices: FloatArray, asset_type: AssetType) -> _VolatilityPath:
    returns = np.diff(np.log(prices))
    sizes = np.abs(returns)
    recent = np.maximum(ABS_TO_STD * _exponential_average(sizes), MIN_SIGMA)
    usual = np.maximum(ABS_TO_STD * np.cumsum(sizes) / np.arange(1, len(sizes) + 1), MIN_SIGMA)
    if asset_type == "stock":
        drift = np.clip(_exponential_average(returns) / usual, -FALL_CAP, FALL_CAP)
        fall_factor = np.exp(-FALL_SENSITIVITY * drift)
    else:
        # The opposite held for crypto in the development data, so it gets no adjustment.
        fall_factor = np.ones(len(returns))
    sigma = recent**RECENT_WEIGHT * usual ** (1.0 - RECENT_WEIGHT) * fall_factor
    return _VolatilityPath(np.maximum(sigma, MIN_SIGMA), recent, usual, fall_factor)


def measure_volatility(close: FloatArray, asset_type: AssetType) -> Volatility:
    path = _volatility_path(_checked_prices(close), asset_type)
    return Volatility(
        sigma=float(path.sigma[-1]),
        recent_move=float(path.recent[-1]),
        usual_move=float(path.usual[-1]),
        fall_factor=float(path.fall_factor[-1]),
    )


def forecast_range(
    close: FloatArray,
    horizon: int,
    asset_type: AssetType,
    center_log_returns: FloatArray | None = None,
) -> RangeForecast:
    """The range around the last close, or around `center_log_returns` when a midpoint is given."""
    prices = _checked_prices(close)
    volatility = measure_volatility(prices, asset_type)
    center = (
        np.zeros(horizon)
        if center_log_returns is None
        else np.asarray(center_log_returns, dtype=np.float64)
    )
    if len(center) != horizon or not np.isfinite(center).all():
        raise ValueError("The midpoint needs one finite value per forecast day.")
    spread = volatility.sigma * np.sqrt(np.arange(1, horizon + 1, dtype=np.float64))
    last = float(prices[-1])
    return RangeForecast(
        center=last * np.exp(center),
        ranges={
            level: (
                last * np.exp(center - multiplier * spread),
                last * np.exp(center + multiplier * spread),
            )
            for level, multiplier in MULTIPLIERS.items()
        },
        volatility=volatility,
    )


def directional_hit_rate(center: FloatArray, actual: FloatArray) -> float:
    """Share of days on the forecast side of the starting price; a flat forecast counts as half."""
    forecast_side = np.sign(center)
    return float(np.mean(np.where(forecast_side == 0, 0.5, forecast_side == np.sign(actual))))


def _count_side_by_side(origins: IntArray, horizon: int) -> int:
    count, free_from = 0, -1
    for origin in origins.tolist():
        if origin >= free_from:
            count += 1
            free_from = origin + horizon
    return count


def score_forecasts(
    close: FloatArray,
    horizon: int,
    asset_type: AssetType,
    origins: IntArray,
    centers: FloatArray | None = None,
) -> RangeBacktest:
    """Score forecasts started on the given rows, with their midpoints or with the last price."""
    prices = _checked_prices(close)
    if not len(origins) or origins[0] < SEED_ROWS or origins[-1] + horizon >= len(prices):
        raise ValueError("Every past forecast needs prices before and after it.")
    steps = np.arange(1, horizon + 1)
    # Returns start one row later than prices, so the value for row r sits at r - 1.
    sigma = _volatility_path(prices, asset_type).sigma[origins - 1]
    actual = prices[origins[:, None] + steps]
    start = prices[origins][:, None]
    log_moves = np.log(actual / start)
    midpoints = np.zeros_like(log_moves) if centers is None else centers
    sigmas_moved = (log_moves - midpoints) / (sigma[:, None] * np.sqrt(steps))
    misses = np.abs(start * np.exp(midpoints) - actual)
    return RangeBacktest(
        origins=origins,
        moves=sigmas_moved / MULTIPLIERS[RANGE_LEVEL],
        independent_windows=_count_side_by_side(origins, horizon),
        held={
            level: float(np.mean(np.abs(sigmas_moved) <= multiplier))
            for level, multiplier in MULTIPLIERS.items()
        },
        mae=float(misses.mean()),
        rmse=float(np.sqrt(np.mean(misses**2))),
        mape=float(np.mean(misses / actual) * 100.0),
        directional_accuracy=(
            None if centers is None else directional_hit_rate(midpoints, log_moves)
        ),
    )


def backtest_range(close: FloatArray, horizon: int, asset_type: AssetType) -> RangeBacktest | None:
    """Score the range from every past day. None when the history is too short for one test."""
    origins = np.arange(MIN_TRAIN_ROWS - 1, len(close) - horizon)
    return score_forecasts(close, horizon, asset_type, origins) if len(origins) else None
