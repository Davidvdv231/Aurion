from __future__ import annotations

import json
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from unittest.mock import patch

import pandas as pd
import pytest
from yfinance.exceptions import YFRateLimitError

from backend.services.yahoo import ProviderAnswerError, SymbolMismatchError, fetch_daily_bars

PRICES = {"USDEUR=X": 0.9, "EUR=X": 0.9, "AAPL": 340.0, "KO": 92.0, "XOM": 155.0, "SHEL.L": 3620.0}


class FakeResponse:
    status_code = 200

    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload
        self.text = json.dumps(payload)

    def json(self) -> dict[str, Any]:
        return self._payload


def _chart_payload(symbol: str, price: float | None) -> dict[str, Any]:
    if price is None:
        error = {"code": "Not Found", "description": "No data found, symbol may be delisted"}
        return {"chart": {"result": None, "error": error}}
    london = symbol.endswith(".L")
    days = pd.date_range("2026-12-14 14:30", periods=5, freq="D", tz="UTC")
    values = [price + offset for offset in range(5)]
    quote = {name: values for name in ("open", "high", "low", "close")}
    meta = {
        "symbol": symbol,
        "currency": "GBp" if london else "USD",
        "instrumentType": "EQUITY",
        "exchangeTimezoneName": "Europe/London" if london else "America/New_York",
        "priceHint": 2,
        "validRanges": ["5d", "max"],
        "dataGranularity": "1d",
        "regularMarketTime": int(days[-1].timestamp()),
    }
    result = {
        "meta": meta,
        "timestamp": [int(day.timestamp()) for day in days],
        "indicators": {
            "quote": [{**quote, "volume": [1000] * 5}],
            "adjclose": [{"adjclose": values}],
        },
    }
    return {"chart": {"result": [result], "error": None}}


@pytest.fixture
def yahoo_http() -> Iterator[None]:
    """Yahoo's HTTP answers, faked below yfinance so its real parsing runs without a network."""

    def respond(_client: object, url: str, *_args: object, **_kwargs: object) -> FakeResponse:
        symbol = url.rstrip("/").rpartition("/")[2]
        return FakeResponse(_chart_payload(symbol, PRICES.get(symbol)))

    with (
        patch("yfinance.data.YfData.get", respond),
        patch("yfinance.data.YfData.cache_get", respond),
    ):
        yield


def test_reads_prices_and_the_quote_label_from_one_response(yahoo_http: None) -> None:
    bars = fetch_daily_bars("SHEL.L", period="5d", timeout=5)
    assert bars.quote_currency == "GBp"
    assert bars.frame["Close"].iloc[-1] == pytest.approx(3624.0)
    assert bars.frame.index.tz is None
    assert (bars.frame.index == bars.frame.index.normalize()).all()


def test_simultaneous_requests_never_receive_each_others_prices(yahoo_http: None) -> None:
    # Regression: yf.download shares a module-level dictionary, so Coca-Cola got Apple's prices.
    symbols = ["AAPL", "KO", "XOM"] * 8

    def last_close(symbol: str) -> float:
        return float(fetch_daily_bars(symbol, period="5d", timeout=5).frame["Close"].iloc[-1])

    with ThreadPoolExecutor(max_workers=8) as executor:
        closes = list(executor.map(last_close, symbols))
    assert closes == pytest.approx([PRICES[symbol] + 4 for symbol in symbols])


def test_unknown_symbol_is_empty(yahoo_http: None) -> None:
    bars = fetch_daily_bars("NOPE", period="5d", timeout=5)
    assert bars.frame.empty
    assert bars.quote_currency is None


def test_answer_for_another_symbol_is_refused(yahoo_http: None) -> None:
    with patch("backend.services.yahoo._response_metadata", return_value={"symbol": "AAPL"}):
        with pytest.raises(SymbolMismatchError):
            fetch_daily_bars("KO", period="5d", timeout=5)


@pytest.mark.parametrize(("requested", "answered"), [("USDEUR=X", "EUR=X"), ("EUR=X", "USDEUR=X")])
def test_short_name_of_a_dollar_pair_is_the_same_pair(yahoo_http, requested, answered) -> None:
    # Yahoo uses either name for the same rate, and changes its mind between two requests.
    with patch("backend.services.yahoo._response_metadata", return_value={"symbol": answered}):
        assert not fetch_daily_bars(requested, period="5d", timeout=5).frame.empty


@pytest.mark.parametrize("answered", ["JPY=X", "EURUSD=X", "EUR"])
def test_another_currency_pair_is_still_refused(yahoo_http, answered) -> None:
    with patch("backend.services.yahoo._response_metadata", return_value={"symbol": answered}):
        with pytest.raises(SymbolMismatchError):
            fetch_daily_bars("USDEUR=X", period="5d", timeout=5)


def test_provider_failure_is_not_mistaken_for_an_unknown_symbol() -> None:
    with patch("yfinance.Ticker.history", side_effect=YFRateLimitError()):
        with pytest.raises(YFRateLimitError):
            fetch_daily_bars("AAPL", period="5d", timeout=5)


def test_network_failure_is_not_reported_as_an_unknown_symbol() -> None:
    # Regression: yfinance hid this behind "possibly delisted" in a separate timezone request.
    failure = patch("yfinance.data.YfData.get", side_effect=ConnectionError("reset"))
    with failure as get, patch("yfinance.data.YfData.cache_get") as timezone_lookup:
        with pytest.raises(ConnectionError):
            fetch_daily_bars("T", period="5d", timeout=5)
    assert get.call_count == 1
    timezone_lookup.assert_not_called()


def test_yahoo_error_that_is_not_about_the_symbol_is_raised() -> None:
    error = {"code": "Internal Server Error", "description": "Something went wrong"}
    answer = FakeResponse({"chart": {"result": None, "error": error}})
    with patch("yfinance.data.YfData.get", return_value=answer):
        with pytest.raises(ProviderAnswerError):
            fetch_daily_bars("AAPL", period="5d", timeout=5)
