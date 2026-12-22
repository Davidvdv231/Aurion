from __future__ import annotations

import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Literal
from urllib.error import HTTPError, URLError
from urllib.request import Request as UrlRequest
from urllib.request import urlopen

import numpy as np
import pandas as pd

from backend.config import Settings
from backend.errors import ServiceError
from backend.services.cache import CacheBackend
from backend.services.quote_units import (
    QuoteUnit,
    infer_quote_unit,
    parse_quote_unit,
    to_currency_units,
)
from backend.services.trading_calendar import exchange_for, is_bar_complete
from backend.services.yahoo import DailyBars, fetch_daily_bars
from backend.ticker_catalog import (
    CRYPTO_EXACT_ALIASES,
    STOCK_EXACT_ALIASES,
    AssetType,
    get_ticker_metadata,
    top_catalog_tickers,
)

logger = logging.getLogger("stock_predictor.market_data")

MARKET_SUFFIXES = (".AS", ".BR", ".PA", ".DE", ".L", ".MI", ".MC", ".SW", ".TO", ".V")
# Bump when the meaning of cached prices changes, so an upgrade never reads the old kind.
HISTORY_CACHE_VERSION = 2
DataQuality = Literal["clean", "patched", "degraded"]

PROVIDER_PROBE_SYMBOL = "SPY"


@dataclass(slots=True)
class MarketSeries:
    close: pd.Series
    resolved_symbol: str
    # ISO 4217. Prices are in whole units of it, whatever unit the exchange quotes in.
    currency: str
    source: str
    ohlcv: pd.DataFrame | None = None
    # The exchange's own price label: "GBp" for a London share quoted in pence.
    quoted_as: str | None = None
    name: str | None = None
    data_quality: DataQuality = "clean"
    data_warnings: list[str] = field(default_factory=list)
    stale: bool = False


def _check_ohlcv_integrity(
    close: pd.Series, symbol: str
) -> tuple[pd.Series, DataQuality, list[str]]:
    """Validate and patch OHLCV close series. Returns (patched_series, quality, warnings)."""
    warnings: list[str] = []
    quality: DataQuality = "clean"

    # NaN ratio check
    nan_count = int(close.isna().sum())
    nan_ratio = nan_count / len(close) if len(close) > 0 else 0.0
    if nan_ratio > 0.05:
        warnings.append(f"High NaN ratio ({nan_ratio:.1%}, {nan_count} points) — forward-filled.")
        quality = "degraded"
    elif nan_count > 0:
        warnings.append(f"{nan_count} NaN values forward-filled.")
        quality = "patched"

    if nan_count > 0:
        close = close.ffill().bfill()

    # Gap detection (>5 consecutive missing trading days)
    if hasattr(close.index, "to_series"):
        day_gaps = close.index.to_series().diff().dt.days
        max_gap = int(day_gaps.max()) if len(day_gaps) > 1 else 0
        if max_gap > 7:  # 5 trading days ≈ 7 calendar days
            warnings.append(f"Suspicious gap of {max_gap} calendar days detected.")
            if quality == "clean":
                quality = "patched"

    # Extreme outlier detection (daily return > ±50%)
    returns = close.pct_change().abs()
    extreme_count = int((returns > 0.50).sum())
    if extreme_count > 0:
        warnings.append(
            f"{extreme_count} extreme daily moves (>50%) — possible split or data error."
        )
        quality = "degraded"

    if warnings:
        logger.warning("OHLCV integrity issues for %s: %s", symbol, "; ".join(warnings))

    return close, quality, warnings


def _check_staleness(close: pd.Series, asset_type: AssetType) -> bool:
    """Return True if the most recent data point is older than 3 trading days."""
    if close.empty:
        return True
    last_date = pd.Timestamp(close.index[-1])
    now = pd.Timestamp.now(tz="UTC")
    if last_date.tzinfo is None:
        last_date = last_date.tz_localize("UTC")
    calendar_days = (now - last_date).days
    # 3 trading days ≈ 5 calendar days (weekends) for stocks, 3 days for crypto (24/7)
    threshold = 3 if asset_type == "crypto" else 5
    return calendar_days > threshold


def normalize_symbol_input(symbol: str) -> str:
    return symbol.strip().upper()


