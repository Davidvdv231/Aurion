"""Currency conversion rates from Yahoo's forex symbols."""

from __future__ import annotations

import logging
import math
import time
from threading import Lock

import pandas as pd

from backend.services.yahoo import fetch_daily_bars

_logger = logging.getLogger("stock_predictor.exchange_rates")

CACHE_TTL_SECONDS = 3600
LOOKUP_TIMEOUT_SECONDS = 5
PIVOT_CURRENCY = "USD"

_rate_cache: dict[str, tuple[float, float]] = {}  # "GBP_USD" -> (rate, monotonic timestamp)
_rate_lock = Lock()


def _latest_rate(frame: pd.DataFrame) -> float | None:
    if frame.empty or "Close" not in frame:
        return None
    # Forex rows can end in a gap over a weekend; the last real quote is the rate.
    closes = frame["Close"].dropna()
    if closes.empty:
        return None
    value = float(closes.iloc[-1])
    return value if math.isfinite(value) and value > 0 else None


def _get_cached_rate(from_currency: str, to_currency: str) -> float | None:
    with _rate_lock:
        entry = _rate_cache.get(f"{from_currency}_{to_currency}")
    if entry is None:
        return None
    rate, stored_at = entry
    return rate if time.monotonic() - stored_at < CACHE_TTL_SECONDS else None


def _set_cached_rate(from_currency: str, to_currency: str, rate: float) -> None:
    with _rate_lock:
        _rate_cache[f"{from_currency}_{to_currency}"] = (rate, time.monotonic())


def _fetch_pair(from_currency: str, to_currency: str) -> float | None:
    symbol = f"{from_currency}{to_currency}=X"
    try:
        rate = _latest_rate(
            fetch_daily_bars(symbol, period="5d", timeout=LOOKUP_TIMEOUT_SECONDS).frame
        )
    except Exception as exc:
        _logger.warning(
            "exchange_rate.fetch_failed",
            extra={"source": symbol, "detail": str(exc)[:100]},
        )
        return None
    if rate is not None:
        _logger.info("exchange_rate.fetched", extra={"source": symbol, "rate": rate})
    return rate


def try_get_exchange_rate(from_currency: str, to_currency: str) -> float | None:
    """How many units of `to_currency` one unit of `from_currency` buys, or None when unknown.

    None forces callers to say that a conversion failed. A stand-in rate of 1.0 would show a
    price in the wrong currency.
    """
    source, target = from_currency.upper(), to_currency.upper()
    if source == target:
        return 1.0

    cached = _get_cached_rate(source, target)
    if cached is not None:
        return cached

    rate = _fetch_pair(source, target)
    if rate is None and PIVOT_CURRENCY not in (source, target):
        # Both legs must succeed: a missing leg would give a structurally wrong cross rate.
        to_pivot = try_get_exchange_rate(source, PIVOT_CURRENCY)
        from_pivot = try_get_exchange_rate(PIVOT_CURRENCY, target) if to_pivot else None
        rate = to_pivot * from_pivot if to_pivot and from_pivot else None
    if rate is None or not math.isfinite(rate) or rate <= 0:
        return None
    _set_cached_rate(source, target, rate)
    return rate


def convert_price(price: float | None, rate: float) -> float | None:
    return None if price is None else price * rate
