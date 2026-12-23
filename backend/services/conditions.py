"""How unsettled an asset is right now, measured against its own past."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

import numpy as np
import pandas as pd

MarketState = Literal["calm", "typical", "turbulent"]

VOLATILITY_DAYS = 20
# Fewer comparison days than this make a percentile meaningless.
MIN_COMPARISON_DAYS = 60
CALM_BELOW_PERCENTILE = 20
TURBULENT_FROM_PERCENTILE = 80


@dataclass(frozen=True, slots=True)
class Conditions:
    state: MarketState
    # Typical daily move over the last 20 trading days, in percent.
    daily_move_pct: float
    # Share of the asset's own earlier 20-day stretches that were calmer than this one.
    percentile: int
    compared_days: int


def _state(percentile: int) -> MarketState:
    if percentile < CALM_BELOW_PERCENTILE:
        return "calm"
    if percentile >= TURBULENT_FROM_PERCENTILE:
        return "turbulent"
    return "typical"


def measure_conditions(close: pd.Series) -> Conditions | None:
    """Rank the last 20 days of volatility within the history given. None when it is too short."""
    log_returns = np.log(close.astype(float)).diff()
    volatility = log_returns.rolling(VOLATILITY_DAYS).std().dropna()
    if len(volatility) <= MIN_COMPARISON_DAYS:
        return None
    current = float(volatility.iloc[-1])
    earlier = volatility.iloc[:-1].to_numpy()
    if not math.isfinite(current):
        return None
    percentile = round(float(np.mean(earlier < current)) * 100)
    return Conditions(
        state=_state(percentile),
        daily_move_pct=round(current * 100, 2),
        percentile=percentile,
        compared_days=len(earlier),
    )
