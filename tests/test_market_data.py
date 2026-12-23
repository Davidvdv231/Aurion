from __future__ import annotations

import io
import json
import re
from urllib.error import URLError

import pandas as pd
import pytest

from backend.coin_symbols import YAHOO_SYMBOL_BY_COIN
from backend.config import Settings
from backend.errors import ServiceError
from backend.services.cache import CacheBackend, InMemoryTTLCache
from backend.services.discovery import (
    _fetch_coingecko_top,
    _fetch_yahoo_trending,
    resolve_top_assets,
)
from backend.services.market_data import (
    HISTORY_CACHE_VERSION,
    candidate_symbols,
    fetch_close_prices,
    infer_currency,
)
from backend.services.market_series import from_cache_payload, is_stale
from backend.services.price_checks import describe_missing_days
from backend.services.trading_calendar import exchange_for, is_bar_complete, is_session
from backend.services.yahoo import DailyBars
from backend.ticker_catalog import search_tickers, top_catalog_tickers


def _settings() -> Settings:
    return Settings(
        app_env="development",
        app_title="Aurion test",
        version="test",
        cors_allow_origins=(),
        top_cache_ttl_seconds=300,
        history_cache_ttl_seconds=300,
        blocking_task_timeout_seconds=15.0,
        top_assets_timeout_seconds=8.0,
        executor_max_workers=4,
        memory_cache_max_items=2,
        memory_cache_sweep_batch_size=1,
        rate_limit_window_seconds=60,
        rate_limit_max_requests_stat=30,
        rate_limit_max_requests_predict=30,
        rate_limit_max_requests_search=60,
        rate_limit_max_assets_quotes=240,
        rate_limit_fail_open=True,
        redis_url="",
        redis_prefix="test",
        redis_socket_timeout_seconds=1.0,
        trusted_proxy_ips=(),
        ml_min_validation_windows=3,
        ml_min_directional_accuracy=0.45,
        ml_max_mape_vs_baseline=1.0,
        metrics_token="",
    )


def test_candidate_symbols_prioritizes_stock_aliases() -> None:
    candidates = candidate_symbols("KBC", "stock")

    assert candidates[0] == "KBC.BR"
    assert "KBC" in candidates


def test_candidate_symbols_expands_crypto_inputs() -> None:
    candidates = candidate_symbols("BTC", "crypto")

    assert candidates[0] == "BTC-USD"
    assert "BTC-USD" in candidates


def test_infer_currency_uses_market_suffix() -> None:
    assert infer_currency("KBC.BR", "stock") == "EUR"
    assert infer_currency("AAPL", "stock") == "USD"
    assert infer_currency("BTC-USD", "crypto") == "USD"


def test_fetch_close_prices_preserves_cached_quality_metadata() -> None:
    settings = _settings()
    cache = CacheBackend(settings)
    values = [100.0, 101.0, 102.0]
    cache.set_json(
        f"history:v{HISTORY_CACHE_VERSION}:stock:AAPL",
        {
            "provider": "yfinance",
            "resolved_symbol": "AAPL",
            "currency": "USD",
            "data_quality": "degraded",
            "data_warnings": ["Gap detected in source data."],
            "dates": [
                day.date().isoformat()
                for day in pd.bdate_range(end=_last_finished_day(), periods=3)
            ],
            "columns": {name: values for name in ("Open", "High", "Low", "Close", "Volume")},
        },
        settings.history_cache_ttl_seconds,
    )

    result = fetch_close_prices(
        symbol="AAPL",
        asset_type="stock",
        cache_backend=cache,
        settings=settings,
    )

    assert result.source == "cache:yfinance"
    assert result.data_quality == "degraded"
    assert "Gap detected in source data." in result.data_warnings
    assert result.ohlcv is not None
    assert list(result.ohlcv.columns) == ["Open", "High", "Low", "Close", "Volume"]


