"""Find stretches of an asset's past that looked like the last 60 trading days.

What followed those stretches gives a midpoint and something to explore. It does not set the range:
in the study behind this version, the closest stretches foretold no more than random ones. See
research/2026-12-range-study.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final, Literal

import numpy as np
import pandas as pd
from numpy.typing import NDArray

from backend.ml.features import FEATURE_COLUMNS, FEATURE_WARMUP_ROWS, compute_features

FloatArray = NDArray[np.float64]
IntArray = NDArray[np.int64]
Relation = Literal["higher", "lower", "similar"]

LOOKBACK: Final = 60
NEIGHBORS: Final = 24
# Adjacent windows are nearly the same window; this keeps the chosen ones distinct.
MIN_SEPARATION: Final = 15
TOP_FEATURES: Final = 5
# A backtest origin needs this many earlier windows to choose from.
MIN_CANDIDATES: Final = 60
# Test every fifth past day: neighbouring tests overlap and add time, not information.
TEST_EVERY: Final = 5


class NotEnoughHistory(ValueError):
    """The price history is too short to compare periods."""


@dataclass(frozen=True, slots=True)
class FeatureTable:
    """Indicators for every price row after the warm-up. Each row uses that day and earlier only."""

    values: FloatArray
    log_close: FloatArray

    @property
    def rows(self) -> int:
        return len(self.values)


@dataclass(frozen=True, slots=True)
class FeatureDifference:
    """How today differs from the similar stretches on one indicator."""

    feature: str
    difference_score: float
    value: float
    relation: Relation


@dataclass(frozen=True, slots=True)
class Stretch:
    """One earlier stretch. Rows count from the start of the price history."""

    first_row: int
    last_row: int
    distance: float
    # What followed, day by day, as a return from the close on `last_row`.
    path: FloatArray


@dataclass(frozen=True, slots=True)
class SimilarStretches:
    # The midpoint, as log returns from the last close for days 1..horizon.
    center: FloatArray
    # Closest first.
    stretches: tuple[Stretch, ...]
    average_distance: float
    # Weighted average return on the last day, before shrinking.
    mean_return: float
    share_higher: float
    shrunk_toward_no_change: bool
    top_features: tuple[FeatureDifference, ...]


@dataclass(frozen=True, slots=True)
class MidpointTest:
    """The midpoints this method would have given on past days."""

    # Rows of the price history the forecasts started from, oldest first.
    origins: IntArray
    # (origins, horizon) log returns.
    centers: FloatArray


@dataclass(frozen=True, slots=True)
class _Neighbors:
    ends: IntArray
    distances: FloatArray
    weights: FloatArray


def build_feature_table(close: pd.Series, ohlcv: pd.DataFrame | None = None) -> FeatureTable:
    frame = ohlcv if ohlcv is not None and "Close" in ohlcv.columns else close.to_frame("Close")
    # Rows stay one trading day apart, so a missing indicator counts as neutral instead of
    # removing its day.
    features = compute_features(frame).reindex(frame.index[FEATURE_WARMUP_ROWS:])
    return FeatureTable(
        values=np.nan_to_num(
            features[FEATURE_COLUMNS].to_numpy(dtype=np.float64), nan=0.0, posinf=0.0, neginf=0.0
        ),
        log_close=np.log(frame["Close"].to_numpy(dtype=np.float64)[FEATURE_WARMUP_ROWS:]),
    )


def _feature_scale(known: FloatArray) -> FloatArray:
    spread = known.std(axis=0)
    return np.where(spread < 1e-8, 1.0, spread)


def _window_distances(known: FloatArray, candidate_count: int) -> FloatArray:
    """Distance from the last LOOKBACK rows of `known` to each of the first candidate windows."""
    scaled = (known - known.mean(axis=0)) / _feature_scale(known)
    recent = scaled[-LOOKBACK:]
    earlier = scaled[: candidate_count + LOOKBACK - 1]
    by_row = (
        (earlier**2).sum(axis=1)[:, None]
        + (recent**2).sum(axis=1)[None, :]
        - 2.0 * earlier @ recent.T
    )
    steps = np.arange(LOOKBACK)
    window_rows = np.arange(candidate_count)[:, None] + steps
    return np.sqrt(np.maximum(by_row[window_rows, steps].sum(axis=1), 0.0))


def _pick_distinct(distances: FloatArray) -> IntArray:
    """The closest windows that end at least MIN_SEPARATION rows apart."""
    taken = np.zeros(len(distances) + 2 * MIN_SEPARATION, dtype=bool)
    chosen: list[int] = []
    for window in np.argsort(distances, kind="stable").tolist():
        if taken[window + MIN_SEPARATION]:
            continue
        chosen.append(window)
        taken[window + 1 : window + 2 * MIN_SEPARATION] = True
        if len(chosen) == NEIGHBORS:
            break
    return np.array(chosen, dtype=np.int64)


def _find_neighbors(table: FeatureTable, origin: int, horizon: int) -> _Neighbors | None:
    """Similar windows as seen from row `origin`, using nothing after it."""
    # Everything that followed a candidate has to have happened before the origin.
    candidate_count = origin - horizon - LOOKBACK + 1
    if candidate_count < 1:
        return None
    distances = _window_distances(table.values[: origin + 1], candidate_count)
    chosen = _pick_distinct(distances)
    nearest = distances[chosen]
    weights = 1.0 / (nearest + max(float(nearest.min()) * 0.01, 1e-6))
    return _Neighbors(
        ends=chosen + LOOKBACK - 1, distances=nearest, weights=weights / weights.sum()
    )


def _returns_after(table: FeatureTable, ends: IntArray, horizon: int) -> FloatArray:
    steps = np.arange(1, horizon + 1)
    return table.log_close[ends[:, None] + steps] - table.log_close[ends][:, None]


def shrink_toward_no_change(
    log_returns: FloatArray, weights: FloatArray, mean: FloatArray
) -> FloatArray:
    """Positive-part James-Stein: keep the average only where it stands out from its own noise."""
    effective_count = 1.0 / np.sum(weights**2)
    variance = weights @ (log_returns - mean) ** 2
    kept = np.clip(1.0 - (variance / effective_count) / np.maximum(mean**2, 1e-12), 0.0, 1.0)
    return kept * mean


def _feature_differences(known: FloatArray, neighbors: _Neighbors) -> tuple[FeatureDifference, ...]:
    today = known[-1]
    spread = _feature_scale(known)
    differences = today - neighbors.weights @ known[neighbors.ends]
    scores = np.abs(differences / spread)
    return tuple(
        FeatureDifference(
            feature=FEATURE_COLUMNS[index],
            difference_score=round(float(scores[index]), 4),
            value=round(float(today[index]), 4),
            relation=_relation(float(differences[index]), float(spread[index])),
        )
        for index in np.argsort(scores)[::-1][:TOP_FEATURES].tolist()
    )


def _relation(difference: float, spread: float) -> Relation:
    if abs(difference) < max(spread * 0.25, 1e-6):
        return "similar"
    return "higher" if difference > 0 else "lower"


def find_similar_stretches(table: FeatureTable, horizon: int) -> SimilarStretches:
    """Compare the last LOOKBACK days with the past."""
    origin = table.rows - 1
    neighbors = _find_neighbors(table, origin, horizon)
    if neighbors is None:
        raise NotEnoughHistory(
            f"Need more than {FEATURE_WARMUP_ROWS + LOOKBACK + horizon} prices to compare periods."
        )
    log_returns = _returns_after(table, neighbors.ends, horizon)
    mean = neighbors.weights @ log_returns
    center = shrink_toward_no_change(log_returns, neighbors.weights, mean)
    return SimilarStretches(
        center=center,
        stretches=tuple(
            Stretch(
                first_row=int(end) - LOOKBACK + 1 + FEATURE_WARMUP_ROWS,
                last_row=int(end) + FEATURE_WARMUP_ROWS,
                distance=float(distance),
                path=np.expm1(path),
            )
            for end, distance, path in zip(
                neighbors.ends, neighbors.distances, log_returns, strict=True
            )
        ),
        average_distance=float(neighbors.weights @ neighbors.distances),
        mean_return=float(np.expm1(mean[-1])),
        share_higher=float(np.mean(log_returns[:, -1] > 0)),
        shrunk_toward_no_change=bool(abs(center[-1]) < 0.5 * abs(mean[-1])),
        top_features=_feature_differences(table.values, neighbors),
    )


def replay_midpoints(table: FeatureTable, horizon: int) -> MidpointTest | None:
    """The midpoints from every fifth past day. None when no past day has enough history."""
    first = MIN_CANDIDATES + horizon + LOOKBACK - 1
    last = table.rows - 1 - horizon
    if last < first:
        return None
    origins = np.arange(last, first - 1, -TEST_EVERY)[::-1]
    centers = np.empty((len(origins), horizon), dtype=np.float64)
    for index, origin in enumerate(origins.tolist()):
        neighbors = _find_neighbors(table, origin, horizon)
        assert neighbors is not None  # `first` leaves MIN_CANDIDATES windows
        log_returns = _returns_after(table, neighbors.ends, horizon)
        centers[index] = shrink_toward_no_change(
            log_returns, neighbors.weights, neighbors.weights @ log_returns
        )
    return MidpointTest(origins=origins + FEATURE_WARMUP_ROWS, centers=centers)
