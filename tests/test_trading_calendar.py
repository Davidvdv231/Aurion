from __future__ import annotations

from datetime import date, datetime, timezone

import pandas as pd
import pytest

from backend.services.trading_calendar import (
    AMSTERDAM,
    LONDON,
    MILAN,
    NEW_YORK,
    TORONTO,
    XETRA,
    ZURICH,
    Exchange,
    easter_sunday,
    exchange_for,
    finished_sessions_after,
    is_bar_complete,
    is_session,
    next_sessions,
)

# Weekdays without a single trade, read from daily prices of two listings per exchange.
OBSERVED_CLOSURES: list[tuple[Exchange, int, str]] = [
    (NEW_YORK, 2023, "01-02 01-16 02-20 04-07 05-29 06-19 07-04 09-04 11-23 12-25"),
    (NEW_YORK, 2024, "01-01 01-15 02-19 03-29 05-27 06-19 07-04 09-02 11-28 12-25"),
    (AMSTERDAM, 2024, "01-01 03-29 04-01 05-01 12-25 12-26"),
    (AMSTERDAM, 2025, "01-01 04-18 04-21 05-01 12-25 12-26"),
    (XETRA, 2024, "01-01 03-29 04-01 05-01 12-24 12-25 12-26 12-31"),
    (MILAN, 2025, "01-01 04-18 04-21 05-01 08-15 12-24 12-25 12-26 12-31"),
    (LONDON, 2023, "01-02 04-07 04-10 05-01 05-08 05-29 08-28 12-25 12-26"),
    (LONDON, 2025, "01-01 04-18 04-21 05-05 05-26 08-25 12-25 12-26"),
    (
        ZURICH,
        2025,
        "01-01 01-02 04-18 04-21 05-01 05-29 06-09 08-01 12-24 12-25 12-26 12-31",
    ),
    (TORONTO, 2023, "01-02 02-20 04-07 05-22 07-03 08-07 09-04 10-09 12-25 12-26"),
    (TORONTO, 2025, "01-01 02-17 04-18 05-19 07-01 08-04 09-01 10-13 12-25 12-26"),
]


@pytest.mark.parametrize(("exchange", "year", "closures"), OBSERVED_CLOSURES)
def test_calendar_matches_observed_closures(exchange: Exchange, year: int, closures: str) -> None:
    weekdays = pd.bdate_range(f"{year}-01-01", f"{year}-12-31")
    closed = [day.strftime("%m-%d") for day in weekdays if not is_session(day.date(), exchange)]
    assert closed == closures.split()


def test_weekend_christmas_moves_to_the_next_free_weekdays_in_london() -> None:
    # 25 December 2027 is a Saturday: both holidays move, to Monday and Tuesday.
    assert not is_session(date(2027, 12, 27), LONDON)
    assert not is_session(date(2027, 12, 28), LONDON)
    assert is_session(date(2027, 12, 29), LONDON)


def test_saturday_new_year_does_not_close_new_york_on_friday() -> None:
    assert is_session(date(2027, 12, 31), NEW_YORK)


@pytest.mark.parametrize(
    ("year", "expected"),
    [(2024, date(2024, 3, 31)), (2026, date(2026, 4, 5)), (2038, date(2038, 4, 25))],
)
def test_easter(year: int, expected: date) -> None:
    assert easter_sunday(year) == expected


def test_forecast_dates_skip_christmas_and_new_year() -> None:
    sessions = next_sessions(date(2026, 12, 23), 5, "stock", NEW_YORK)
    assert [day.date().isoformat() for day in sessions] == [
        "2026-12-24",
        "2026-12-28",
        "2026-12-29",
        "2026-12-30",
        "2026-12-31",
    ]


def test_an_index_rests_when_its_exchange_does() -> None:
    # Regression: the S&P 500 got a forecast for Christmas Day.
    sessions = next_sessions(date(2026, 12, 23), 2, "stock", exchange_for("^GSPC", "stock"))
    assert [day.date().isoformat() for day in sessions] == ["2026-12-24", "2026-12-28"]