def test_unknown_symbol_is_not_found_and_remembered(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr("backend.services.market_data.fetch_daily_bars", _fake_download({}, calls))
    cache = CacheBackend(_settings())
    for _ in range(2):
        with pytest.raises(ServiceError) as exc_info:
            _fetch("ZZZZQ", cache=cache)
        assert (exc_info.value.status_code, exc_info.value.code) == (404, "not_found")
    assert len(calls) == len(candidate_symbols("ZZZZQ", "stock"))


def test_in_memory_ttl_cache_evicts_oldest_entries() -> None:
    cache = InMemoryTTLCache(max_items=2, sweep_every_sets=1)
    cache.set("one", 1, 60)
    cache.set("two", 2, 60)
    cache.set("three", 3, 60)

    assert cache.get("one") is None
    assert cache.get("two") == 2
    assert cache.get("three") == 3


def test_in_memory_ttl_cache_discards_expired_entries_before_live_eviction() -> None:
    cache = InMemoryTTLCache(max_items=2, sweep_every_sets=99)
    cache.set("keep", 1, 60)
    cache.set("expired", 2, 0)
    cache.set("new", 3, 60)

    assert cache.get("keep") == 1
    assert cache.get("expired") is None
    assert cache.get("new") == 3


# ---------------------------------------------------------------------------
# Downloads: parsing, candidate fallback, data quality and caching
# ---------------------------------------------------------------------------


USUAL_QUOTES = {".AS": "EUR", ".PA": "EUR", ".DE": "EUR"}


def _today() -> pd.Timestamp:
    return pd.Timestamp.now(tz="UTC").normalize().tz_localize(None)


def _last_finished_day(ticker: str = "AAPL") -> pd.Timestamp:
    """The newest day with a final close at the moment the suite runs."""
    asset_type = "crypto" if ticker.endswith(("-USD", "-EUR", "-BTC")) else "stock"
    exchange = exchange_for(ticker, asset_type)
    days = pd.date_range(end=_today(), periods=14)[::-1]
    return next(
        day
        for day in days
        if (asset_type == "crypto" or is_session(day.date(), exchange))
        and is_bar_complete(day.date(), asset_type, exchange)
    )


def _yf_frame(
    ticker: str,
    closes: list[float],
    *,
    end: pd.Timestamp | None = None,
    multiindex: bool = True,
) -> pd.DataFrame:
    """A daily frame shaped like Yahoo's history, optionally with a column level per ticker."""
    index = pd.bdate_range(
        end=end if end is not None else _last_finished_day(ticker), periods=len(closes)
    )
    frame = pd.DataFrame(
        {
            "Close": closes,
            "High": [value + 1 for value in closes],
            "Low": [value - 1 for value in closes],
            "Open": closes,
            "Volume": [1_000_000.0] * len(closes),
        },
        index=index,
        dtype=float,
    )
    if multiindex:
        frame.columns = pd.MultiIndex.from_product(
            [frame.columns, [ticker]], names=["Price", "Ticker"]
        )
    return frame


def _rising(rows: int = 120) -> list[float]:
    return [100.0 + index * 0.5 for index in range(rows)]


def _fake_download(
    responses: dict[str, object], calls: list[str], *, quote_currency: str | None = None
):
    """Return each ticker's canned bars; an exception instance is raised instead."""

    def fake_download(ticker, *args, **kwargs):
        calls.append(ticker)
        response = responses.get(ticker, pd.DataFrame())
        if isinstance(response, Exception):
            raise response
        return DailyBars(
            frame=response, quote_currency=quote_currency or USUAL_QUOTES.get(ticker[-3:], "USD")
        )

    return fake_download


def _fetch(symbol: str, asset_type="stock", cache: CacheBackend | None = None):
    settings = _settings()
    return fetch_close_prices(
        symbol=symbol,
        asset_type=asset_type,
        cache_backend=cache or CacheBackend(settings),
        settings=settings,
    )


@pytest.mark.parametrize("multiindex", [True, False])
def test_fetch_close_prices_parses_a_download_and_serves_the_cached_copy(
    monkeypatch: pytest.MonkeyPatch, multiindex: bool
) -> None:
    calls: list[str] = []
    frame = _yf_frame("AAPL", _rising(), multiindex=multiindex)
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", _fake_download({"AAPL": frame}, calls)
    )
    cache = CacheBackend(_settings())

    fresh = _fetch("AAPL", cache=cache)
    cached = _fetch("AAPL", cache=cache)

    assert fresh.source == "yfinance"
    assert fresh.resolved_symbol == "AAPL"
    assert fresh.currency == "USD"
    assert fresh.data_quality == "clean"
    assert fresh.data_warnings == []
    assert fresh.stale is False
    assert len(fresh.close) == 120
    assert fresh.ohlcv is not None
    assert list(fresh.ohlcv.columns) == ["Open", "High", "Low", "Close", "Volume"]
    assert calls == ["AAPL"]
    assert cached.source == "cache:yfinance"
    assert cached.close.tolist() == fresh.close.tolist()
    assert cached.ohlcv is not None
    assert cached.ohlcv["High"].tolist() == fresh.ohlcv["High"].tolist()


