"""Two quality gates: may the similar-periods midpoint be served on this asset today?

Each looks at the asset's own past only. The question is whether it then picks the midpoint that
turns out to miss by less.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Final, cast

import numpy as np
import pandas as pd
from study_data import HORIZONS, FloatArray, asset_type_of
from study_engines import trend_middle

from backend.config import Settings
from backend.ml.features import FEATURE_WARMUP_ROWS
from backend.ml.model import LOOKBACK, FeatureTable, find_similar_stretches, replay_midpoints
from backend.services.assessment import check_similar_periods, first_failure
from backend.services.range_forecast import directional_hit_rate, score_forecasts

OLD_WINDOWS: Final = 5
MIN_WINDOWS: Final = 3
MIN_DIRECTION: Final = 0.45
MAX_ERROR_RATIO: Final = 1.0
# The defaults of backend/config.py, written out so that no settings file can change the study.
THRESHOLDS: Final = cast(
    Settings,
    SimpleNamespace(
        ml_min_validation_windows=MIN_WINDOWS,
        ml_min_directional_accuracy=MIN_DIRECTION,
        ml_max_mape_vs_baseline=MAX_ERROR_RATIO,
    ),
)


def _test_ends(rows: int, horizon: int, first: int) -> list[int]:
    """Where the five windows of the old backtest started, counted back from today."""
    apart = max(horizon, (rows - first) // OLD_WINDOWS)
    ends = [rows - window * apart - horizon for window in range(OLD_WINDOWS)]
    return [end for end in ends if end >= first]


def _error_pct(middles: list[FloatArray], moves: list[FloatArray]) -> float:
    missed = np.abs(np.expm1(np.concatenate(middles) - np.concatenate(moves)))
    return round(float(missed.mean()) * 100, 2)


def old_gate_passes(close: FloatArray, table: FeatureTable, horizon: int) -> bool:
    """The gate Aurion used before 0.6: five windows, against the trend and the last price."""
    prices = np.log(close)

    def followed(end: int) -> FloatArray:
        return prices[end : end + horizon] - prices[end - 1]

    middles, moves = [], []
    for end in _test_ends(len(close), horizon, LOOKBACK + horizon + 50):
        known = end - FEATURE_WARMUP_ROWS
        then = FeatureTable(table.values[:known], table.log_close[:known])
        middles.append(find_similar_stretches(then, horizon).center)
        moves.append(followed(end))
    ends = _test_ends(len(close), horizon, max(60, horizon * 3))
    error = _error_pct(middles, moves)
    trend_error = _error_pct(
        [trend_middle(close[:end], horizon) for end in ends], [followed(end) for end in ends]
    )
    last_price_error = _error_pct([np.zeros(horizon)] * len(moves), moves)
    direction = round(float(np.mean(list(map(directional_hit_rate, middles, moves)))), 4)
    return (
        len(moves) >= MIN_WINDOWS
        and direction >= MIN_DIRECTION
        and error <= trend_error
        and error <= last_price_error
    )


def new_gate_passes(close: FloatArray, table: FeatureTable, horizon: int, symbol: str) -> bool:
    """The gate Aurion ships: every fifth past day, against the last price."""
    asset_type = asset_type_of(symbol)
    past = replay_midpoints(table, horizon)
    if past is None:
        return False
    similar = score_forecasts(close, horizon, asset_type, past.origins, past.centers)
    last_price = score_forecasts(close, horizon, asset_type, past.origins)
    return first_failure(check_similar_periods(similar, last_price, THRESHOLDS)) is None


def gate_row(window: pd.DataFrame, table: FeatureTable, symbol: str) -> dict[str, int]:
    """1 where a gate lets the similar periods through, per gate and horizon."""
    close = window["Close"].to_numpy()
    return {
        **{f"old_{h}": int(old_gate_passes(close, table, h)) for h in HORIZONS},
        **{f"new_{h}": int(new_gate_passes(close, table, h, symbol)) for h in HORIZONS},
    }
