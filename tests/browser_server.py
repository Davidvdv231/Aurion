"""The real Aurion app for browser tests, with made-up prices in the place of Yahoo.

Only the boundary to the provider is replaced: routes, validation, forecasting, caching and
middleware are the real ones. Every symbol gets a price history of its own that is the same in
every run. Symbols starting with "ZZ" do not exist, and "NEWCO" has traded for 30 days.
"""

from __future__ import annotations

import zlib
from unittest.mock import patch

import numpy as np
import pandas as pd

import backend.routes.api as api
import backend.services.exchange_rates as exchange_rates
import backend.services.market_data as market_data
from backend.services.yahoo import DailyBars
from backend.ticker_catalog import AssetType, top_catalog_tickers

DAYS = 600
SHORT_DAYS = 30
CURRENCIES = {".L": "GBp", ".AS": "EUR", ".BR": "EUR", ".DE": "EUR", ".PA": "EUR"}


def _made_up_bars(symbol: str) -> pd.DataFrame:
    """A random walk that ends yesterday, or on the last trading day before today."""
    is_coin = symbol.endswith("-USD")
    rows = SHORT_DAYS if symbol == "NEWCO" else DAYS
    yesterday = pd.Timestamp.now().normalize() - pd.Timedelta(days=1)
    index = pd.date_range(end=yesterday, periods=rows, freq="D" if is_coin else "B")
    random = np.random.default_rng(zlib.crc32(symbol.encode()))
    moves = random.standard_t(5, size=rows) * (0.022 if is_coin else 0.011)
    close = (40_000 if is_coin else 150) * np.exp(np.cumsum(moves - moves.mean()))
    return pd.DataFrame(
        {
            "Open": close,
            "High": close * 1.01,
            "Low": close * 0.99,
            "Close": close,
            "Volume": np.full(rows, 1_000_000.0),
        },
        index=index,
    )


def fetch_daily_bars(symbol: str, **_: object) -> DailyBars:
    if symbol.startswith("ZZ"):
        return DailyBars()
    if symbol.endswith("=X"):
        index = pd.date_range(end=pd.Timestamp.now().normalize(), periods=5, freq="B")
        return DailyBars(frame=pd.DataFrame({"Close": np.full(5, 0.9)}, index=index))
    suffix = f".{symbol.rpartition('.')[2]}" if "." in symbol else ""
    return DailyBars(
        frame=_made_up_bars(symbol),
        quote_currency=CURRENCIES.get(suffix, "USD"),
        name=f"{symbol.removesuffix('-USD').title()} Example",
    )


def top_assets(*, limit: int, asset_type: AssetType, **_: object) -> tuple[list[dict], str]:
    return top_catalog_tickers(limit=limit, asset_type=asset_type), "catalog_fallback"


market_data.fetch_daily_bars = fetch_daily_bars
exchange_rates.fetch_daily_bars = fetch_daily_bars
api.resolve_top_assets = top_assets

with patch("backend.config._load_local_env"):
    from backend.app import create_app

    app = create_app()