def test_fetch_close_prices_falls_back_to_a_market_suffix(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars",
        _fake_download({"ZZZQ.DE": _yf_frame("ZZZQ.DE", _rising())}, calls),
    )

    result = _fetch("ZZZQ")

    assert result.resolved_symbol == "ZZZQ.DE"
    assert result.currency == "EUR"
    assert calls == ["ZZZQ", "ZZZQ.AS", "ZZZQ.BR", "ZZZQ.PA", "ZZZQ.DE"]


def test_failed_lookup_never_falls_through_to_another_company(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Regression: when Yahoo failed once on "T" (AT&T), Aurion served T.TO (Telus) and cached it.
    calls: list[str] = []
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars",
        _fake_download(
            {"T": ConnectionError("reset"), "T.TO": _yf_frame("T.TO", _rising())}, calls
        ),
    )
    with pytest.raises(ServiceError) as exc_info:
        _fetch("T")
    assert (exc_info.value.status_code, exc_info.value.code) == (502, "provider_unavailable")
    assert exc_info.value.retryable is True
    assert calls == ["T"]


def test_new_listing_is_not_replaced_by_another_exchange(monkeypatch: pytest.MonkeyPatch) -> None:
    frames = {"NEWCO": _yf_frame("NEWCO", _rising(40)), "NEWCO.L": _yf_frame("NEWCO.L", _rising())}
    monkeypatch.setattr("backend.services.market_data.fetch_daily_bars", _fake_download(frames, []))
    with pytest.raises(ServiceError) as exc_info:
        _fetch("NEWCO")
    assert exc_info.value.code == "insufficient_history"
    assert "NEWCO)" in exc_info.value.message


def test_class_shares_can_be_typed_with_a_dot(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    frame = _yf_frame("BRK-B", _rising())
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", _fake_download({"BRK-B": frame}, calls)
    )
    assert _fetch("BRK.B").resolved_symbol == "BRK-B"
    assert calls == ["BRK-B"]


def test_spellings_of_one_coin_share_a_download(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    frame = _yf_frame("BTC-USD", _rising())
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", _fake_download({"BTC-USD": frame}, calls)
    )
    cache = CacheBackend(_settings())
    for spelling in ("BTC", "XBT", "BTC-USD", "BTCUSD", "BTCUSDT"):
        assert _fetch(spelling, "crypto", cache).resolved_symbol == "BTC-USD"
    assert calls == ["BTC-USD"]


def test_delisted_share_gets_no_forecast_data(monkeypatch: pytest.MonkeyPatch) -> None:
    old = _yf_frame("AAPL", _rising(), end=_today() - pd.Timedelta(days=300))
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", _fake_download({"AAPL": old}, [])
    )
    with pytest.raises(ServiceError) as exc_info:
        _fetch("AAPL")
    assert exc_info.value.code == "no_recent_prices"


def test_fetch_close_prices_rejects_a_series_that_is_too_short(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars",
        _fake_download({"AAPL": _yf_frame("AAPL", _rising(30))}, calls),
    )

    with pytest.raises(ServiceError) as exc_info:
        _fetch("AAPL")

    assert exc_info.value.status_code == 400
    assert exc_info.value.code == "insufficient_history"
    assert "AAPL" in exc_info.value.message


@pytest.mark.parametrize(("missing", "quality"), [(6, "patched"), (8, "degraded")])
def test_fetch_close_prices_drops_missing_days_and_flags_the_gap(
    monkeypatch: pytest.MonkeyPatch, missing: int, quality: str
) -> None:
    closes = _rising()
    for index in range(50, 50 + missing):
        closes[index] = float("nan")
    frame = _yf_frame("AAPL", closes, multiindex=False)
    frame.iloc[10, frame.columns.get_loc("Open")] = float("nan")
    frame.iloc[11, frame.columns.get_loc("Volume")] = float("nan")
    calls: list[str] = []
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", _fake_download({"AAPL": frame}, calls)
    )

    result = _fetch("AAPL")

    assert len(result.close) == 120 - missing
    assert result.data_quality == quality
    assert result.data_warnings[1:] == [f"{missing} days had no closing price and were left out."]
    assert re.fullmatch(r"The price history has a gap of \d+ days\.", result.data_warnings[0])
    assert result.ohlcv is not None
    assert not result.ohlcv.isna().any().any()
    assert result.ohlcv["Open"].iloc[10] == result.ohlcv["Close"].iloc[10]
    assert result.ohlcv["Volume"].iloc[11] == 0.0


