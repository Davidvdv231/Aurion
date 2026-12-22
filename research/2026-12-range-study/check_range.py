#!/usr/bin/env python3
"""Check the shipped range against a second implementation, and refit its three multipliers.

    python research/2026-12-range-study/check_range.py --prices FOLDER

The formula below was written from the text of protocol.md. It shares no code with the engine.
"""

from __future__ import annotations

import argparse
import math
from pathlib import Path
from typing import Final

import numpy as np
import pandas as pd
from study_data import (
    HORIZONS,
    LONGEST,
    WINDOW_ROWS,
    FloatArray,
    Period,
    load_prices,
    past_days,
    symbols_in,
)
from study_engines import shipped_range

SHIPPED: Final = {50: 0.67, 80: 1.34, 95: 2.39}


def second_sigma(close: FloatArray, is_stock: bool) -> float:
    """recent^0.6 * usual^0.4, widened after a fall for stocks."""
    recent = drift = 0.0
    changes = [math.log(b / a) for a, b in zip(close[:-1], close[1:], strict=True)]
    for step, change in enumerate(changes):
        # The first 20 days count equally, after that a day loses 6% of its weight every day.
        weight = 1 / (step + 1) if step < 20 else 0.06
        recent += weight * (abs(change) - recent)
        drift += weight * (change - drift)
    to_std = math.sqrt(math.pi / 2)
    usual = to_std * sum(map(abs, changes)) / len(changes)
    sigma = (to_std * recent) ** 0.6 * usual**0.4
    if is_stock:
        sigma *= math.exp(-0.5 * min(0.6, max(-0.6, drift / usual)))
    return sigma


def compare(folder: Path, period: Period) -> tuple[pd.DataFrame, float]:
    """Moves in sigmas for every past day, and the largest gap between both implementations."""
    rows, widest_gap = [], 0.0
    root = np.sqrt(np.arange(1, LONGEST + 1))
    for symbol in symbols_in(period):
        prices = load_prices(folder, symbol)
        close = prices["Close"].to_numpy()
        for day in past_days(prices, symbol, period):
            window = close[day.row - WINDOW_ROWS[day.asset_type] + 1 : day.row + 1]
            sigma = second_sigma(window, day.asset_type == "stock")
            shipped = shipped_range(window, LONGEST, day.asset_type)
            for level, multiplier in SHIPPED.items():
                gap = np.abs(shipped[level][1] / (multiplier * sigma * root) - 1)
                widest_gap = max(widest_gap, float(gap.max()))
            moved = np.log(close[day.row + 1 : day.row + LONGEST + 1] / close[day.row])
            rows.append(np.abs(moved) / (sigma * root))
    return pd.DataFrame(rows), widest_gap


def refit(moved: pd.DataFrame) -> dict[int, float]:
    """The multipliers that hold 50, 80 and 95% of days, weighing days as the coverage score does."""
    steps = np.arange(1, LONGEST + 1)
    weight = np.sum([(steps <= horizon) / horizon for horizon in HORIZONS], axis=0)
    sizes = moved.to_numpy().ravel()
    order = np.argsort(sizes)
    reached = np.cumsum(np.tile(weight, len(moved))[order])
    return {
        level: round(float(sizes[order][np.searchsorted(reached, level / 100 * reached[-1])]), 3)
        for level in (50, 80, 95)
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Check the shipped range independently.")
    parser.add_argument("--prices", type=Path, required=True)
    folder = parser.parse_args().prices
    periods: tuple[Period, ...] = ("development", "after_2021", "before_2022")
    for period in periods:
        moved, gap = compare(folder, period)
        print(f"{period}: {len(moved):,} past days, both implementations agree to {gap:.0e}")
        if period == "development":
            print(f"  multipliers refitted on it: {refit(moved)} (shipped: {SHIPPED})")


if __name__ == "__main__":
    main()
