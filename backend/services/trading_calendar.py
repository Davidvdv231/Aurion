"""Trading sessions for the exchanges Aurion resolves tickers on.

Forecast dates have to fall on days the market is open, and today's bar only counts as a close once
the session has ended. Rules cover full-day closures from 2023 on; half days still trade, so they do
not change a daily calendar. One-off closures (a state funeral, for example) cannot be predicted.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from functools import lru_cache
from zoneinfo import ZoneInfo

import pandas as pd

from backend.ticker_catalog import AssetType

MONDAY, THURSDAY, SATURDAY, SUNDAY = 0, 3, 5, 6
# Providers publish the closing print a little after the bell.
CLOSE_SETTLEMENT_DELAY = timedelta(minutes=20)


def easter_sunday(year: int) -> date:
    """Gregorian Easter (anonymous algorithm)."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    g = (8 * b + 13) // 25
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    offset = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * offset) // 451
    month, day = divmod(h + offset - 7 * m + 114, 31)
    return date(year, month, day + 1)


def _nth_weekday(year: int, month: int, weekday: int, nth: int) -> date:
    first = date(year, month, 1)
    return first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (nth - 1))


def _last_weekday(year: int, month: int, weekday: int) -> date:
    following_month = date(year + month // 12, month % 12 + 1, 1)
    last = following_month - timedelta(days=1)
    return last - timedelta(days=(last.weekday() - weekday) % 7)


def _nearest_weekday(day: date) -> date:
    """US rule: Saturday holidays close Friday, Sunday holidays close Monday."""
    if day.weekday() == SATURDAY:
        return day - timedelta(days=1)
    if day.weekday() == SUNDAY:
        return day + timedelta(days=1)
    return day


def _next_weekday(day: date) -> date:
    """UK and Canadian rule: weekend holidays move to the following Monday."""
    return day + timedelta(days=7 - day.weekday()) if day.weekday() >= SATURDAY else day


def _christmas_and_boxing_day(year: int) -> set[date]:
    christmas = _next_weekday(date(year, 12, 25))
    boxing = _next_weekday(date(year, 12, 26))
    return {christmas, boxing + timedelta(days=1) if boxing == christmas else boxing}


def _easter_break(year: int) -> set[date]:
    easter = easter_sunday(year)
    return {easter - timedelta(days=2), easter + timedelta(days=1)}


def _us_holidays(year: int) -> set[date]:
    new_year = date(year, 1, 1)
    return {
        # NYSE does not close on the Friday when New Year's Day falls on a Saturday.
        new_year + timedelta(days=1) if new_year.weekday() == SUNDAY else new_year,
        _nth_weekday(year, 1, MONDAY, 3),
        _nth_weekday(year, 2, MONDAY, 3),
        easter_sunday(year) - timedelta(days=2),
        _last_weekday(year, 5, MONDAY),
        _nearest_weekday(date(year, 6, 19)),
        _nearest_weekday(date(year, 7, 4)),
        _nth_weekday(year, 9, MONDAY, 1),
        _nth_weekday(year, 11, THURSDAY, 4),
        _nearest_weekday(date(year, 12, 25)),
    }


def _euronext_holidays(year: int) -> set[date]:
    return _easter_break(year) | {
        date(year, 1, 1),
        date(year, 5, 1),
        date(year, 12, 25),
        date(year, 12, 26),
    }


def _year_end_holidays(year: int) -> set[date]:
    return {date(year, 12, 24), date(year, 12, 31)}


def _xetra_holidays(year: int) -> set[date]:
    return _euronext_holidays(year) | _year_end_holidays(year)


def _milan_holidays(year: int) -> set[date]:
    return _xetra_holidays(year) | {date(year, 8, 15)}


def _swiss_holidays(year: int) -> set[date]:
    easter = easter_sunday(year)
    return _xetra_holidays(year) | {
        date(year, 1, 2),
        easter + timedelta(days=39),
        easter + timedelta(days=50),
        date(year, 8, 1),
    }


def _london_holidays(year: int) -> set[date]:
    one_off = {date(2023, 5, 8)} if year == 2023 else set()
    return (
        _easter_break(year)
        | _christmas_and_boxing_day(year)
        | one_off
        | {
            _next_weekday(date(year, 1, 1)),
            _nth_weekday(year, 5, MONDAY, 1),
            _last_weekday(year, 5, MONDAY),
            _last_weekday(year, 8, MONDAY),
        }
    )


def _toronto_holidays(year: int) -> set[date]:
    victoria_day = date(year, 5, 24)
    return _christmas_and_boxing_day(year) | {
        _next_weekday(date(year, 1, 1)),
        _nth_weekday(year, 2, MONDAY, 3),
        easter_sunday(year) - timedelta(days=2),
        victoria_day - timedelta(days=victoria_day.weekday()),
        _next_weekday(date(year, 7, 1)),
        _nth_weekday(year, 8, MONDAY, 1),
        _nth_weekday(year, 9, MONDAY, 1),
        _nth_weekday(year, 10, MONDAY, 2),
    }


@dataclass(frozen=True, slots=True)
class Exchange:
    name: str
    timezone: str
    close: time
    holidays: Callable[[int], set[date]]


NEW_YORK = Exchange("New York", "America/New_York", time(16, 0), _us_holidays)
AMSTERDAM = Exchange("Amsterdam", "Europe/Amsterdam", time(17, 40), _euronext_holidays)
BRUSSELS = Exchange("Brussels", "Europe/Brussels", time(17, 40), _euronext_holidays)
PARIS = Exchange("Paris", "Europe/Paris", time(17, 40), _euronext_holidays)
MADRID = Exchange("Madrid", "Europe/Madrid", time(17, 40), _euronext_holidays)
XETRA = Exchange("Xetra", "Europe/Berlin", time(17, 40), _xetra_holidays)
MILAN = Exchange("Milan", "Europe/Rome", time(17, 40), _milan_holidays)
LONDON = Exchange("London", "Europe/London", time(16, 40), _london_holidays)
ZURICH = Exchange("Zurich", "Europe/Zurich", time(17, 40), _swiss_holidays)
TORONTO = Exchange("Toronto", "America/Toronto", time(16, 0), _toronto_holidays)

EXCHANGE_BY_SUFFIX = {
    ".AS": AMSTERDAM,
    ".BR": BRUSSELS,
    ".PA": PARIS,
    ".MC": MADRID,
    ".DE": XETRA,
    ".MI": MILAN,
    ".L": LONDON,
    ".SW": ZURICH,
    ".TO": TORONTO,
    ".V": TORONTO,
}

# An index has a value on the days its shares trade.
EXCHANGE_BY_INDEX = {
    "^GSPC": NEW_YORK,
    "^DJI": NEW_YORK,
    "^IXIC": NEW_YORK,
    "^AEX": AMSTERDAM,
    "^FCHI": PARIS,
    "^GDAXI": XETRA,
    "^FTSE": LONDON,
}


def exchange_for(symbol: str, asset_type: AssetType) -> Exchange | None:
    """The exchange behind a Yahoo symbol, or None when Aurion has no calendar for it."""
    if asset_type == "crypto" or "=" in symbol:
        return None
    if symbol.startswith("^"):
        return EXCHANGE_BY_INDEX.get(symbol.upper())
    _, dot, suffix = symbol.upper().rpartition(".")
    return EXCHANGE_BY_SUFFIX.get(f".{suffix}") if dot else NEW_YORK


@lru_cache(maxsize=256)
def _closed_days(exchange: Exchange, year: int) -> frozenset[date]:
    return frozenset(exchange.holidays(year))


def is_session(day: date, exchange: Exchange | None) -> bool:
    if day.weekday() >= SATURDAY:
        return False
    return exchange is None or day not in _closed_days(exchange, day.year)


def next_sessions(
    last_day: date, count: int, asset_type: AssetType, exchange: Exchange | None = None
) -> pd.DatetimeIndex:
    """The `count` trading days after `last_day`: every day for crypto, open sessions for stocks."""
    if asset_type == "crypto":
        return pd.date_range(pd.Timestamp(last_day) + pd.Timedelta(days=1), periods=count, freq="D")
    sessions: list[date] = []
    day = last_day
    while len(sessions) < count:
        day += timedelta(days=1)
        if is_session(day, exchange):
            sessions.append(day)
    return pd.DatetimeIndex(sessions)


def finished_sessions_after(
    last_day: date,
    asset_type: AssetType,
    exchange: Exchange | None = None,
    now: datetime | None = None,
) -> pd.DatetimeIndex:
    """Trading days after `last_day` that are over. Empty when Aurion has no calendar for them."""
    if asset_type == "stock" and exchange is None:
        return pd.DatetimeIndex([])
    today = (now or datetime.now(timezone.utc)).date()
    sessions = next_sessions(last_day, max((today - last_day).days, 0), asset_type, exchange)
    return pd.DatetimeIndex(
        [day for day in sessions if is_bar_complete(day.date(), asset_type, exchange, now)]
    )


def is_bar_complete(
    bar_day: date,
    asset_type: AssetType,
    exchange: Exchange | None = None,
    now: datetime | None = None,
) -> bool:
    """Whether a daily bar holds a final close instead of the latest price of a running session."""
    current = now or datetime.now(timezone.utc)
    if asset_type == "crypto":
        return bar_day < current.astimezone(timezone.utc).date()
    if exchange is None:
        # Unknown session times: the bar is certainly final once the day is over everywhere.
        return bar_day < (current.astimezone(timezone.utc) - timedelta(hours=12)).date()
    local = current.astimezone(ZoneInfo(exchange.timezone))
    if bar_day != local.date():
        return bar_day < local.date()
    closes_at = datetime.combine(bar_day, exchange.close, tzinfo=local.tzinfo)
    return local >= closes_at + CLOSE_SETTLEMENT_DELAY