def test_fetch_close_prices_marks_an_extreme_move_as_degraded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closes = _rising()
    closes[90:] = [value * 1.6 for value in closes[90:]]
    calls: list[str] = []
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars",
        _fake_download({"AAPL": _yf_frame("AAPL", closes)}, calls),
    )

    result = _fetch("AAPL")

    assert result.data_quality == "degraded"
    assert result.data_warnings == [
        "The price moved more than 50% on one day. That can be a split or an error in the data."
    ]


def test_fetch_close_prices_flags_a_stale_series(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    old_frame = _yf_frame("AAPL", _rising(), end=_today() - pd.Timedelta(days=20))
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", _fake_download({"AAPL": old_frame}, calls)
    )

    result = _fetch("AAPL")

    assert result.stale is True
    assert "Data may be stale (last point >3 trading days old)." in result.data_warnings


def test_staleness_threshold_is_shorter_for_crypto() -> None:
    four_days_ago = pd.Series([1.0], index=[_today() - pd.Timedelta(days=4)], dtype=float)

    assert is_stale(four_days_ago, "crypto") is True
    assert is_stale(four_days_ago, "stock") is False
    assert is_stale(pd.Series([], dtype=float), "stock") is True


@pytest.mark.parametrize(
    ("missing", "texts"),
    [
        (["2026-12-10"], ["One day had no closing price and was left out."]),
        (["2026-12-10", "2026-12-14"], ["2 days had no closing price and were left out."]),
        (
            ["2026-12-22"],
            [
                "Yahoo has no closing price for 22 December yet, "
                "so the range starts from 21 December."
            ],
        ),
        (
            ["2026-12-10", "2026-12-22", "2026-12-23"],
            [
                "Yahoo has no closing price for 22 December to 23 December yet, "
                "so the range starts from 21 December.",
                "One day had no closing price and was left out.",
            ],
        ),
        ([], []),
    ],
)
def test_days_without_a_close_are_named_in_plain_words(
    missing: list[str], texts: list[str]
) -> None:
    assert describe_missing_days(pd.DatetimeIndex(missing), pd.Timestamp("2026-12-21")) == texts


def test_a_missing_newest_close_is_said_with_its_date(monkeypatch: pytest.MonkeyPatch) -> None:
    # Regression: this was reported as "Dropped 1 days", as if something had been repaired.
    closes = _rising()
    closes[-1] = float("nan")
    frame = _yf_frame("AAPL", closes, multiindex=False)
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", _fake_download({"AAPL": frame}, [])
    )

    result = _fetch("AAPL")

    [warning] = result.data_warnings
    newest = pd.Timestamp(frame.index[-1])
    assert warning.startswith(
        f"Yahoo has no closing price for {newest.day} {newest.month_name()} yet"
    )
    assert warning.endswith(f"starts from {result.as_of.day} {result.as_of:%B}.")
    assert result.data_quality == "patched"
    assert len(result.close) == 119


def test_a_newest_close_without_a_row_is_missed_too(monkeypatch: pytest.MonkeyPatch) -> None:
    # Regression: for an index Yahoo can leave the whole day out instead of only its close.
    frame = _yf_frame("^GSPC", _rising(), multiindex=False).iloc[:-1]
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", _fake_download({"^GSPC": frame}, [])
    )

    result = _fetch("^GSPC")

    [warning] = result.data_warnings
    assert warning.startswith("Yahoo has no closing price for ")
    assert warning.endswith(f"starts from {result.as_of.day} {result.as_of:%B}.")


def test_impossible_prices_are_reported_in_plain_words(monkeypatch: pytest.MonkeyPatch) -> None:
    def warnings_for(*bad: float) -> list[str]:
        closes = _rising()
        closes[50 : 50 + len(bad)] = bad
        frame = _yf_frame("AAPL", closes, multiindex=False)
        monkeypatch.setattr(
            "backend.services.market_data.fetch_daily_bars", _fake_download({"AAPL": frame}, [])
        )
        return _fetch("AAPL").data_warnings

    assert warnings_for(-1.0) == ["One price was impossible or appeared twice, and was left out."]
    assert warnings_for(-1.0, 0.0) == [
        "2 prices were impossible or appeared twice, and were left out."
    ]


# ---------------------------------------------------------------------------
# Price units and unfinished sessions
# ---------------------------------------------------------------------------


