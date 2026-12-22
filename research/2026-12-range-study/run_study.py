#!/usr/bin/env python3
"""Rerun the study from daily prices and write results/.

    python research/2026-12-range-study/run_study.py --prices FOLDER --download
    python research/2026-12-range-study/run_study.py --prices FOLDER
    python research/2026-12-range-study/run_study.py --prices FOLDER --gates
    python research/2026-12-range-study/run_study.py

The first line fetches the prices. The second scores every forecast. The third is the long part: it
replays both quality gates on every past day. Each of those two also rewrites results/summary.json.
The last line does only that, from the results that are already there.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from functools import partial
from pathlib import Path
from typing import Any, Final

import numpy as np
import pandas as pd
import study_engines as engines
from study_data import (
    HORIZONS,
    LONGEST,
    STUDY,
    WINDOW_ROWS,
    FloatArray,
    Period,
    asset_type_of,
    download_prices,
    load_prices,
    past_days,
    symbols_in,
)
from study_gates import gate_row
from study_scores import Outcome
from study_summary import summarize

from backend.ml.model import FeatureTable, build_feature_table, find_similar_stretches
from backend.ticker_catalog import AssetType

RESULTS: Final = STUDY / "results"
SCORED: Final[tuple[Period, ...]] = ("after_2021", "before_2022")
Row = dict[str, Any]


def _std(returns: FloatArray) -> float:
    return float(returns.std(ddof=1))


def regime_of(returns: FloatArray) -> str:
    """Where the volatility of the last 20 days ranks among the 20-day stretches of the window."""
    # The study left out the oldest stretch, so this does too.
    recent = np.lib.stride_tricks.sliding_window_view(returns[1:], 20).std(axis=1, ddof=1)
    rank = float(np.mean(recent < recent[-1]))
    return "calm" if rank < 1 / 3 else "stressed" if rank >= 0.8 else "normal"


def describe(close: FloatArray, moves: FloatArray) -> Row:
    """How wild the asset was, and how wild the 30 days after the forecast turned out."""
    returns = np.diff(np.log(close))
    followed = float(np.sqrt(np.mean(np.diff(moves, prepend=0.0) ** 2)))
    return {
        "regime": regime_of(returns),
        "next_30_vs_last_60": round(followed / _std(returns[-60:]), 3),
        "next_30_vs_window": round(followed / _std(returns), 3),
    }


def score_ranges(
    close: FloatArray, horizon: int, asset_type: AssetType, rivals: engines.Rivals, seen: Outcome
) -> Row:
    ranges = engines.shipped_range(close, horizon, asset_type)
    lower, upper = ranges[80]
    named = rivals.named()
    return {
        "score_range": round(seen.score(lower, upper), 3),
        **{f"score_{name}": round(seen.score(f.lower, f.upper), 3) for name, f in named.items()},
        "score_random": round(
            float(np.mean([seen.score(f.lower, f.upper) for f in rivals.random])), 3
        ),
        **{f"held_{level}": seen.days_held(*edges) for level, edges in ranges.items()},
        "held_last_day": int(lower[-1] <= seen.moves[-1] <= upper[-1]),
        **{f"held_80_{name}": seen.days_held(f.lower, f.upper) for name, f in named.items()},
    }


def score_midpoints(rivals: engines.Rivals, seen: Outcome) -> Row:
    middles = {
        "last": np.zeros(len(seen.moves)),
        "similar": rivals.similar.middle,
        "trend": rivals.trend.middle,
    }
    return {
        **{f"miss_{name}": round(seen.miss(middle), 3) for name, middle in middles.items()},
        "miss_random": round(float(np.mean([seen.miss(f.middle) for f in rivals.random])), 3),
        **{f"pct_{name}": round(seen.miss_pct(middle), 3) for name, middle in middles.items()},
        "call_similar": int(np.sign(rivals.similar.middle[-1])),
        "call_trend": int(np.sign(rivals.trend.middle[-1])),
        "went": int(np.sign(seen.moves[-1])),
    }


def score_day(
    window: pd.DataFrame, table: FeatureTable, moves: FloatArray, symbol: str
) -> list[Row]:
    """Every forecast from the last day of `window` against the 30 days that followed it."""
    close = window["Close"].to_numpy()
    usual_day = _std(np.diff(np.log(close)))
    rng = np.random.default_rng([len(symbol), *symbol.encode(), window.index[-1].toordinal()])
    rows = []
    for horizon in HORIZONS:
        similar = find_similar_stretches(table, horizon)
        rivals = engines.rival_forecasts(close, table, similar, horizon, rng)
        seen = Outcome(moves[:horizon], usual_day * np.sqrt(np.arange(1, horizon + 1)))
        rows.append(
            {
                "horizon": horizon,
                **score_ranges(close, horizon, asset_type_of(symbol), rivals, seen),
                **score_midpoints(rivals, seen),
            }
        )
    return rows


def run_asset(folder: Path, gates: bool, job: tuple[Period, str]) -> tuple[list[Row], list[Row]]:
    """All past days of one asset: one row per day and, for the scores, one per day and horizon."""
    period, symbol = job
    prices = load_prices(folder, symbol)
    log_close = np.log(prices["Close"].to_numpy())
    days, details = [], []
    for day in past_days(prices, symbol, period):
        window = prices.iloc[day.row - WINDOW_ROWS[day.asset_type] + 1 : day.row + 1]
        table = build_feature_table(window["Close"], window)
        moves = log_close[day.row + 1 : day.row + LONGEST + 1] - log_close[day.row]
        key = {"symbol": symbol, "date": window.index[-1].date().isoformat()}
        if gates:
            days.append(key | gate_row(window, table, symbol))
            continue
        days.append(key | {"block": day.block} | describe(window["Close"].to_numpy(), moves))
        details.extend(key | row for row in score_day(window, table, moves, symbol))
    return days, details


def run(folder: Path, gates: bool, workers: int) -> tuple[pd.DataFrame, pd.DataFrame]:
    jobs = [(period, symbol) for period in SCORED for symbol in symbols_in(period)]
    work: Callable[[tuple[Period, str]], tuple[list[Row], list[Row]]] = partial(
        run_asset, folder, gates
    )
    with ProcessPoolExecutor(workers) as pool:
        parts = list(pool.map(work, jobs))
    return (
        pd.DataFrame([row for days, _ in parts for row in days]),
        pd.DataFrame([row for _, details in parts for row in details]),
    )


def save(rows: pd.DataFrame, name: str) -> None:
    rows.to_csv(RESULTS / f"{name}.csv", index=False, lineterminator="\n")


def write_summary() -> None:
    days, forecasts = (pd.read_csv(RESULTS / f"{name}.csv") for name in ("days", "forecasts"))
    gates = RESULTS / "gates.csv"
    summary = summarize(days, forecasts, pd.read_csv(gates) if gates.exists() else None)
    text = json.dumps(summary, indent=1) + "\n"
    (RESULTS / "summary.json").write_text(text, encoding="utf-8", newline="\n")


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--prices", type=Path, help="folder with <symbol>.csv files")
    parser.add_argument("--download", action="store_true", help="fetch the prices from Yahoo first")
    parser.add_argument("--gates", action="store_true", help="replay the quality gates (long)")
    parser.add_argument("--workers", type=int, default=6)
    args = parser.parse_args()
    if args.prices is None and (args.download or args.gates):
        parser.error("--download and --gates need --prices")
    if args.download:
        download_prices(args.prices)
        return
    if args.prices is not None:
        days, details = run(args.prices, args.gates, args.workers)
        RESULTS.mkdir(exist_ok=True)
        if args.gates:
            save(days, "gates")
        else:
            save(days, "days")
            save(details, "forecasts")
        print(f"{len(days):,} past days of {days['symbol'].nunique()} assets written to {RESULTS}")
    write_summary()


if __name__ == "__main__":
    main()
