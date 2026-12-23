"""How a forecast is scored, and how sure the averages are. See protocol.md, "Horizons and metrics"."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Final

import numpy as np
from numpy.typing import NDArray

FloatArray = NDArray[np.float64]
IntArray = NDArray[np.int64]
# An average with the lower and upper end of its 95% interval.
Estimate = tuple[float, float, float]

RANGE_SHARE: Final = 0.80
BLOCK_DATES: Final = 3
DRAWS: Final = 2000
SEED: Final = 7


def interval_score(lower: FloatArray, upper: FloatArray, actual: FloatArray) -> FloatArray:
    """Winkler's score of an 80% range: its width, plus ten times any miss. Lower is better.

    Making a range wider costs width, making it narrower costs misses, so neither can cheat it.
    """
    penalty = 2.0 / (1.0 - RANGE_SHARE)
    missed_by = np.maximum(lower - actual, 0.0) + np.maximum(actual - upper, 0.0)
    return upper - lower + penalty * missed_by


@dataclass(frozen=True, slots=True)
class Outcome:
    """What followed a forecast, day by day, as log moves from its starting price."""

    moves: FloatArray
    # The asset's usual move after as many days. Scores and misses are counted in it, so a quiet
    # fund and a wild coin weigh the same. No forecast uses it, so it favours none.
    usual: FloatArray

    def score(self, lower: FloatArray, upper: FloatArray) -> float:
        return float(np.mean(interval_score(lower, upper, self.moves) / self.usual))

    def days_held(self, lower: FloatArray, upper: FloatArray) -> int:
        return int(np.sum((lower <= self.moves) & (self.moves <= upper)))

    def miss(self, middle: FloatArray) -> float:
        return float(np.mean(np.abs(self.moves - middle) / self.usual))

    def miss_pct(self, middle: FloatArray) -> float:
        """The miss as a percentage of the price, the way Aurion shows it."""
        return float(np.mean(np.abs(np.expm1(middle - self.moves))) * 100.0)


@lru_cache
def _resampled_dates(dates: int, block: int) -> FloatArray:
    """How often each date is drawn, per draw: circular blocks of neighbouring dates."""
    rng = np.random.default_rng(SEED)
    starts = rng.integers(0, dates, size=(DRAWS, int(np.ceil(dates / block))))
    drawn = (starts[:, :, None] + np.arange(block)) % dates
    rows = drawn.reshape(DRAWS, -1)[:, :dates]
    return np.stack([np.bincount(row, minlength=dates) for row in rows]).astype(np.float64)


def ratio(
    above: FloatArray, below: FloatArray, blocks: IntArray, block: int = BLOCK_DATES
) -> Estimate:
    """mean(above) / mean(below).

    Forecasts made on one date share the same market, and neighbouring dates overlap. So the
    interval comes from redrawing dates, three neighbours at a time, never single forecasts.
    """
    _, date = np.unique(blocks, return_inverse=True)
    top, bottom = np.bincount(date, above), np.bincount(date, below)
    counts = _resampled_dates(len(top), block)
    low, high = np.percentile((counts @ top) / (counts @ bottom), [2.5, 97.5])
    return float(top.sum() / bottom.sum()), float(low), float(high)


def mean(values: FloatArray, blocks: IntArray, block: int = BLOCK_DATES) -> Estimate:
    return ratio(np.asarray(values, dtype=np.float64), np.ones(len(values)), blocks, block)