def test_london_prices_quoted_in_pence_are_served_in_pounds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Regression: Shell at 3,620 pence was shown as 3,620 pounds.
    frame = _yf_frame("SHEL.L", [3600.0 + index for index in range(120)], multiindex=False)
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars",
        _fake_download({"SHEL.L": frame}, [], quote_currency="GBp"),
    )
    cache = CacheBackend(_settings())

    fresh, cached = _fetch("SHEL.L", cache=cache), _fetch("SHEL.L", cache=cache)

    for series in (fresh, cached):
        assert series.close.iloc[-1] == pytest.approx(37.19)
        assert series.ohlcv is not None
        assert series.ohlcv["High"].iloc[-1] == pytest.approx(37.20)
        assert series.ohlcv["Volume"].iloc[-1] == 1_000_000.0
        assert (series.currency, series.quoted_as) == ("GBP", "GBp")
        assert series.data_warnings == []


def test_dollar_fund_in_london_is_not_mistaken_for_pence(monkeypatch: pytest.MonkeyPatch) -> None:
    frame = _yf_frame("CSPX.L", _rising(), multiindex=False)
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars",
        _fake_download({"CSPX.L": frame}, [], quote_currency="USD"),
    )
    result = _fetch("CSPX.L")
    assert result.currency == "USD"
    assert result.close.iloc[-1] == pytest.approx(159.5)


def test_provider_currency_wins_over_the_dollar_default(monkeypatch: pytest.MonkeyPatch) -> None:
    # Regression: Toyota's yen price was labelled as dollars.
    frame = _yf_frame("7203.T", _rising(), multiindex=False)
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars",
        _fake_download({"7203.T": frame}, [], quote_currency="JPY"),
    )
    assert _fetch("7203.T").currency == "JPY"


def test_assumed_price_unit_is_disclosed(monkeypatch: pytest.MonkeyPatch) -> None:
    frame = _yf_frame("SHEL.L", _rising(), multiindex=False)
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", lambda *_, **__: DailyBars(frame=frame)
    )
    result = _fetch("SHEL.L")
    assert result.currency == "GBP"
    assert any("did not state the price unit" in warning for warning in result.data_warnings)


def test_price_without_a_known_currency_is_not_served(monkeypatch: pytest.MonkeyPatch) -> None:
    frame = _yf_frame("7203.T", _rising(), multiindex=False)
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", lambda *_, **__: DailyBars(frame=frame)
    )
    with pytest.raises(ServiceError) as exc_info:
        _fetch("7203.T")
    assert exc_info.value.code == "provider_unavailable"


def test_running_session_is_not_reported_as_a_close(monkeypatch: pytest.MonkeyPatch) -> None:
    frame = _yf_frame("AAPL", _rising(), multiindex=False)
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", _fake_download({"AAPL": frame}, [])
    )
    monkeypatch.setattr("backend.services.market_data.is_bar_complete", lambda *_: False)
    result = _fetch("AAPL")
    assert len(result.close) == 119
    assert result.close.index[-1] == frame.index[-2]


# ---------------------------------------------------------------------------
# Symbol candidates and listing currency
# ---------------------------------------------------------------------------


def test_candidate_symbols_normalizes_crypto_pairs() -> None:
    assert "SOL-USD" in candidate_symbols("SOLUSD", "crypto")
    assert "SOL-USD" in candidate_symbols("SOLUSDT", "crypto")
    assert candidate_symbols("ETH-USD", "crypto") == ["ETH-USD"]


def test_candidate_symbols_tries_amsterdam_for_a_trailing_a() -> None:
    assert "ABCD.AS" in candidate_symbols("ABCDA", "stock")


@pytest.mark.parametrize(
    ("symbol", "currency"),
    [
        ("ASML", "USD"),  # the NASDAQ listing; Yahoo prices it in dollars
        ("ASML.AS", "EUR"),
        ("VOD.L", "GBP"),
        ("NESN.SW", "CHF"),
        ("SHOP.TO", "CAD"),
        ("NVDA", "USD"),
    ],
)
def test_infer_currency_follows_the_listing(symbol: str, currency: str) -> None:
    assert infer_currency(symbol, "stock") == currency


# ---------------------------------------------------------------------------
# Top assets: live feeds, catalog fallback and caching
# ---------------------------------------------------------------------------