def candidate_symbols(symbol: str, asset_type: AssetType) -> list[str]:
    candidates: list[str] = []

    catalog_match = get_ticker_metadata(symbol, asset_type=asset_type)
    if catalog_match:
        candidates.append(catalog_match["symbol"])

    aliases = STOCK_EXACT_ALIASES if asset_type == "stock" else CRYPTO_EXACT_ALIASES
    alias = aliases.get(symbol)
    if alias:
        candidates.append(alias)

    candidates.append(symbol)

    if asset_type == "stock":
        if "." not in symbol:
            candidates.extend(f"{symbol}{suffix}" for suffix in MARKET_SUFFIXES)
            if symbol.endswith("A") and len(symbol) >= 5:
                candidates.append(f"{symbol[:-1]}.AS")
    else:
        if symbol.endswith("USD") and "-" not in symbol and len(symbol) > 3:
            candidates.append(f"{symbol[:-3]}-USD")
        if symbol.endswith("USDT") and "-" not in symbol and len(symbol) > 4:
            candidates.append(f"{symbol[:-4]}-USD")
        if "-" not in symbol:
            candidates.append(f"{symbol}-USD")

    return list(dict.fromkeys(candidates))


def infer_currency(symbol: str, asset_type: AssetType) -> str | None:
    """The currency a symbol usually trades in, or None when Aurion does not know the venue."""
    unit = infer_quote_unit(symbol, asset_type)
    return unit.currency if unit else None


def _resolve_quote_unit(
    symbol: str, asset_type: AssetType, provider_label: str | None
) -> tuple[QuoteUnit | None, str | None]:
    """The unit prices arrive in, and a warning when the provider did not confirm it."""
    if provider_label:
        return parse_quote_unit(provider_label), None
    inferred = infer_quote_unit(symbol, asset_type)
    if inferred is None:
        return None, None
    if inferred.currency == "USD":
        return inferred, None
    return inferred, (
        f"The provider did not state the price unit; assumed {inferred.quoted_as}, "
        "the usual unit on this exchange."
    )


def _drop_unfinished_session(
    frame: pd.DataFrame, symbol: str, asset_type: AssetType
) -> pd.DataFrame:
    """Leave out today's bar while the market is open: its "close" is only the latest price."""
    if frame.empty:
        return frame
    last_day = pd.Timestamp(frame.index[-1]).date()
    if is_bar_complete(last_day, asset_type, exchange_for(symbol, asset_type)):
        return frame
    return frame.iloc[:-1]


def _serialize_close_series(close: pd.Series) -> list[dict[str, Any]]:
    return [{"date": idx.date().isoformat(), "close": float(price)} for idx, price in close.items()]


def _deserialize_close_series(points: list[dict[str, Any]]) -> pd.Series:
    dates = [pd.Timestamp(row["date"]) for row in points]
    values = [float(row["close"]) for row in points]
    return pd.Series(values, index=dates, dtype=float)


def _raw_close_column(frame: pd.DataFrame) -> pd.Series:
    column = frame["Close"]
    return column.iloc[:, 0] if isinstance(column, pd.DataFrame) else column


def _coerce_ohlcv_frame(frame: pd.DataFrame) -> pd.DataFrame | None:
    columns: dict[str, pd.Series] = {}
    for name in ("Open", "High", "Low", "Close", "Volume"):
        if name not in frame:
            continue
        column = frame[name]
        series = column.iloc[:, 0] if isinstance(column, pd.DataFrame) else column
        columns[name] = pd.to_numeric(series, errors="coerce")

    if "Close" not in columns:
        return None

    ohlcv = pd.DataFrame(columns).replace([np.inf, -np.inf], np.nan).sort_index()
    ohlcv = ohlcv[~ohlcv.index.duplicated(keep="last")]
    close = ohlcv.loc[ohlcv["Close"] > 0, "Close"].dropna()
    if close.empty:
        return None

    ohlcv = ohlcv.reindex(close.index)
    ohlcv["Close"] = close.astype(float)
    for name in ("Open", "High", "Low"):
        if name in ohlcv:
            ohlcv[name] = ohlcv[name].where(ohlcv[name] > 0).fillna(close).astype(float)
        else:
            ohlcv[name] = close.astype(float)
    if "Volume" in ohlcv:
        ohlcv["Volume"] = ohlcv["Volume"].fillna(0.0).clip(lower=0).astype(float)
    else:
        ohlcv["Volume"] = 0.0

    return ohlcv[["Open", "High", "Low", "Close", "Volume"]]


def _serialize_ohlcv_frame(frame: pd.DataFrame) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for idx, row in frame.iterrows():
        rows.append(
            {
                "date": idx.date().isoformat(),
                "open": float(row["Open"]),
                "high": float(row["High"]),
                "low": float(row["Low"]),
                "close": float(row["Close"]),
                "volume": float(row["Volume"]),
            }
        )
    return rows


