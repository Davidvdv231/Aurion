"""The daily price history Aurion works with, and how it is stored in the cache."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal, cast

import numpy as np
import pandas as pd

from backend.ticker_catalog import AssetType

DataQuality = Literal["clean", "patched", "degraded"]
OHLCV_COLUMNS = ("Open", "High", "Low", "Close", "Volume")
STALE_WARNING = "Data may be stale (last point >3 trading days old)."


@dataclass(slots=True)
class MarketSeries:
    close: pd.Series
    resolved_symbol: str
    # ISO 4217. Prices are in whole units of it, whatever unit the exchange quotes in.
    currency: str
    source: str
    ohlcv: pd.DataFrame | None = None
    data_quality: DataQuality = "clean"
    data_warnings: list[str] = field(default_factory=list)
    stale: bool = False
    # The exchange's own price label: "GBp" for a London share quoted in pence.
    quoted_as: str | None = None
    name: str | None = None

    @property
    def as_of(self) -> date:
        """The day of the last finished session in the series."""
        return pd.Timestamp(self.close.index[-1]).date()


def days_since(close: pd.Series) -> int:
    last_day = pd.Timestamp(close.index[-1])
    if last_day.tzinfo is None:
        last_day = last_day.tz_localize("UTC")
    return (pd.Timestamp.now(tz="UTC") - last_day).days


def is_stale(close: pd.Series, asset_type: AssetType) -> bool:
    """Whether the last price is more than three sessions old."""
    if close.empty:
        return True
    # Three sessions span five calendar days around a weekend; crypto trades every day.
    return days_since(close) > (3 if asset_type == "crypto" else 5)


def with_staleness(warnings: list[str], stale: bool) -> list[str]:
    others = [warning for warning in warnings if warning != STALE_WARNING]
    return [*others, STALE_WARNING] if stale else others


def to_cache_payload(series: MarketSeries, provider: str) -> dict[str, Any]:
    frame = series.ohlcv if series.ohlcv is not None else series.close.to_frame("Close")
    return {
        "provider": provider,
        "resolved_symbol": series.resolved_symbol,
        "currency": series.currency,
        "quoted_as": series.quoted_as,
        "name": series.name,
        "data_quality": series.data_quality,
        "data_warnings": series.data_warnings,
        "dates": [day.date().isoformat() for day in frame.index],
        "columns": {name: frame[name].astype(float).tolist() for name in frame.columns},
    }


def from_cache_payload(payload: dict[str, Any], asset_type: AssetType) -> MarketSeries:
    """Rebuild a series, or raise ValueError when the stored copy cannot be trusted."""
    try:
        frame = pd.DataFrame(
            payload["columns"], index=pd.DatetimeIndex(payload["dates"]), dtype=float
        )
        close = frame["Close"]
        resolved_symbol, currency = payload["resolved_symbol"], payload["currency"]
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise ValueError("Malformed history cache entry") from exc
    if not isinstance(resolved_symbol, str) or not isinstance(currency, str):
        raise ValueError("History cache entry without a symbol or currency")
    if frame.empty or not np.isfinite(frame.to_numpy()).all() or (close <= 0).any():
        raise ValueError("History cache entry with unusable prices")
    if not frame.index.is_monotonic_increasing or frame.index.has_duplicates:
        raise ValueError("History cache entry with unordered days")

    quality = payload.get("data_quality")
    warnings = payload.get("data_warnings")
    labels = (payload.get("quoted_as"), payload.get("name"))
    if any(label is not None and not isinstance(label, str) for label in labels):
        raise ValueError("History cache entry with an unreadable label")
    stale = is_stale(close, asset_type)
    return MarketSeries(
        close=close.rename(None),
        ohlcv=frame,
        resolved_symbol=resolved_symbol,
        currency=currency,
        source=f"cache:{payload.get('provider', 'unknown')}",
        data_quality=cast(DataQuality, quality)
        if quality in ("clean", "patched", "degraded")
        else "clean",
        data_warnings=with_staleness(
            [text for text in warnings if isinstance(text, str)]
            if isinstance(warnings, list)
            else [],
            stale,
        ),
        stale=stale,
        quoted_as=labels[0],
        name=labels[1],
    )