def test_top_stocks_merge_live_trending_with_the_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    requested_regions: list[str] = []

    def fake_trending(region: str = "US", count: int = 20) -> list[str]:
        requested_regions.append(region)
        return ["NVDA", "ZZZQ"] if region == "US" else ["NVDA"]

    monkeypatch.setattr("backend.services.discovery._fetch_yahoo_trending", fake_trending)
    settings = _settings()
    cache = CacheBackend(settings)

    items, source = resolve_top_assets(5, "stock", cache, settings)
    cached_items, cached_source = resolve_top_assets(5, "stock", cache, settings)

    assert source == "live_yahoo"
    assert [item["symbol"] for item in items[:2]] == ["NVDA", "ZZZQ"]
    assert items[0]["name"] == "NVIDIA"
    assert items[0]["source"] == "live_yahoo"
    assert items[1] == {
        "symbol": "ZZZQ",
        "name": "ZZZQ",
        "exchange": "Yahoo",
        "region": "GLOBAL",
        "popularity": 0,
        "asset_type": "stock",
        "source": "live_yahoo",
    }
    assert {item["source"] for item in items[2:]} == {"catalog"}
    assert len(items) == 5
    assert requested_regions == ["US", "NL", "BE"]
    assert cached_source == "cache:live_yahoo"
    assert cached_items == items


def test_top_stocks_fall_back_to_the_catalog_when_trending_is_down(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "backend.services.discovery._fetch_yahoo_trending", lambda region="US", count=20: []
    )
    settings = _settings()

    items, source = resolve_top_assets(4, "stock", CacheBackend(settings), settings)

    assert source == "catalog_fallback"
    assert len(items) == 4
    assert {item["source"] for item in items} == {"catalog"}


def test_only_coins_with_a_known_price_are_suggested(monkeypatch: pytest.MonkeyPatch) -> None:
    # Regression: two of twelve suggestions read "No coin found for HYPE-USD".
    payload = [
        {"id": "bitcoin", "symbol": "btc", "name": "Bitcoin"},
        {"id": "tether", "symbol": "usdt", "name": "Tether"},
        {"id": "figure-heloc", "symbol": "figr_heloc", "name": "Figure Heloc"},
        {"id": "hyperliquid", "symbol": "hype", "name": "Hyperliquid"},
        # Another coin that calls itself BTC.
        {"id": "bitcoin-lookalike", "symbol": "btc", "name": "Bitcoin Lookalike"},
        {"id": "zcash", "symbol": "zec", "name": "Zcash"},
    ]
    monkeypatch.setattr("backend.services.discovery.urlopen", _fake_urlopen(payload))
    settings = _settings()

    items, source = resolve_top_assets(4, "crypto", CacheBackend(settings), settings)

    assert source == "live_coingecko"
    assert [(item["symbol"], item["name"], item["source"]) for item in items] == [
        ("BTC-USD", "Bitcoin", "live_coingecko"),
        ("HYPE32196-USD", "Hyperliquid", "live_coingecko"),
        ("ZEC-USD", "Zcash", "live_coingecko"),
        ("ETH-USD", "Ethereum", "catalog"),
    ]


def test_every_coin_of_the_catalog_has_a_checked_symbol() -> None:
    catalog = {row["symbol"] for row in top_catalog_tickers(limit=100, asset_type="crypto")}
    assert catalog <= set(YAHOO_SYMBOL_BY_COIN.values())


def test_coins_tied_to_a_currency_are_found_but_not_suggested() -> None:
    assert search_tickers("tether", asset_type="crypto")[0]["symbol"] == "USDT-USD"
    suggested = {row["symbol"] for row in top_catalog_tickers(limit=100, asset_type="crypto")}
    assert not suggested & {"USDT-USD", "USDC-USD", "DAI-USD"}


@pytest.mark.parametrize("typed", ["UNI", "UNI-USD", "UNIUSD", "UNIUSDT", "UNI7083-USD"])
def test_a_coin_is_found_by_its_own_code(typed: str) -> None:
    # Regression: Yahoo has no UNI-USD, so choosing Uniswap ended in "not found". For other coins
    # the plain code is another coin, which must never answer in its place.
    assert candidate_symbols(typed, "crypto")[0] == "UNI7083-USD"
    assert "UNI-USD" not in candidate_symbols(typed, "crypto")


def test_a_pair_against_tether_is_the_coin_itself() -> None:
    # The apps add -USD to what is typed as a coin, so BTCUSDT arrives as BTCUSDT-USD.
    assert candidate_symbols("BTCUSDT-USD", "crypto") == ["BTCUSDT-USD", "BTC-USD"]
    assert candidate_symbols("SUIUSDT-USD", "crypto")[-1] == "SUI20947-USD"
    # The names of these end in the same letters, but they are coins of their own.
    assert candidate_symbols("USDT-USD", "crypto") == ["USDT-USD"]
    assert candidate_symbols("PYUSD-USD", "crypto") == ["PYUSD-USD"]


