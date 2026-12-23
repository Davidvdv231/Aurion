#!/usr/bin/env python3
"""Score Aurion's forecasts on past days of any daily price series.

Every --step rows a forecast is made for the next --horizon days from the previous --history rows
only, as the app would have made it, and compared with what followed. Three methods:

    Range             the shipped range around the last price
    Similar periods   the shipped range around the similar-periods midpoint
    Simple            the last price, give or take the volatility of the last 60 days

Usage:
    python scripts/evaluate_forecasts.py --csv data/sp500.csv --csv data/BTC-USD.csv
    python scripts/evaluate_forecasts.py --ticker AAPL --ticker BTC-USD --period 10y

CSV files need a date column (first column or "Date") and Open/High/Low/Close/Volume columns. A
name that ends in -USD is a cryptocurrency, any other name a stock. The study behind the shipped
range is in research/2026-12-range-study.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

import numpy as np
import pandas as pd
from numpy.typing import NDArray

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.ml.features import FEATURE_WARMUP_ROWS  # noqa: E402
from backend.ml.model import (  # noqa: E402
    LOOKBACK,
    FeatureTable,
    build_feature_table,
    find_similar_stretches,
)
from backend.services.range_forecast import RANGE_LEVEL, forecast_range  # noqa: E402
from backend.services.yahoo import fetch_daily_bars  # noqa: E402
from backend.ticker_catalog import AssetType  # noqa: E402

FloatArray = NDArray[np.float64]

COLUMNS: Final = ["Open", "High", "Low", "Close", "Volume"]
# A normal law holds 80% of moves within this many standard deviations.
NORMAL_80: Final = 1.2816
SIMPLE_ROWS: Final = 60
# A miss counts ten times its size in the interval score of an 80% range.
MISS_PENALTY: Final = 2 / (1 - RANGE_LEVEL / 100)
DOWNLOAD_TIMEOUT_SECONDS: Final = 30.0


@dataclass(frozen=True, slots=True)
class Forecast:
    """Log moves from the last close for days 1..horizon."""

    middle: FloatArray
    lower: FloatArray
    upper: FloatArray


def asset_type_of(name: str) -> AssetType:
    return "crypto" if name.upper().endswith("-USD") else "stock"


def load_csv(path: Path) -> pd.DataFrame:
    frame = pd.read_csv(path)
    dates = "Date" if "Date" in frame.columns else frame.columns[0]
    return frame.set_axis(pd.to_datetime(frame[dates]), axis=0)[COLUMNS].astype(float).sort_index()


def load_ticker(symbol: str, period: str) -> pd.DataFrame:
    bars = fetch_daily_bars(symbol, period=period, timeout=DOWNLOAD_TIMEOUT_SECONDS).frame
    if bars.empty:
        raise SystemExit(f"Yahoo has no daily prices for {symbol}.")
    return bars[COLUMNS].astype(float)


def _ranged(close: FloatArray, asset_type: AssetType, middle: FloatArray) -> Forecast:
    lower, upper = forecast_range(close, len(middle), asset_type, middle).ranges[RANGE_LEVEL]
    return Forecast(middle, np.log(lower / close[-1]), np.log(upper / close[-1]))


def _simple(close: FloatArray, horizon: int) -> Forecast:
    volatility = float(np.diff(np.log(close))[-SIMPLE_ROWS:].std(ddof=1))
    half_width = NORMAL_80 * volatility * np.sqrt(np.arange(1, horizon + 1))
    return Forecast(np.zeros(horizon), -half_width, half_width)


def make_forecasts(
    close: FloatArray, table: FeatureTable, horizon: int, asset_type: AssetType
) -> dict[str, Forecast]:
    similar = find_similar_stretches(table, horizon).center
    return {
        "Range": _ranged(close, asset_type, np.zeros(horizon)),
        "Similar periods": _ranged(close, asset_type, similar),
        "Simple": _simple(close, horizon),
    }


def score(forecast: Forecast, moves: FloatArray, usual_move: FloatArray) -> dict[str, float]:
    missed_by = np.maximum(forecast.lower - moves, 0) + np.maximum(moves - forecast.upper, 0)
    width = forecast.upper - forecast.lower
    errors = np.abs(np.expm1(forecast.middle - moves)) * 100
    called = np.sign(forecast.middle[-1])
    return {
        "interval_score": float(np.mean((width + MISS_PENALTY * missed_by) / usual_move)),
        "held_80": float(np.mean(missed_by == 0)),
        "range_width": float(np.mean(np.exp(forecast.upper) - np.exp(forecast.lower)) * 100),
        "path_mape": float(errors.mean()),
        "end_ape": float(errors[-1]),
        # A midpoint that stays at the last price picks no side and counts as half.
        "direction": 0.5 if called == 0 else float(called == np.sign(moves[-1])),
    }


def _past_days(rows: int, horizon: int, history: int, step: int) -> Iterator[int]:
    """Rows to forecast from: `history` rows up to that day, `horizon` rows after it."""
    yield from range(history - 1, rows - horizon, step)


def evaluate(
    series: Mapping[str, pd.DataFrame], horizon: int, history: int, step: int
) -> pd.DataFrame:
    """One row per method and past day."""
    results = []
    steps = np.arange(1, horizon + 1)
    for name, prices in series.items():
        asset_type = asset_type_of(name)
        close = prices["Close"].to_numpy(dtype=np.float64)
        # Indicators look back only, so one pass serves every past day. The app starts its two
        # exponential averages at the first day of the history, which moves a midpoint by less than
        # 0.01% of the price.
        indicators = build_feature_table(prices["Close"], prices)
        for day in _past_days(len(prices), horizon, history, step):
            window = close[day - history + 1 : day + 1]
            known = slice(day - history + 1, day + 1 - FEATURE_WARMUP_ROWS)
            table = FeatureTable(indicators.values[known], indicators.log_close[known])
            usual_move = np.diff(np.log(window)).std(ddof=1) * np.sqrt(steps)
            moves = np.log(close[day + steps] / close[day])
            for method, forecast in make_forecasts(window, table, horizon, asset_type).items():
                results.append(
                    {"method": method, "series": name, "date": prices.index[day]}
                    | score(forecast, moves, usual_move)
                )
    return pd.DataFrame(results)


def summarize(results: pd.DataFrame) -> pd.DataFrame:
    return results.drop(columns=["series", "date"]).groupby("method", sort=False).mean()


def parse_arguments(arguments: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--csv", type=Path, action="append", default=[])
    parser.add_argument("--ticker", action="append", default=[])
    parser.add_argument("--period", default="10y")
    parser.add_argument("--horizon", type=int, action="append")
    parser.add_argument("--history", type=int, default=500)
    parser.add_argument("--step", type=int, default=21)
    args = parser.parse_args(arguments)
    args.horizon = args.horizon or [30]
    if not args.csv and not args.ticker:
        parser.error("pass at least one --csv or --ticker")
    if min(args.horizon) < 1 or args.step < 1:
        parser.error("--horizon and --step must be at least 1")
    shortest = FEATURE_WARMUP_ROWS + LOOKBACK + max(args.horizon) + 1
    if args.history < shortest:
        parser.error(f"--history must be at least {shortest} rows for this horizon")
    return args


def main(arguments: Sequence[str] | None = None) -> None:
    args = parse_arguments(arguments)
    series = {path.stem: load_csv(path) for path in args.csv}
    series |= {symbol: load_ticker(symbol, args.period) for symbol in args.ticker}
    for horizon in args.horizon:
        results = evaluate(series, horizon, args.history, args.step)
        if results.empty:
            raise SystemExit(f"No series is longer than {args.history + horizon} rows.")
        past_days = len(results) // results["method"].nunique()
        print(f"\nHorizon {horizon} days, {past_days} past days in {len(series)} series")
        print(summarize(results).round(3).to_string())
    print(
        "\ninterval_score: width plus ten times any miss, in the asset's usual moves; lower is "
        "better.\nheld_80 should be near 0.8. Forecasts closer together than the horizon overlap."
    )


if __name__ == "__main__":
    main()
