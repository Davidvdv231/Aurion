from __future__ import annotations

import time
from collections.abc import Callable

import pandas as pd
import pytest

from backend.services.exchange_rates import (
    RememberedRate,
    _rate_cache,
    _remember,
    try_get_exchange_rate,
)
from backend.services.yahoo import DailyBars

FakeForex = Callable[[dict[str, float | Exception]], list[str]]


@pytest.fixture
def forex(monkeypatch: pytest.MonkeyPatch) -> FakeForex:
    """Answer forex symbols from a dict and return the list of symbols that were requested."""

    def install(rates: dict[str, float | Exception]) -> list[str]:
        requested: list[str] = []

        def fetch(symbol: str, *, timeout: float, **_: object) -> DailyBars:
            assert 0 < timeout <= 5
            requested.append(symbol)
            answer = rates.get(symbol)
            if isinstance(answer, Exception):
                raise answer
            if answer is None:
                return DailyBars()
            return DailyBars(
                frame=pd.DataFrame({"Close": [answer]}, index=pd.to_datetime(["2026-04-07"]))
            )

        monkeypatch.setattr("backend.services.exchange_rates.fetch_daily_bars", fetch)
        return requested

    return install


@pytest.mark.parametrize("value", [float("inf"), float("-inf"), float("nan"), 0.0, -1.0])
def test_invalid_rates_are_never_used(forex: FakeForex, value: float) -> None:
    forex({"USDEUR=X": value})
    assert try_get_exchange_rate("USD", "EUR") is None
    assert _rate_cache["USD_EUR"].rate is None


def test_same_currency_needs_no_lookup(forex: FakeForex) -> None:
    requested = forex({})
    assert try_get_exchange_rate("usd", "USD") == 1.0
    assert requested == []


def test_direct_pair_is_fetched_once_and_cached(forex: FakeForex) -> None:
    requested = forex({"USDEUR=X": 0.92})
    assert try_get_exchange_rate("USD", "EUR") == pytest.approx(0.92)
    assert try_get_exchange_rate("USD", "EUR") == pytest.approx(0.92)
    assert requested == ["USDEUR=X"]


def test_currencies_outside_the_display_list_still_convert(forex: FakeForex) -> None:
    # Hong Kong and Swedish listings used to have no pair and stayed unconverted.
    forex({"HKDUSD=X": 0.128, "SEKEUR=X": 0.089})
    assert try_get_exchange_rate("HKD", "USD") == pytest.approx(0.128)
    assert try_get_exchange_rate("SEK", "EUR") == pytest.approx(0.089)


def test_expired_rate_is_fetched_again(forex: FakeForex) -> None:
    _rate_cache["USD_CHF"] = RememberedRate(0.88, time.monotonic() - 7200)
    forex({"USDCHF=X": 0.89})
    assert try_get_exchange_rate("USD", "CHF") == pytest.approx(0.89)


def test_cached_rate_is_used_while_fresh(forex: FakeForex) -> None:
    requested = forex({})
    _remember("USD", "JPY", 149.5)
    assert try_get_exchange_rate("USD", "JPY") == pytest.approx(149.5)
    assert requested == []


@pytest.mark.parametrize("answer", [None, ConnectionError("offline")])
def test_failed_lookup_is_none_and_not_one(
    forex: FakeForex, answer: float | Exception | None
) -> None:
    forex({} if answer is None else {"USDEUR=X": answer})
    assert try_get_exchange_rate("USD", "EUR") is None


def test_missing_cross_pair_goes_through_dollars(forex: FakeForex) -> None:
    forex({"EURUSD=X": 1.08, "USDJPY=X": 149.0})
    assert try_get_exchange_rate("EUR", "JPY") == pytest.approx(1.08 * 149.0)


@pytest.mark.parametrize("only_leg", [{"EURUSD=X": 1.08}, {"USDJPY=X": 149.0}])
def test_cross_rate_needs_both_legs(forex: FakeForex, only_leg: dict[str, float]) -> None:
    forex(dict(only_leg))
    assert try_get_exchange_rate("EUR", "JPY") is None


def test_weekend_gap_uses_the_last_real_quote(monkeypatch: pytest.MonkeyPatch) -> None:
    frame = pd.DataFrame(
        {"Close": [1.10, float("nan")]}, index=pd.to_datetime(["2026-04-03", "2026-04-06"])
    )
    monkeypatch.setattr(
        "backend.services.exchange_rates.fetch_daily_bars", lambda *_, **__: DailyBars(frame=frame)
    )
    assert try_get_exchange_rate("EUR", "USD") == pytest.approx(1.10)


@pytest.mark.parametrize("answer", [None, ConnectionError("offline")])
def test_failure_is_remembered_for_a_minute(
    forex: FakeForex, monkeypatch: pytest.MonkeyPatch, answer: float | Exception | None
) -> None:
    clock = [1000.0]
    monkeypatch.setattr("backend.services.exchange_rates.time.monotonic", lambda: clock[0])
    rates = {} if answer is None else {"USDEUR=X": answer}
    requested = forex(rates)
    for _ in range(5):
        assert try_get_exchange_rate("USD", "EUR") is None
    assert requested == ["USDEUR=X"]
    rates["USDEUR=X"] = 0.92
    clock[0] += 60
    assert try_get_exchange_rate("USD", "EUR") == pytest.approx(0.92)


def test_provider_that_is_down_is_asked_once(forex: FakeForex) -> None:
    # Regression: the two dollar pairs were tried as well, so one request waited three timeouts.
    requested = forex({"SEKPLN=X": ConnectionError("offline"), "SEKUSD=X": 0.1, "USDPLN=X": 4.0})
    assert try_get_exchange_rate("SEK", "PLN") is None
    assert requested == ["SEKPLN=X"]
