"""Currency conversion rates from Yahoo's forex symbols."""

from __future__ import annotations

import logging
import math
import time
from threading import Lock
from typing import NamedTuple

import pandas as pd

from backend.services.yahoo import fetch_daily_bars

_logger = logging.getLogger("stock_predictor.exchange_rates")

CACHE_TTL_SECONDS = 3600
# Long enough that a provider in trouble is not asked by every request, short enough that
# conversion returns soon after it recovers.
FAILURE_TTL_SECONDS = 60
LOOKUP_TIMEOUT_SECONDS = 5
PIVOT_CURRENCY = "USD"


class RememberedRate(NamedTuple):
    # None: the lookup failed a moment ago.
    rate: float | None
    stored_at: float

    @property
    def is_current(self) -> bool:
        lifetime = FAILURE_TTL_SECONDS if self.rate is None else CACHE_TTL_SECONDS
        return time.monotonic() - self.stored_at < lifetime


class _ProviderFailed(Exception):
    """The provider did not answer, which says nothing about the currencies."""


_rate_cache: dict[str, RememberedRate] = {}  # "GBP_USD" -> what the last lookup gave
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


def remembered_rate(from_currency: str, to_currency: str) -> RememberedRate | None:
    """What a recent lookup gave, or None when it is time to ask again. Never waits."""
    with _rate_lock:
        entry = _rate_cache.get(f"{from_currency.upper()}_{to_currency.upper()}")
    return entry if entry is not None and entry.is_current else None


def _remember(from_currency: str, to_currency: str, rate: float | None) -> None:
    with _rate_lock:
        _rate_cache[f"{from_currency}_{to_currency}"] = RememberedRate(rate, time.monotonic())


def _fetch_pair(from_currency: str, to_currency: str) -> float | None:
    symbol = f"{from_currency}{to_currency}=X"
    try:
        bars = fetch_daily_bars(symbol, period="5d", timeout=LOOKUP_TIMEOUT_SECONDS)
    except Exception as exc:
        _logger.warning(
            "exchange_rate.fetch_failed",
            extra={"source": symbol, "detail": str(exc)[:100]},
        )
        raise _ProviderFailed(symbol) from exc
    rate = _latest_rate(bars.frame)
    if rate is not None:
        _logger.info("exchange_rate.fetched", extra={"source": symbol, "rate": rate})
    return rate


def _look_up(source: str, target: str) -> float | None:
    direct = _fetch_pair(source, target)
    if direct is not None or PIVOT_CURRENCY in (source, target):
        return direct
    # Yahoo has no such pair. Both legs must succeed: a missing leg would give a structurally
    # wrong cross rate.
    to_pivot = try_get_exchange_rate(source, PIVOT_CURRENCY)
    from_pivot = try_get_exchange_rate(PIVOT_CURRENCY, target) if to_pivot else None
    if not to_pivot or not from_pivot:
        return None
    rate = to_pivot * from_pivot
    return rate if math.isfinite(rate) and rate > 0 else None


def try_get_exchange_rate(from_currency: str, to_currency: str) -> float | None:
    """How many units of `to_currency` one unit of `from_currency` buys, or None when unknown.

    None forces callers to say that a conversion failed. A stand-in rate of 1.0 would show a
    price in the wrong currency.
    """
    source, target = from_currency.upper(), to_currency.upper()
    if source == target:
        return 1.0
    known = remembered_rate(source, target)
    if known is not None:
        return known.rate
    try:
        rate = _look_up(source, target)
    except _ProviderFailed:
        # A provider that is down fails for the two dollar pairs as well, after two more timeouts.
        rate = None
    _remember(source, target, rate)
    return rate