def _deserialize_ohlcv_frame(points: list[dict[str, Any]]) -> pd.DataFrame:
    index = [pd.Timestamp(row["date"]) for row in points]
    return pd.DataFrame(
        {
            "Open": [float(row["open"]) for row in points],
            "High": [float(row["high"]) for row in points],
            "Low": [float(row["low"]) for row in points],
            "Close": [float(row["close"]) for row in points],
            "Volume": [float(row["volume"]) for row in points],
        },
        index=index,
        dtype=float,
    )


def _provider_reachable() -> bool:
    # An unknown ticker and an unreachable provider can both come back empty, so ask for a symbol
    # that certainly exists before telling someone their ticker does not.
    try:
        bars = fetch_daily_bars(PROVIDER_PROBE_SYMBOL, period="5d", timeout=6)
    except Exception as exc:
        logger.warning("Yahoo reachability probe failed: %s", exc)
        return False
    return not bars.frame.empty


def fetch_close_prices(
    symbol: str,
    asset_type: AssetType,
    cache_backend: CacheBackend,
    settings: Settings,
) -> MarketSeries:
    cache_key = f"history:v{HISTORY_CACHE_VERSION}:{asset_type}:{symbol}"
    cached_payload = cache_backend.get_json(cache_key)
    if isinstance(cached_payload, dict):
        points = cached_payload.get("points")
        ohlcv_points = cached_payload.get("ohlcv")
        resolved_symbol = cached_payload.get("resolved_symbol")
        currency = cached_payload.get("currency")
        provider = cached_payload.get("provider", "yfinance")
        data_quality = cached_payload.get("data_quality", "clean")
        data_warnings = cached_payload.get("data_warnings", [])
        if (
            isinstance(points, list)
            and points
            and isinstance(resolved_symbol, str)
            and isinstance(currency, str)
        ):
            try:
                close = _deserialize_close_series(points)
                ohlcv = (
                    _deserialize_ohlcv_frame(ohlcv_points)
                    if isinstance(ohlcv_points, list) and ohlcv_points
                    else pd.DataFrame({"Close": close}, index=close.index, dtype=float)
                )
                if (
                    not np.isfinite(close).all()
                    or (close <= 0).any()
                    or close.index.hasnans
                    or not close.index.is_monotonic_increasing
                    or close.index.has_duplicates
                ):
                    raise ValueError("Invalid cached price observations")
                if not ohlcv.index.equals(close.index) or not np.isfinite(ohlcv.to_numpy()).all():
                    raise ValueError("Invalid cached OHLCV observations")
                stale = _check_staleness(close, asset_type)
                warnings = list(data_warnings) if isinstance(data_warnings, list) else []
                if stale and "Data may be stale (last point >3 trading days old)." not in warnings:
                    warnings.append("Data may be stale (last point >3 trading days old).")
                return MarketSeries(
                    close=close,
                    ohlcv=ohlcv,
                    resolved_symbol=resolved_symbol,
                    currency=currency,
                    source=f"cache:{provider}",
                    data_quality=data_quality
                    if data_quality in {"clean", "patched", "degraded"}
                    else "clean",
                    data_warnings=warnings,
                    stale=stale,
                    quoted_as=cached_payload.get("quoted_as"),
                    name=cached_payload.get("name"),
                )
            except (KeyError, TypeError, ValueError, OverflowError):
                logger.warning("Ignoring malformed history cache for %s", symbol)

    end = datetime.now(timezone.utc)
    lookback_days = 730 if asset_type == "stock" else 540
    start = end - timedelta(days=lookback_days)
    insufficient_history_matches: list[str] = []
    provider_error: Exception | None = None
    deadline = time.monotonic() + settings.blocking_task_timeout_seconds

    for candidate in candidate_symbols(symbol, asset_type=asset_type):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ServiceError(
                status_code=504,
                code="market_data_timeout",
                message="Market data lookup timed out.",
                retryable=True,
            )
        try:
            bars: DailyBars = fetch_daily_bars(
                candidate,
                start=start.date(),
                end=(end + timedelta(days=1)).date(),
                timeout=min(12.0, remaining),
            )
        except Exception as exc:
            provider_error = exc
            logger.warning("Yahoo history failed for candidate=%s: %s", candidate, exc)
            continue

        if bars.frame.empty or "Close" not in bars.frame:
            continue
        unit, unit_warning = _resolve_quote_unit(candidate, asset_type, bars.quote_currency)
        if unit is None:
            # Showing a price in a guessed currency is worse than showing none.
            provider_error = ValueError(f"No currency reported for {candidate}")
            logger.warning("Yahoo did not state a currency for candidate=%s", candidate)
            continue
        frame = to_currency_units(_drop_unfinished_session(bars.frame, candidate, asset_type), unit)

        ohlcv = _coerce_ohlcv_frame(frame)
        if ohlcv is None:
            continue
        close = ohlcv["Close"]
        close = close.dropna()

        if len(close) < 60:
            insufficient_history_matches.append(candidate)
            continue

        close, data_quality, data_warnings = _check_ohlcv_integrity(close, candidate)
        # Days without a close are routine provider gaps; non-positive, infinite or
        # duplicate observations mean the provider sent bad data.
        missing_rows = int(_raw_close_column(frame).isna().sum())
        invalid_rows = len(frame) - len(close) - missing_rows
        if invalid_rows > 0:
            data_quality = "degraded"
            data_warnings.append(f"Removed {invalid_rows} invalid or duplicate price observations.")
        if missing_rows > 0:
            if data_quality == "clean":
                data_quality = "patched"
            data_warnings.append(f"Dropped {missing_rows} days without a closing price.")
        ohlcv = ohlcv.reindex(close.index).copy()
        ohlcv["Close"] = close
        for name in ("Open", "High", "Low"):
            ohlcv[name] = pd.to_numeric(ohlcv[name], errors="coerce").fillna(close).astype(float)
        ohlcv["Volume"] = pd.to_numeric(ohlcv["Volume"], errors="coerce").fillna(0.0).astype(float)
        if unit_warning:
            data_warnings.append(unit_warning)
        stale = _check_staleness(close, asset_type)
        if stale:
            data_warnings.append("Data may be stale (last point >3 trading days old).")
            logger.warning("Stale data for %s: last date %s", candidate, close.index[-1])

        # Re-check length after patching (ffill shouldn't reduce it, but be safe)
        if len(close.dropna()) < 60:
            insufficient_history_matches.append(candidate)
            continue

        serialized = {
            "provider": "yfinance",
            "resolved_symbol": candidate,
            "currency": unit.currency,
            "quoted_as": unit.quoted_as,
            "name": bars.name,
            "data_quality": data_quality,
            "data_warnings": data_warnings,
            "points": _serialize_close_series(close),
            "ohlcv": _serialize_ohlcv_frame(ohlcv),
            "stale": stale,
        }
        cache_backend.set_json(cache_key, serialized, settings.history_cache_ttl_seconds)

        return MarketSeries(
            close=close,
            ohlcv=ohlcv,
            resolved_symbol=candidate,
            currency=unit.currency,
            source="yfinance",
            data_quality=data_quality,
            data_warnings=data_warnings,
            stale=stale,
            quoted_as=unit.quoted_as,
            name=bars.name,
        )

    if insufficient_history_matches:
        raise ServiceError(
            status_code=400,
            code="insufficient_history",
            message=(
                "Data found but insufficient history for a reliable forecast "
                f"(ticker: {insufficient_history_matches[0]})."
            ),
            provider="yfinance",
        )

    if provider_error is not None or not _provider_reachable():
        raise ServiceError(
            status_code=502,
            code="provider_unavailable",
            message="Market data provider temporarily unavailable.",
            provider="yfinance",
            retryable=True,
        )

    detail = (
        "No crypto data found. Try BTC, ETH, SOL or BTC-USD."
        if asset_type == "crypto"
        else "No price data found. Try a Yahoo ticker like AAPL, INGA.AS, HEIA.AS, KBC.BR."
    )
    raise ServiceError(status_code=404, code="not_found", message=detail, provider="yfinance")


