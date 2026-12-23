"""Find the listing someone means and return its daily price history, checked and in one currency."""

from __future__ import annotations

import logging
import re
import time
from datetime import datetime, timedelta, timezone
from typing import NoReturn

import numpy as np
import pandas as pd

from backend.config import Settings
from backend.errors import ServiceError
from backend.services.cache import CacheBackend
from backend.services.market_series import (
    OHLCV_COLUMNS,
    DataQuality,
    MarketSeries,
    days_since,
    from_cache_payload,
    is_stale,
    to_cache_payload,
    with_staleness,
)
from backend.services.price_checks import (
    describe_extreme_moves,
    describe_gap,
    describe_invalid_prices,
    describe_missing_days,
)
from backend.services.quote_units import (
    QuoteUnit,
    infer_quote_unit,
    parse_quote_unit,
    to_currency_units,
)
from backend.services.trading_calendar import (
    exchange_for,
    finished_sessions_after,
    is_bar_complete,
)
from backend.services.yahoo import DailyBars, SymbolMismatchError, fetch_daily_bars
from backend.ticker_catalog import (
    CRYPTO_EXACT_ALIASES,
    STOCK_EXACT_ALIASES,
    AssetType,
    get_ticker_metadata,
)

logger = logging.getLogger("stock_predictor.market_data")

PROVIDER = "yfinance"
MARKET_SUFFIXES = (".AS", ".BR", ".PA", ".DE", ".L", ".MI", ".MC", ".SW", ".TO", ".V")
# Written BRK.B by brokers and news sites, BRK-B by Yahoo. No exchange uses these as a suffix.
CLASS_SHARE = re.compile(r"[A-Z]{1,5}\.[A-C]")
# Bump when the meaning of cached prices changes, so an upgrade never reads the old kind.
HISTORY_CACHE_VERSION = 4
# How long a refusal is remembered: an unknown symbol, or a coin asked for as a stock.
REFUSAL_TTL_SECONDS = 300
CRYPTO_INSTRUMENT = "CRYPTOCURRENCY"
# How Yahoo writes coins. Only used when it does not say what a symbol is.
COIN_PAIR = re.compile(r"[A-Z0-9]+-(USD|EUR|GBP|JPY|CAD|AUD|CHF|KRW|INR|BTC|ETH)")
MIN_HISTORY_ROWS = 60
# Beyond this the share has most likely been delisted, and "the next 30 days" are in the past.
MAX_DAYS_WITHOUT_PRICES = 30
MAX_MISSING_SHARE = 0.05
LOOKBACK_DAYS = {"stock": 730, "crypto": 540}
MAX_REQUEST_SECONDS = 12.0


def normalize_symbol_input(symbol: str) -> str:
    return symbol.strip().upper()


def candidate_symbols(symbol: str, asset_type: AssetType) -> list[str]:
    """Yahoo symbols someone may mean by `symbol`, most likely first."""
    known = get_ticker_metadata(symbol, asset_type=asset_type)
    aliases = STOCK_EXACT_ALIASES if asset_type == "stock" else CRYPTO_EXACT_ALIASES
    candidates = [known["symbol"]] if known else []
    if symbol in aliases:
        candidates.append(aliases[symbol])
    if asset_type == "stock":
        candidates.extend(_stock_spellings(symbol))
    else:
        candidates.extend(_crypto_spellings(symbol))
    return list(dict.fromkeys(candidates))


def _stock_spellings(symbol: str) -> list[str]:
    if CLASS_SHARE.fullmatch(symbol):
        return [symbol.replace(".", "-"), symbol]
    if "." in symbol:
        return [symbol]
    spellings = [symbol, *(f"{symbol}{suffix}" for suffix in MARKET_SUFFIXES)]
    if symbol.endswith("A") and len(symbol) >= 5:
        spellings.append(f"{symbol[:-1]}.AS")
    return spellings


def _crypto_spellings(symbol: str) -> list[str]:
    if "-" in symbol:
        pair = symbol.removesuffix("USDT-USD")
        # BTCUSDT-USD is how the apps send "BTCUSDT". Yahoo has only BTC-USD.
        spellings = [symbol, f"{pair}-USD"] if pair not in ("", symbol) else [symbol]
        return [CRYPTO_EXACT_ALIASES.get(spelling, spelling) for spelling in spellings]
    codes = [
        symbol[: -len(quote)]
        for quote in ("USDT", "USD")
        if symbol.endswith(quote) and len(symbol) > len(quote)
    ]
    # A bare coin code is a stock ticker at Yahoo, so only the dollar pair is tried. Where the table
    # knows the coin, its plain pair is left out: at Yahoo that is another coin, or none.
    return [CRYPTO_EXACT_ALIASES.get(code, f"{code}-USD") for code in (*codes, symbol)]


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


