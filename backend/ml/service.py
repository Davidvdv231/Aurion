"""Run the similar-periods model for one price history, reusing the answer while prices stand."""

from __future__ import annotations

import hashlib
import logging
from collections import OrderedDict
from dataclasses import dataclass
from threading import Lock
from typing import Final

import pandas as pd

from backend.ml.model import (
    MidpointTest,
    NotEnoughHistory,
    SimilarStretches,
    build_feature_table,
    find_similar_stretches,
    replay_midpoints,
)

logger = logging.getLogger("stock_predictor.ml")

# An analysis is a few kilobytes. Entries need no expiry: the key covers every price it used.
MAX_CACHED_ANALYSES: Final = 256
MIN_HISTORY_ROWS: Final = 180

_CacheKey = tuple[int, str]


@dataclass(frozen=True, slots=True)
class SimilarPeriodsAnalysis:
    now: SimilarStretches
    # None when the history is too short to test the midpoint on a single past day.
    past: MidpointTest | None


_analyses: OrderedDict[_CacheKey, SimilarPeriodsAnalysis] = OrderedDict()
_analyses_lock = Lock()


def analyse_similar_periods(
    close: pd.Series, ohlcv: pd.DataFrame | None, horizon: int
) -> SimilarPeriodsAnalysis:
    if len(close) < MIN_HISTORY_ROWS:
        raise NotEnoughHistory(f"Need at least {MIN_HISTORY_ROWS} prices, got {len(close)}")

    key = (horizon, _fingerprint(close, ohlcv))
    with _analyses_lock:
        cached = _analyses.get(key)
        if cached is not None:
            _analyses.move_to_end(key)
            return cached

    table = build_feature_table(close, ohlcv)
    analysis = SimilarPeriodsAnalysis(
        now=find_similar_stretches(table, horizon), past=replay_midpoints(table, horizon)
    )
    logger.info("Compared similar periods (rows=%d, horizon=%d)", len(close), horizon)
    with _analyses_lock:
        _analyses[key] = analysis
        while len(_analyses) > MAX_CACHED_ANALYSES:
            _analyses.popitem(last=False)
    return analysis


def clear_analysis_cache() -> None:
    with _analyses_lock:
        _analyses.clear()


def _fingerprint(close: pd.Series, ohlcv: pd.DataFrame | None) -> str:
    """Changes when the provider corrects any price or day that went into the analysis."""
    digest = hashlib.sha256(pd.util.hash_pandas_object(close, index=True).to_numpy().tobytes())
    if ohlcv is not None:
        digest.update(str(tuple(ohlcv.columns)).encode())
        digest.update(pd.util.hash_pandas_object(ohlcv, index=True).to_numpy().tobytes())
    return digest.hexdigest()
