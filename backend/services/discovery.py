"""Which assets to suggest: what is trending now, topped up from Aurion's own catalog."""

from __future__ import annotations

import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from itertools import islice
from typing import Any
from urllib.request import Request as UrlRequest
from urllib.request import urlopen

from pydantic import ValidationError

from backend.coin_symbols import YAHOO_SYMBOL_BY_COIN
from backend.config import Settings
from backend.models import TickerItem
from backend.services.cache import CacheBackend
from backend.ticker_catalog import AssetType, get_ticker_metadata, top_catalog_tickers

logger = logging.getLogger("stock_predictor.discovery")

# URLError, HTTPError and timeouts are OSErrors; a connection cut mid-answer is an HTTPException.
PROVIDER_FAILURES = (OSError, HTTPException, ValueError)
TRENDING_REGIONS = ("US", "NL", "BE")
MAX_ITEMS = 25
# About half of the largest coins stand for a currency or have no price at Yahoo.
COINS_TO_LOOK_AT = 100
# Keep a catalog-only answer briefly, so live suggestions return soon after an outage.
FALLBACK_TTL_SECONDS = 60
MAX_SYMBOL_LENGTH = 20
# A real answer is at most 90 kB. Without limits a broken or hostile one could fill the memory, or
# keep a thread busy for hours by sending one byte at a time.
MAX_ANSWER_BYTES = 1_000_000
MAX_ANSWER_SECONDS = 8.0
READ_SIZE = 64 * 1024


def _fetch_json(url: str, timeout: float) -> Any:
    request = UrlRequest(url, headers={"User-Agent": "stock-crypto-predictor/0.5"})
    give_up_at = time.monotonic() + MAX_ANSWER_SECONDS
    answer = b""
    with urlopen(request, timeout=timeout) as response:
        while chunk := response.read1(READ_SIZE):
            answer += chunk
            if len(answer) > MAX_ANSWER_BYTES:
                raise ValueError("The answer is too large.")
            if time.monotonic() > give_up_at:
                raise TimeoutError("The answer took too long to arrive.")
    return json.loads(answer)


def _is_share(symbol: str) -> bool:
    """Yahoo's trending feed mixes in indices (^GSPC), futures and currencies (GC=F), and coins."""
    is_coin = (
        symbol.endswith("-USD") or get_ticker_metadata(symbol, asset_type="crypto") is not None
    )
    fits = 0 < len(symbol) <= MAX_SYMBOL_LENGTH
    return fits and "^" not in symbol and "=" not in symbol and not is_coin


def _fetch_yahoo_trending(region: str = "US", count: int = 20) -> list[str]:
    url = (
        f"https://query2.finance.yahoo.com/v1/finance/trending/{region}"
        f"?count={count}&lang=en-US&region={region}"
    )
    try:
        payload = _fetch_json(url, timeout=6)
    except PROVIDER_FAILURES as exc:
        logger.warning("Yahoo trending fetch failed for region=%s: %s", region, exc)
        return []

    finance = payload.get("finance") if isinstance(payload, dict) else None
    result = finance.get("result") if isinstance(finance, dict) else None
    if not isinstance(result, list) or not result:
        return []

    quotes = result[0].get("quotes") if isinstance(result[0], dict) else None
    if not isinstance(quotes, list):
        return []

    symbols: list[str] = []
    for quote in quotes:
        symbol = quote.get("symbol") if isinstance(quote, dict) else None
        if isinstance(symbol, str) and _is_share(symbol.strip().upper()):
            symbols.append(symbol.strip().upper())

    return symbols


def _placeholder(symbol: str, asset_type: AssetType) -> dict[str, Any]:
    is_crypto = asset_type == "crypto"
    return {
        "symbol": symbol,
        "name": symbol.replace("-USD", "") if is_crypto else symbol,
        "exchange": "Crypto" if is_crypto else "Yahoo",
        "region": "GLOBAL",
        "popularity": 0,
        "asset_type": asset_type,
    }


def _fetch_coingecko_top(count: int = 20) -> list[dict[str, Any]]:
    """The largest coins that Yahoo can price, largest first."""
    url = (
        "https://api.coingecko.com/api/v3/coins/markets"
        f"?vs_currency=usd&order=market_cap_desc&per_page={COINS_TO_LOOK_AT}&page=1&sparkline=false"
    )
    try:
        payload = _fetch_json(url, timeout=8)
    except PROVIDER_FAILURES as exc:
        logger.warning("CoinGecko top assets fetch failed: %s", exc)
        return []

    if not isinstance(payload, list):
        return []

    coins: dict[str, object] = {}
    for row in payload:
        coin_id = row.get("id") if isinstance(row, dict) else None
        symbol = YAHOO_SYMBOL_BY_COIN.get(coin_id) if isinstance(coin_id, str) else None
        if symbol is not None:
            coins[symbol] = row.get("name")
    return [
        _coin_item(symbol, name, popularity=max(1000 - index * 20, 100))
        for index, (symbol, name) in enumerate(islice(coins.items(), count))
    ]


def _coin_item(symbol: str, name: object, popularity: int) -> dict[str, Any]:
    item = {**_placeholder(symbol, "crypto"), "popularity": popularity}
    return {**item, "name": name.strip()} if isinstance(name, str) and name.strip() else item


def _live_items(asset_type: AssetType) -> tuple[dict[str, dict[str, Any]], str]:
    """Live suggestions by symbol, in order, with the name of their source."""
    if asset_type == "crypto":
        coins = _fetch_coingecko_top(count=MAX_ITEMS)
        return {coin["symbol"]: coin for coin in coins}, "live_coingecko"
    # In parallel: one slow region must not push the others past the route timeout.
    with ThreadPoolExecutor(max_workers=len(TRENDING_REGIONS)) as executor:
        regions = executor.map(
            lambda region: _fetch_yahoo_trending(region=region, count=15), TRENDING_REGIONS
        )
        symbols = dict.fromkeys(symbol for region in regions for symbol in region)
    return {symbol: _placeholder(symbol, "stock") for symbol in symbols}, "live_yahoo"


def _usable_items(cached: object) -> list[dict[str, Any]]:
    items = cached.get("items") if isinstance(cached, dict) else None
    if not isinstance(items, list):
        return []
    try:
        for item in items:
            TickerItem.model_validate(item)
    except ValidationError:
        logger.warning("Ignoring unusable suggestions in the cache")
        return []
    return items


def resolve_top_assets(
    limit: int,
    asset_type: AssetType,
    cache_backend: CacheBackend,
    settings: Settings,
) -> tuple[list[dict[str, Any]], str]:
    cache_key = f"top-assets:{asset_type}"
    cached = cache_backend.get_json(cache_key)
    known = _usable_items(cached)
    if isinstance(cached, dict) and len(known) >= limit:
        return known[:limit], f"cache:{cached.get('source', 'unknown')}"

    live, live_source = _live_items(asset_type)
    catalog = [row["symbol"] for row in top_catalog_tickers(limit=MAX_ITEMS, asset_type=asset_type)]
    items = [
        {
            **(
                get_ticker_metadata(symbol, asset_type=asset_type)
                or live.get(symbol)
                or _placeholder(symbol, asset_type)
            ),
            "source": live_source if symbol in live else "catalog",
        }
        for symbol in list(dict.fromkeys([*live, *catalog]))[:MAX_ITEMS]
    ]
    source = live_source if live else "catalog_fallback"
    ttl = settings.top_cache_ttl_seconds
    cache_backend.set_json(
        cache_key,
        {"source": source, "items": items},
        ttl if live else min(ttl, FALLBACK_TTL_SECONDS),
    )
    return items[:limit], source