def test_crypto_trades_every_day() -> None:
    sessions = next_sessions(date(2026, 12, 24), 3, "crypto")
    assert [day.date().isoformat() for day in sessions] == [
        "2026-12-25",
        "2026-12-26",
        "2026-12-27",
    ]


def test_unknown_exchange_falls_back_to_weekdays() -> None:
    sessions = next_sessions(date(2026, 12, 24), 2, "stock", None)
    assert [day.date().isoformat() for day in sessions] == ["2026-12-25", "2026-12-28"]


@pytest.mark.parametrize(
    ("symbol", "asset_type", "expected"),
    [
        ("AAPL", "stock", NEW_YORK),
        ("BRK-B", "stock", NEW_YORK),
        ("SHEL.L", "stock", LONDON),
        ("shel.l", "stock", LONDON),
        ("7203.T", "stock", None),
        ("^FTSE", "stock", LONDON),
        ("^GSPC", "stock", NEW_YORK),
        ("^AEX", "stock", AMSTERDAM),
        ("^N225", "stock", None),
        ("BTC-USD", "crypto", None),
    ],
)
def test_exchange_for(symbol: str, asset_type: str, expected: Exchange | None) -> None:
    assert exchange_for(symbol, asset_type) is expected


@pytest.mark.parametrize(
    ("now", "complete"),
    [
        ("2026-12-22T15:00:00+00:00", False),  # 10:00 in New York
        ("2026-12-22T21:05:00+00:00", False),  # 16:05, closing print not settled yet
        ("2026-12-22T21:30:00+00:00", True),  # 16:30
        ("2026-12-23T02:00:00+00:00", True),  # still 22 December in New York
    ],
)
def test_us_bar_is_final_only_after_the_close(now: str, complete: bool) -> None:
    current = datetime.fromisoformat(now)
    assert is_bar_complete(date(2026, 12, 22), "stock", NEW_YORK, current) is complete


def test_crypto_bar_is_final_after_the_utc_day() -> None:
    now = datetime(2026, 12, 22, 23, 59, tzinfo=timezone.utc)
    assert not is_bar_complete(date(2026, 12, 22), "crypto", None, now)
    assert is_bar_complete(date(2026, 12, 21), "crypto", None, now)


def test_unknown_exchange_waits_until_the_day_is_over_everywhere() -> None:
    assert not is_bar_complete(
        date(2026, 12, 22), "stock", None, datetime(2026, 12, 23, 1, tzinfo=timezone.utc)
    )
    assert is_bar_complete(
        date(2026, 12, 22), "stock", None, datetime(2026, 12, 23, 13, tzinfo=timezone.utc)
    )


@pytest.mark.parametrize(
    ("last_day", "symbol", "now", "expected"),
    [
        ("2026-12-21", "^GSPC", "2026-12-23T04:00:00+00:00", ["2026-12-22"]),
        ("2026-12-21", "AAPL", "2026-12-22T21:05:00+00:00", []),
        # Christmas and a weekend: nothing is missing on Monday morning.
        ("2026-12-24", "AAPL", "2026-12-28T12:00:00+00:00", []),
        ("2026-12-18", "ASML.AS", "2026-12-23T04:00:00+00:00", ["2026-12-21", "2026-12-22"]),
        # Aurion does not know when Tokyo rests, so it cannot say that a day is missing.
        ("2026-12-18", "7203.T", "2026-12-23T04:00:00+00:00", []),
        ("2026-12-24", "AAPL", "2026-12-24T12:00:00+00:00", []),
    ],
)
def test_finished_sessions_after_the_last_close(last_day, symbol, now, expected) -> None:
    sessions = finished_sessions_after(
        date.fromisoformat(last_day),
        "stock",
        exchange_for(symbol, "stock"),
        datetime.fromisoformat(now),
    )
    assert [day.date().isoformat() for day in sessions] == expected
