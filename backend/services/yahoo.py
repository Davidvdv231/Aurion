"""The one place Aurion reads daily prices from Yahoo Finance.

It uses `yf.Ticker(...).history`, never `yf.download`: download keeps its results in a module-level
dictionary, so two requests running at the same time receive each other's prices.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import date

import pandas as pd
import yfinance as yf
from yfinance.exceptions import YFTickerMissingError

logger = logging.getLogger("stock_predictor.yahoo")


class SymbolMismatchError(RuntimeError):
    """Yahoo answered for a different symbol than the one requested."""


@dataclass(frozen=True, slots=True)
class DailyBars:
    """Daily prices exactly as Yahoo quotes them, on a timezone-naive date index."""

    frame: pd.DataFrame = field(default_factory=pd.DataFrame)
    # Yahoo's own label, which can name a sub-unit: "GBp" is pence, not pounds.
    quote_currency: str | None = None
    name: str | None = None


def _naive_dates(frame: pd.DataFrame) -> pd.DataFrame:
    index = pd.DatetimeIndex(frame.index)
    if index.tz is not None:
        index = index.tz_localize(None)
    return frame.set_axis(index.normalize(), axis=0)


def _response_metadata(ticker: yf.Ticker) -> dict[str, object]:
    """Metadata Yahoo sent along with the prices.

    The public `history_metadata` property discards it and makes a second, hourly request, so this
    reads the stored response. If a yfinance release moves it, the caller falls back to inference.
    """
    metadata = getattr(getattr(ticker, "_price_history", None), "_history_metadata", None)
    return metadata if isinstance(metadata, dict) else {}


def _text(value: object) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


def fetch_daily_bars(
    symbol: str,
    *,
    start: date | None = None,
    end: date | None = None,
    period: str | None = None,
    timeout: float,
) -> DailyBars:
    """Daily bars for one symbol. Empty when Yahoo has none; raises when Yahoo cannot answer."""
    ticker = yf.Ticker(symbol)
    try:
        frame = ticker.history(
            start=start,
            end=end,
            period=period,
            interval="1d",
            auto_adjust=True,
            actions=False,
            timeout=timeout,
            raise_errors=True,
        )
    except YFTickerMissingError:
        return DailyBars()
    if not isinstance(frame, pd.DataFrame) or frame.empty:
        return DailyBars()

    metadata = _response_metadata(ticker)
    answered_symbol = metadata.get("symbol")
    if isinstance(answered_symbol, str) and answered_symbol.upper() != symbol.upper():
        raise SymbolMismatchError(f"Requested {symbol}, received {answered_symbol}")
    return DailyBars(
        frame=_naive_dates(frame),
        quote_currency=_text(metadata.get("currency")),
        name=_text(metadata.get("longName")) or _text(metadata.get("shortName")),
    )