def _fetch_yahoo_trending(region: str = "US", count: int = 20) -> list[str]:
    url = (
        f"https://query2.finance.yahoo.com/v1/finance/trending/{region}"
        f"?count={count}&lang=en-US&region={region}"
    )
    request = UrlRequest(url, headers={"User-Agent": "stock-crypto-predictor/0.5"})

    try:
        with urlopen(request, timeout=6) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as exc:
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
        if isinstance(symbol, str) and symbol.strip():
            symbols.append(symbol.strip().upper())

    return symbols


def _fetch_coingecko_top(count: int = 20) -> list[dict]:
    url = (
        "https://api.coingecko.com/api/v3/coins/markets"
        f"?vs_currency=usd&order=market_cap_desc&per_page={count}&page=1&sparkline=false"
    )
    request = UrlRequest(url, headers={"User-Agent": "stock-crypto-predictor/0.5"})

    try:
        with urlopen(request, timeout=8) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as exc:
        logger.warning("CoinGecko top assets fetch failed: %s", exc)
        return []

    if not isinstance(payload, list):
        return []

    items: list[dict] = []
    for index, row in enumerate(payload):
        if not isinstance(row, dict):
            continue

        symbol_raw = row.get("symbol")
        name_raw = row.get("name")
        if not isinstance(symbol_raw, str) or not symbol_raw.strip():
            continue

        symbol = f"{symbol_raw.strip().upper()}-USD"
        name = (
            name_raw.strip()
            if isinstance(name_raw, str) and name_raw.strip()
            else symbol_raw.upper()
        )
        popularity = max(1000 - (index * 20), 100)
        items.append(
            {
                "symbol": symbol,
                "name": name,
                "exchange": "Crypto",
                "region": "GLOBAL",
                "popularity": popularity,
                "asset_type": "crypto",
            }
        )

    return items