def _raw_close_column(frame: pd.DataFrame) -> pd.Series:
    column = frame["Close"]
    return column.iloc[:, 0] if isinstance(column, pd.DataFrame) else column


def _coerce_ohlcv_frame(frame: pd.DataFrame) -> pd.DataFrame | None:
    columns: dict[str, pd.Series] = {}
    for name in OHLCV_COLUMNS:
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

    return ohlcv[list(OHLCV_COLUMNS)]


def _history_key(candidates: list[str], asset_type: AssetType) -> str:
    # Every spelling of one asset leads to the same first candidate, so they share an entry.
    return f"history:v{HISTORY_CACHE_VERSION}:{asset_type}:{candidates[0]}"


def _read_cached_history(
    cache_backend: CacheBackend, key: str, asset_type: AssetType
) -> MarketSeries | None:
    payload = cache_backend.get_json(key)
    if not isinstance(payload, dict):
        return None
    try:
        return from_cache_payload(payload, asset_type)
    except ValueError as exc:
        logger.warning("Ignoring history cache entry %s: %s", key, exc)
        return None


def _check_prices(
    raw_close: pd.Series, close: pd.Series, overdue: pd.DatetimeIndex
) -> tuple[DataQuality, list[str]]:
    """Grade the usable closes against what the provider sent, and say what was wrong with it.

    Days without a close are routine at the provider. Non-positive, infinite or duplicate prices
    and extreme moves mean that it sent bad data. `overdue` are finished sessions after the last
    close: the provider sends an empty row for some of them and nothing for others.
    """
    missing = pd.DatetimeIndex(raw_close.index[raw_close.isna()])
    gap = describe_gap(close)
    bad = [
        *describe_extreme_moves(close),
        *describe_invalid_prices(len(raw_close) - len(close) - len(missing)),
    ]
    without_close = describe_missing_days(missing.union(overdue), pd.Timestamp(close.index[-1]))
    warnings = [*gap, *bad, *without_close]
    if bad or len(missing) > MAX_MISSING_SHARE * len(raw_close):
        return "degraded", warnings
    return ("patched" if warnings else "clean"), warnings


def _clean_series(
    bars: DailyBars, symbol: str, asset_type: AssetType, unit: QuoteUnit, unit_warning: str | None
) -> MarketSeries | None:
    """Usable daily prices from the provider's answer, or None when too little is left."""
    finished = _drop_unfinished_session(bars.frame, symbol, asset_type)
    frame = to_currency_units(finished, unit)
    ohlcv = _coerce_ohlcv_frame(frame) if not frame.empty else None
    if ohlcv is None or len(ohlcv) < MIN_HISTORY_ROWS:
        return None

    close = ohlcv["Close"]
    last_day = pd.Timestamp(close.index[-1]).date()
    overdue = finished_sessions_after(last_day, asset_type, exchange_for(symbol, asset_type))
    quality, warnings = _check_prices(_raw_close_column(frame), close, overdue)
    if warnings:
        logger.warning("Price history of %s: %s", symbol, " ".join(warnings))
    if unit_warning:
        warnings = [*warnings, unit_warning]

    stale = is_stale(close, asset_type)
    return MarketSeries(
        close=close,
        ohlcv=ohlcv,
        resolved_symbol=symbol,
        currency=unit.currency,
        source=PROVIDER,
        data_quality=quality,
        data_warnings=with_staleness(warnings, stale),
        stale=stale,
        quoted_as=unit.quoted_as,
        name=bars.name,
    )


def _raise_provider_unavailable(cause: Exception | None = None) -> NoReturn:
    raise ServiceError(
        status_code=502,
        code="provider_unavailable",
        message="Market data provider temporarily unavailable.",
        provider=PROVIDER,
        retryable=True,
    ) from cause


def _raise_not_found(asset_type: AssetType) -> NoReturn:
    raise ServiceError(
        status_code=404,
        code="not_found",
        message=(
            "No crypto data found. Try BTC, ETH, SOL or BTC-USD."
            if asset_type == "crypto"
            else "No price data found. Try a Yahoo ticker like AAPL, INGA.AS, HEIA.AS, KBC.BR."
        ),
        provider=PROVIDER,
    )


def _is_coin(symbol: str, bars: DailyBars) -> bool:
    if bars.instrument_type:
        return bars.instrument_type.upper() == CRYPTO_INSTRUMENT
    return COIN_PAIR.fullmatch(symbol) is not None


def _raise_wrong_type(symbol: str, right_type: AssetType) -> NoReturn:
    advice = (
        "is a cryptocurrency, not a stock. Search for it under crypto."
        if right_type == "crypto"
        else "is not a cryptocurrency. Search for it under stocks."
    )
    raise ServiceError(
        status_code=400,
        code="wrong_asset_type",
        message=f"{symbol} {advice}",
        provider=PROVIDER,
        details={"asset_type": right_type},
    )


