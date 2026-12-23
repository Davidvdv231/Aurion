"""The one place Aurion reads daily prices from Yahoo Finance.

It uses `yf.Ticker(...).history`, never `yf.download`: download keeps its results in a module-level
dictionary, so two requests running at the same time receive each other's prices.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from datetime import date

import pandas as pd
import yfinance as yf
from yfinance.exceptions import YFPricesMissingError

logger = logging.getLogger("stock_predictor.yahoo")


# How Yahoo words "this symbol does not exist". Any other complaint is Yahoo's own trouble.
UNKNOWN_SYMBOL_ANSWERS = ("No data found", "Data doesn't exist")
DOLLAR_PAIR = re.compile(r"USD([A-Z]{3}=X)")


class SymbolMismatchError(RuntimeError):
    """Yahoo answered for a different symbol than the one requested."""


class ProviderAnswerError(RuntimeError):
    """Yahoo answered with an error that says nothing about the symbol."""


@dataclass(frozen=True, slots=True)
class DailyBars:
    """Daily prices exactly as Yahoo quotes them, on a timezone-naive date index."""

    frame: pd.DataFrame = field(default_factory=pd.DataFrame)
    # Yahoo's own label, which can name a sub-unit: "GBp" is pence, not pounds.
    quote_currency: str | None = None
    name: str | None = None
    # What Yahoo says this is: "EQUITY", "ETF", "INDEX", "CRYPTOCURRENCY", ...
    instrument_type: str | None = None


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


def _one_name(symbol: str) -> str:
    """The same text for both names Yahoo uses for a dollar pair: "USDEUR=X" and "EUR=X"."""
    return DOLLAR_PAIR.sub(r"\1", symbol.upper())


def _is_unknown_symbol(error: YFPricesMissingError) -> bool:
    details = str(error.debug_info)
    if "Yahoo error" not in details and "Yahoo status_code" not in details:
        # A normal answer without any prices in it.
        return True
    return any(answer in details for answer in UNKNOWN_SYMBOL_ANSWERS)


def _ticker_without_timezone_lookup(symbol: str) -> yf.Ticker:
    """A ticker that skips yfinance's separate timezone request.

    That request reports a network failure as "possibly delisted", which would send Aurion looking
    for another company with the same code. The zone only shifts the requested date range by hours;
    the bars themselves are dated with the exchange timezone from Yahoo's answer.
    """
    ticker = yf.Ticker(symbol)
    ticker._tz = "UTC"
    return ticker


def fetch_daily_bars(
    symbol: str,
    *,
    start: date | None = None,
    end: date | None = None,
    period: str | None = None,
    timeout: float,
) -> DailyBars:
    """Daily bars for one symbol. Empty when Yahoo has none; raises when Yahoo cannot answer."""
    ticker = _ticker_without_timezone_lookup(symbol)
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
    except YFPricesMissingError as exc:
        if _is_unknown_symbol(exc):
            return DailyBars()
        raise ProviderAnswerError(str(exc)) from exc
    if not isinstance(frame, pd.DataFrame) or frame.empty:
        return DailyBars()

    metadata = _response_metadata(ticker)
    answered_symbol = metadata.get("symbol")
    if isinstance(answered_symbol, str) and _one_name(answered_symbol) != _one_name(symbol):
        raise SymbolMismatchError(f"Requested {symbol}, received {answered_symbol}")
    return DailyBars(
        frame=_naive_dates(frame),
        quote_currency=_text(metadata.get("currency")),
        name=_text(metadata.get("longName")) or _text(metadata.get("shortName")),
        instrument_type=_text(metadata.get("instrumentType")),
    )