@pytest.mark.parametrize(("name", "symbol"), [("LITECOIN", "LTC-USD"), ("POLKADOT", "DOT-USD")])
def test_a_coin_stays_in_the_list_while_its_name_is_typed(name: str, symbol: str) -> None:
    # Regression: LIT and POL are codes of other coins, and typing them emptied the list.
    for length in range(2, len(name) + 1):
        found = [row["symbol"] for row in search_tickers(name[:length], asset_type="crypto")]
        assert symbol in found, name[:length]


@pytest.mark.parametrize(
    ("typed", "name"),
    [("UNI", "Uniswap"), ("UNI-USD", "Uniswap"), ("UNI7083-USD", "Uniswap"), ("XBT", "Bitcoin")],
)
def test_the_code_of_a_coin_puts_it_first(typed: str, name: str) -> None:
    assert search_tickers(typed, asset_type="crypto")[0]["name"] == name


def test_top_assets_refetch_when_the_cache_holds_too_few(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[int] = []

    def fake_coingecko(count: int = 20) -> list[dict]:
        calls.append(count)
        return []

    monkeypatch.setattr("backend.services.discovery._fetch_coingecko_top", fake_coingecko)
    settings = _settings()
    cache = CacheBackend(settings)
    cache.set_json(
        "top-assets:crypto",
        {"source": "live_coingecko", "items": [{"symbol": "BTC-USD"}]},
        300,
    )

    items, source = resolve_top_assets(3, "crypto", cache, settings)

    # The cache always holds the largest page, independent of the requested limit.
    assert calls == [25]
    assert source == "catalog_fallback"
    assert len(items) == 3


def _fake_urlopen(payload: object):
    def fake_urlopen(request, timeout=None):
        if isinstance(payload, Exception):
            raise payload
        body = payload if isinstance(payload, bytes) else json.dumps(payload).encode("utf-8")
        return io.BytesIO(body)

    return fake_urlopen


def test_yahoo_trending_parser_keeps_only_valid_symbols(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = {
        "finance": {
            "result": [
                {"quotes": [{"symbol": " nvda "}, {"symbol": ""}, {"name": "no symbol"}, "junk"]}
            ]
        }
    }
    monkeypatch.setattr("backend.services.discovery.urlopen", _fake_urlopen(payload))

    assert _fetch_yahoo_trending("US") == ["NVDA"]


@pytest.mark.parametrize(
    "payload",
    [
        URLError("offline"),
        b"not json",
        ["unexpected", "list"],
        {"finance": None},
        {"finance": {"result": []}},
        {"finance": {"result": [{"quotes": "not a list"}]}},
    ],
)
def test_yahoo_trending_parser_returns_nothing_for_bad_responses(
    monkeypatch: pytest.MonkeyPatch, payload: object
) -> None:
    monkeypatch.setattr("backend.services.discovery.urlopen", _fake_urlopen(payload))

    assert _fetch_yahoo_trending("US") == []


def test_coingecko_parser_builds_usd_pairs(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = [
        {"id": "bitcoin", "name": "Bitcoin"},
        {"id": "ethereum", "name": "  "},
        {"id": ["solana"], "name": "Solana"},
        {"name": "Without an id"},
        "junk",
        {"id": "solana", "name": "Solana"},
    ]
    monkeypatch.setattr("backend.services.discovery.urlopen", _fake_urlopen(payload))

    items = _fetch_coingecko_top(count=2)

    assert [(item["symbol"], item["name"], item["popularity"]) for item in items] == [
        ("BTC-USD", "Bitcoin", 1000),
        ("ETH-USD", "ETH", 980),
    ]
    assert {item["asset_type"] for item in items} == {"crypto"}


@pytest.mark.parametrize("payload", [URLError("offline"), b"not json", {"error": "rate limited"}])
def test_coingecko_parser_returns_nothing_for_bad_responses(
    monkeypatch: pytest.MonkeyPatch, payload: object
) -> None:
    monkeypatch.setattr("backend.services.discovery.urlopen", _fake_urlopen(payload))

    assert _fetch_coingecko_top() == []


def test_endless_answer_is_abandoned(monkeypatch: pytest.MonkeyPatch) -> None:
    class Endless(io.RawIOBase):
        sent = 0

        def read1(self, size: int = -1) -> bytes:
            self.sent += size
            assert self.sent < 10_000_000, "Kept reading"
            return b"x" * size

    monkeypatch.setattr("backend.services.discovery.urlopen", lambda *_, **__: Endless())
    assert _fetch_yahoo_trending("US") == []


def test_answer_that_trickles_in_is_abandoned(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [0.0]

    class Trickle(io.RawIOBase):
        def read1(self, size: int = -1) -> bytes:
            clock[0] += 1.0
            assert clock[0] < 100, "Kept waiting"
            return b"x"

    monkeypatch.setattr("backend.services.discovery.time.monotonic", lambda: clock[0])
    monkeypatch.setattr("backend.services.discovery.urlopen", lambda *_, **__: Trickle())
    assert _fetch_coingecko_top() == []


@pytest.mark.parametrize("items", [["junk"], [{"symbol": "AAPL"}], [{"symbol": 5}] * 25, "junk"])
def test_unusable_suggestions_in_the_cache_are_replaced(
    monkeypatch: pytest.MonkeyPatch, items: object
) -> None:
    monkeypatch.setattr("backend.services.discovery.urlopen", _fake_urlopen(URLError("offline")))
    cache = CacheBackend(_settings())
    cache.set_json("top-assets:stock", {"source": "live_yahoo", "items": items}, 60)
    answer, source = resolve_top_assets(5, "stock", cache, _settings())
    assert source == "catalog_fallback"
    assert len(answer) == 5


# ---------------------------------------------------------------------------
# Coins asked for as stocks, and the other way round
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("symbol", "asked_as", "instrument", "right_type"),
    [
        ("BTC-USD", "stock", "CRYPTOCURRENCY", "crypto"),
        ("BTC-USD", "stock", None, "crypto"),
        ("ETH-EUR", "stock", None, "crypto"),
        ("BRK-B", "crypto", "EQUITY", "stock"),
        ("BRK-B", "crypto", None, "stock"),
        ("VOLV-B.ST", "crypto", "EQUITY", "stock"),
    ],
)
def test_asset_of_the_other_type_is_refused_with_the_right_one(
    monkeypatch: pytest.MonkeyPatch, symbol, asked_as, instrument, right_type
) -> None:
    # Regression: BTC-USD as a stock got a forecast without weekends.
    calls: list[str] = []

    def download(ticker: str, **_: object) -> DailyBars:
        calls.append(ticker)
        frame = _yf_frame(ticker, _rising())
        return DailyBars(frame=frame, quote_currency="USD", instrument_type=instrument)

    monkeypatch.setattr("backend.services.market_data.fetch_daily_bars", download)
    cache = CacheBackend(_settings())
    for _ in range(2):
        with pytest.raises(ServiceError) as refused:
            _fetch(symbol, asked_as, cache)
        assert (refused.value.status_code, refused.value.code) == (400, "wrong_asset_type")
        assert refused.value.details == {"asset_type": right_type}
        assert symbol in refused.value.message
    assert calls == [symbol]


@pytest.mark.parametrize(
    ("symbol", "asset_type", "instrument", "resolved"),
    [
        # BTC and ETH are also the tickers of funds on American exchanges.
        ("BTC", "stock", "ETF", "BTC"),
        ("BRK.B", "stock", "EQUITY", "BRK-B"),
        ("^GSPC", "stock", "INDEX", "^GSPC"),
        ("ETH-BTC", "crypto", "CRYPTOCURRENCY", "ETH-BTC"),
        ("SOL", "crypto", None, "SOL-USD"),
    ],
)
def test_asset_of_the_right_type_is_served(
    monkeypatch: pytest.MonkeyPatch, symbol, asset_type, instrument, resolved
) -> None:
    bars = DailyBars(
        frame=_yf_frame(resolved, _rising()), quote_currency="USD", instrument_type=instrument
    )
    monkeypatch.setattr("backend.services.market_data.fetch_daily_bars", lambda *_, **__: bars)
    assert _fetch(symbol, asset_type).resolved_symbol == resolved


@pytest.mark.parametrize("field", ["name", "quoted_as"])
def test_cached_history_with_an_unreadable_label_is_ignored(field: str) -> None:
    series = from_cache_payload(_cache_entry(), "stock")
    assert series.name == "Apple"
    with pytest.raises(ValueError, match="label"):
        from_cache_payload({**_cache_entry(), field: ["not", "text"]}, "stock")


def _cache_entry() -> dict[str, object]:
    return {
        "resolved_symbol": "AAPL",
        "currency": "USD",
        "name": "Apple",
        "quoted_as": "USD",
        "dates": ["2026-12-17", "2026-12-18"],
        "columns": {"Close": [100.0, 101.0]},
    }