def _raise_remembered(refusal: object, asset_type: AssetType) -> None:
    """Repeat an earlier refusal without asking the provider again."""
    if not isinstance(refusal, dict):
        return
    symbol = refusal.get("belongs_to_other_type")
    if isinstance(symbol, str):
        _raise_wrong_type(symbol, "stock" if asset_type == "crypto" else "crypto")
    _raise_not_found(asset_type)


def _download_bars(
    candidates: list[str], asset_type: AssetType, settings: Settings
) -> tuple[str, DailyBars] | None:
    """The first candidate Yahoo knows. None when it knows none of them.

    Only a clear "no such symbol" moves on to the next candidate. After any other failure the next
    one could be a different company with the same code on another exchange: AT&T and Telus are both
    "T".
    """
    end = datetime.now(timezone.utc)
    start = end - timedelta(days=LOOKBACK_DAYS[asset_type])
    deadline = time.monotonic() + settings.blocking_task_timeout_seconds
    for candidate in candidates:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ServiceError(
                status_code=504,
                code="market_data_timeout",
                message="Market data lookup timed out.",
                retryable=True,
            )
        try:
            bars = fetch_daily_bars(
                candidate,
                start=start.date(),
                end=(end + timedelta(days=1)).date(),
                timeout=min(MAX_REQUEST_SECONDS, remaining),
            )
        except SymbolMismatchError as exc:
            logger.warning("Skipping %s: %s", candidate, exc)
            continue
        except Exception as exc:
            logger.warning("Yahoo history failed for candidate=%s: %s", candidate, exc)
            _raise_provider_unavailable(exc)
        if not bars.frame.empty and "Close" in bars.frame:
            return candidate, bars
    return None


def _require_recent_prices(series: MarketSeries) -> None:
    if days_since(series.close) <= MAX_DAYS_WITHOUT_PRICES:
        return
    raise ServiceError(
        status_code=400,
        code="no_recent_prices",
        message=(
            f"The last price for {series.resolved_symbol} is from {series.as_of.isoformat()}. "
            "It may have been delisted, so there is nothing to forecast from."
        ),
        provider=PROVIDER,
    )


def history_identity(symbol: str, asset_type: AssetType) -> str:
    """The same text for every spelling of one asset."""
    return f"{asset_type}:{candidate_symbols(symbol, asset_type)[0]}"


def read_cached_prices(
    symbol: str, asset_type: AssetType, cache_backend: CacheBackend
) -> MarketSeries | None:
    """The stored history, or None when it has to be downloaded.

    Raises when a recent lookup already showed that the symbol is unknown, of the other type, or no
    longer trades.
    """
    key = _history_key(candidate_symbols(symbol, asset_type), asset_type)
    cached = _read_cached_history(cache_backend, key, asset_type)
    if cached is not None:
        _require_recent_prices(cached)
        return cached
    _raise_remembered(cache_backend.get_json(f"refused:{key}"), asset_type)
    return None


def fetch_close_prices(
    symbol: str,
    asset_type: AssetType,
    cache_backend: CacheBackend,
    settings: Settings,
) -> MarketSeries:
    cached = read_cached_prices(symbol, asset_type, cache_backend)
    if cached is not None:
        return cached

    candidates = candidate_symbols(symbol, asset_type=asset_type)
    key = _history_key(candidates, asset_type)
    found = _download_bars(candidates, asset_type, settings)
    if found is None:
        cache_backend.set_json(f"refused:{key}", {}, REFUSAL_TTL_SECONDS)
        _raise_not_found(asset_type)

    resolved_symbol, bars = found
    found_type: AssetType = "crypto" if _is_coin(resolved_symbol, bars) else "stock"
    if found_type != asset_type:
        # Coins trade every day and shares do not, so the dates and the range would be wrong.
        cache_backend.set_json(
            f"refused:{key}", {"belongs_to_other_type": resolved_symbol}, REFUSAL_TTL_SECONDS
        )
        _raise_wrong_type(resolved_symbol, found_type)
    unit, unit_warning = _resolve_quote_unit(resolved_symbol, asset_type, bars.quote_currency)
    if unit is None:
        # Showing a price in a guessed currency is worse than showing none.
        logger.warning("Yahoo did not state a currency for %s", resolved_symbol)
        _raise_provider_unavailable()

    series = _clean_series(bars, resolved_symbol, asset_type, unit, unit_warning)
    if series is None:
        raise ServiceError(
            status_code=400,
            code="insufficient_history",
            message=(
                "Data found but insufficient history for a reliable forecast "
                f"(ticker: {resolved_symbol})."
            ),
            provider=PROVIDER,
        )
    if series.stale:
        logger.warning("Stale data for %s: last date %s", resolved_symbol, series.as_of)
    cache_backend.set_json(
        key, to_cache_payload(series, PROVIDER), settings.history_cache_ttl_seconds
    )
    _require_recent_prices(series)
    return series