def resolve_top_assets(
    limit: int,
    asset_type: AssetType,
    cache_backend: CacheBackend,
    settings: Settings,
) -> tuple[list[dict], str]:
    cache_key = f"top-assets:{asset_type}"
    cached_payload = cache_backend.get_json(cache_key)
    if isinstance(cached_payload, dict):
        cached_items = cached_payload.get("items")
        cached_source = cached_payload.get("source", "unknown")
        if isinstance(cached_items, list) and len(cached_items) >= limit:
            return cached_items[:limit], f"cache:{cached_source}"

    if asset_type == "stock":
        # Fetch the three trending regions in parallel. Sequentially, three
        # 6-second urlopen timeouts can exceed the route-level top_assets_timeout
        # (default 8s) and force a 504 even though one slow region was the only
        # culprit. Running them concurrently bounds total wall time to ~max(timeouts).
        regions = ("US", "NL", "BE")
        with ThreadPoolExecutor(max_workers=len(regions), thread_name_prefix="yfin-trend") as ex:
            results = list(ex.map(lambda r: _fetch_yahoo_trending(region=r, count=15), regions))
        live_symbols: list[str] = [sym for chunk in results for sym in chunk]
        live_symbols = list(dict.fromkeys(live_symbols))
        source = "live_yahoo" if live_symbols else "catalog_fallback"
        fallback_symbols = [
            row["symbol"] for row in top_catalog_tickers(limit=25, asset_type="stock")
        ]
        merged_symbols = list(dict.fromkeys([*live_symbols, *fallback_symbols]))

        items: list[dict] = []
        live_set = set(live_symbols)
        for symbol in merged_symbols:
            metadata = get_ticker_metadata(symbol, asset_type="stock")
            item = metadata or {
                "symbol": symbol,
                "name": symbol,
                "exchange": "Yahoo",
                "region": "GLOBAL",
                "popularity": 0,
                "asset_type": "stock",
            }
            item["source"] = "live_yahoo" if symbol in live_set else "catalog"
            items.append(item)
            if len(items) >= 25:
                break
    else:
        live_items = _fetch_coingecko_top(count=25)
        source = "live_coingecko" if live_items else "catalog_fallback"

        live_symbols = [row["symbol"] for row in live_items]
        fallback_symbols = [
            row["symbol"] for row in top_catalog_tickers(limit=25, asset_type="crypto")
        ]
        merged_symbols = list(dict.fromkeys([*live_symbols, *fallback_symbols]))
        live_map = {row["symbol"]: row for row in live_items}

        items = []
        live_set = set(live_symbols)
        for symbol in merged_symbols:
            metadata = get_ticker_metadata(symbol, asset_type="crypto")
            item = (
                metadata
                or live_map.get(symbol)
                or {
                    "symbol": symbol,
                    "name": symbol.replace("-USD", ""),
                    "exchange": "Crypto",
                    "region": "GLOBAL",
                    "popularity": 0,
                    "asset_type": "crypto",
                }
            )
            item["source"] = "live_coingecko" if symbol in live_set else "catalog"
            items.append(item)
            if len(items) >= 25:
                break

    cache_backend.set_json(
        cache_key,
        {"source": source, "items": items},
        settings.top_cache_ttl_seconds,
    )
    return items[:limit], source
