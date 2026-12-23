"""The forecasts that were compared, all as log moves from the last close for days 1..horizon.

The range comes from the engine Aurion ships. The two engines it replaced are rebuilt here from
their formulas: the similar periods still come from `backend.ml.model`, the ranges are below.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

import numpy as np
from study_data import FloatArray

from backend.ml.features import FEATURE_COLUMNS
from backend.ml.model import (
    LOOKBACK,
    MIN_SEPARATION,
    FeatureTable,
    SimilarStretches,
    shrink_toward_no_change,
)
from backend.services.range_forecast import forecast_range
from backend.ticker_catalog import AssetType

# How many standard deviations hold 80% of a normal law. The replaced engines used this.
NORMAL_80: Final = 1.2816
BASELINE_ROWS: Final = 60
TREND_KEPT: Final = 0.5
RANDOM_DRAWS: Final = 5
MIN_STD: Final = 1e-4


@dataclass(frozen=True, slots=True)
class Forecast:
    """The midpoint and the edges of the 80% range."""

    middle: FloatArray
    lower: FloatArray
    upper: FloatArray


def _around(middle: FloatArray, half_width: FloatArray) -> Forecast:
    return Forecast(middle, middle - half_width, middle + half_width)


def _root(horizon: int) -> FloatArray:
    return np.sqrt(np.arange(1, horizon + 1, dtype=np.float64))


def shipped_range(
    close: FloatArray, horizon: int, asset_type: AssetType
) -> dict[int, tuple[FloatArray, FloatArray]]:
    """The 50, 80 and 95% ranges Aurion shows, as log moves."""
    forecast = forecast_range(close, horizon, asset_type)
    return {
        level: (np.log(lower / close[-1]), np.log(upper / close[-1]))
        for level, (lower, upper) in forecast.ranges.items()
    }


def simple_range(close: FloatArray, horizon: int) -> Forecast:
    """The last price, give or take the volatility of the last 60 days under a normal law."""
    recent = np.diff(np.log(close))[-BASELINE_ROWS:]
    spread = max(float(recent.std(ddof=1)), MIN_STD)
    return _around(np.zeros(horizon), NORMAL_80 * spread * _root(horizon))


def trend_middle(close: FloatArray, horizon: int) -> FloatArray:
    """Half the slope of a straight line through the log prices."""
    rows = np.arange(len(close)) - (len(close) - 1) / 2
    slope = float(rows @ np.log(close) / (rows @ rows))
    return TREND_KEPT * slope * np.arange(1, horizon + 1)


def old_trend(close: FloatArray, horizon: int) -> Forecast:
    """The engine Aurion used for crypto before 0.6: a damped trend with the simple range."""
    simple = simple_range(close, horizon)
    middle = trend_middle(close, horizon)
    return Forecast(middle, middle + simple.lower, middle + simple.upper)


def _weighted_quantile(values: FloatArray, weights: FloatArray, share: float) -> FloatArray:
    order = np.argsort(values, axis=0)
    reached = np.cumsum(weights[order], axis=0)
    index = np.minimum((reached < share * reached[-1]).sum(axis=0), len(values) - 1)
    return np.take_along_axis(np.sort(values, axis=0), index[None], axis=0)[0]


def _range_from_periods(moves: FloatArray, weights: FloatArray, volatility: float) -> Forecast:
    """The replaced similar-periods range: half the periods' own spread, half 20-day volatility."""
    mean = weights @ moves
    middle = shrink_toward_no_change(moves, weights, mean)
    half_width = NORMAL_80 * volatility * _root(moves.shape[1])
    low = _weighted_quantile(moves, weights, 0.10) - mean
    high = _weighted_quantile(moves, weights, 0.90) - mean
    return Forecast(
        middle,
        np.minimum(middle + 0.5 * (low - half_width), middle),
        np.maximum(middle + 0.5 * (high + half_width), middle),
    )


def _weights(similar: SimilarStretches) -> FloatArray:
    distances = np.array([stretch.distance for stretch in similar.stretches])
    weights = 1.0 / (distances + max(float(distances.min()) * 0.01, 1e-6))
    return weights / weights.sum()


def _volatility_20(table: FeatureTable) -> float:
    return max(float(table.values[-1, FEATURE_COLUMNS.index("volatility_20")]), 0.0)


def old_similar(table: FeatureTable, similar: SimilarStretches) -> Forecast:
    """The engine Aurion used for stocks before 0.6."""
    moves = np.log1p(np.stack([stretch.path for stretch in similar.stretches]))
    return _range_from_periods(moves, _weights(similar), _volatility_20(table))


def _random_ends(candidates: int, count: int, rng: np.random.Generator) -> list[int]:
    """Periods picked by lot, at least as far apart as the similar ones."""
    taken = np.zeros(candidates + 2 * MIN_SEPARATION, dtype=bool)
    chosen: list[int] = []
    for start in rng.permutation(candidates).tolist():
        if taken[start + MIN_SEPARATION]:
            continue
        chosen.append(start + LOOKBACK - 1)
        taken[start + 1 : start + 2 * MIN_SEPARATION] = True
        if len(chosen) == count:
            break
    return chosen


def random_periods(
    table: FeatureTable, similar: SimilarStretches, horizon: int, rng: np.random.Generator
) -> list[Forecast]:
    """The same method on periods picked by lot, to see what similarity adds. Added afterwards."""
    weights = _weights(similar)
    candidates = table.rows - horizon - LOOKBACK
    steps = np.arange(1, horizon + 1)
    forecasts = []
    for _ in range(RANDOM_DRAWS):
        ends = np.array(_random_ends(candidates, len(weights), rng))
        moves = table.log_close[ends[:, None] + steps] - table.log_close[ends][:, None]
        kept = weights[: len(ends)] / weights[: len(ends)].sum()
        forecasts.append(_range_from_periods(moves, kept, _volatility_20(table)))
    return forecasts


@dataclass(frozen=True, slots=True)
class Rivals:
    """What the shipped range is compared with."""

    similar: Forecast
    trend: Forecast
    simple: Forecast
    random: list[Forecast]

    def named(self) -> dict[str, Forecast]:
        return {"similar": self.similar, "trend": self.trend, "simple": self.simple}


def rival_forecasts(
    close: FloatArray,
    table: FeatureTable,
    similar: SimilarStretches,
    horizon: int,
    rng: np.random.Generator,
) -> Rivals:
    return Rivals(
        similar=old_similar(table, similar),
        trend=old_trend(close, horizon),
        simple=simple_range(close, horizon),
        random=random_periods(table, similar, horizon, rng),
    )
