#!/usr/bin/env python3
"""Print what Aurion tells a reader about its own past, for a few assets, as a Markdown table.

Usage:
    python scripts/generate_backtest.py
    python scripts/generate_backtest.py --output backtest.md

It downloads today's prices, so the numbers change with the market. They describe a handful of
assets over two years. The evidence for the forecast itself is in research/2026-12-range-study.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path
from typing import Final

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.config import get_settings  # noqa: E402
from backend.errors import ServiceError  # noqa: E402
from backend.ml.model import NotEnoughHistory  # noqa: E402
from backend.ml.service import analyse_similar_periods  # noqa: E402
from backend.services.assessment import compare_midpoints, evaluate  # noqa: E402
from backend.services.cache import CacheBackend  # noqa: E402
from backend.services.market_data import fetch_close_prices  # noqa: E402
from backend.services.market_series import MarketSeries  # noqa: E402
from backend.services.range_forecast import backtest_range, score_forecasts  # noqa: E402
from backend.ticker_catalog import AssetType  # noqa: E402

ASSETS: Final[tuple[tuple[str, AssetType], ...]] = (
    ("AAPL", "stock"),
    ("MSFT", "stock"),
    ("GOOG", "stock"),
    ("TSLA", "stock"),
    ("AMZN", "stock"),
    ("NVDA", "stock"),
    ("BTC-USD", "crypto"),
    ("ETH-USD", "crypto"),
)
HORIZON: Final = 30
VERDICTS: Final = {
    "as_intended": "As intended",
    "too_narrow": "Too narrow",
    "too_wide": "Too wide",
    "untested": "Not tested",
}
HEADER: Final = (
    "| Asset | Days of prices | Range held (80% intended) | Verdict | Windows side by side "
    "| Last price missed by | Similar periods missed by |\n"
    "| --- | ---: | ---: | --- | ---: | ---: | ---: |"
)


def _percent(value: float | None, digits: int) -> str:
    return "Not tested" if value is None else f"{value:.{digits}f}%"


def describe(series: MarketSeries, asset_type: AssetType, horizon: int = HORIZON) -> str:
    """One table row, from the same tests the app shows."""
    prices = series.close.to_numpy(dtype=float)
    past = backtest_range(prices, horizon, asset_type)
    record = evaluate(past, past)
    midpoints = analyse_similar_periods(series.close, series.ohlcv, horizon).past
    similar = last_price = None
    if midpoints is not None:
        similar = score_forecasts(prices, horizon, asset_type, midpoints.origins, midpoints.centers)
        last_price = score_forecasts(prices, horizon, asset_type, midpoints.origins)
    missed = {
        score.method: score.mape
        for score in compare_midpoints(similar, last_price, similar_served=False)
    }
    held = None if record.range_held is None else record.range_held * 100
    cells = (
        series.resolved_symbol,
        str(len(prices)),
        _percent(held, 0),
        VERDICTS[record.range_verdict],
        str(record.independent_windows or 0),
        _percent(missed.get("last_price"), 2),
        _percent(missed.get("similar_periods"), 2),
    )
    return f"| {' | '.join(cells)} |"


def build_report(assets: Sequence[tuple[str, AssetType]]) -> str:
    settings = get_settings()
    cache = CacheBackend(settings)
    rows = []
    for symbol, asset_type in assets:
        try:
            series = fetch_close_prices(symbol, asset_type, cache, settings)
            rows.append(describe(series, asset_type))
        except ServiceError as exc:
            print(f"Skipped {symbol}: {exc.message}", file=sys.stderr)
        except NotEnoughHistory as exc:
            print(f"Skipped {symbol}: {exc}", file=sys.stderr)
    if not rows:
        raise SystemExit("No asset could be tested.")
    made = datetime.now(timezone.utc).date().isoformat()
    table = "\n".join([HEADER, *rows])
    return (
        f"Forecasts of {HORIZON} days, tested on every past day in the prices the app downloads. "
        f"Made on {made}.\n\n{table}\n"
    )


def main(arguments: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--output", type=Path, help="write the table to this file instead")
    output = parser.parse_args(arguments).output
    report = build_report(ASSETS)
    if output is None:
        print(report)
    else:
        output.write_text(report, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
