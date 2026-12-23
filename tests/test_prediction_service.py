"""Prediction orchestration: which engine answers, what is said about it, and what can go wrong."""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from dataclasses import replace
from typing import Any

import numpy as np
import pandas as pd
import pytest
from market_fixtures import (
    EXCHANGE_RATE,
    FETCH_PRICES,
    market_series,
    model_answer,
    random_walk,
    rising_prices,
    use_model,
    use_model_drift,
    use_prices,
)

from backend.config import Settings
from backend.errors import ServiceError
from backend.models import PredictRequest, PredictResponse
from backend.runtime import BlockingTaskRunner
from backend.services.cache import CacheBackend
from backend.services.context import DOWNLOADS_KEPT_FREE, ServiceContext
from backend.services.prediction import build_prediction_response
from backend.services.quotes import build_quotes
from backend.services.single_flight import SingleFlight


def service_settings(**changes: Any) -> Settings:
    settings = Settings(
        app_env="development",
        app_title="Aurion test",
        version="test",
        cors_allow_origins=(),
        top_cache_ttl_seconds=300,
        history_cache_ttl_seconds=300,
        blocking_task_timeout_seconds=15.0,
        top_assets_timeout_seconds=8.0,
        executor_max_workers=4,
        memory_cache_max_items=64,
        memory_cache_sweep_batch_size=4,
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
    return replace(settings, **changes)


def run_in_context(work, settings: Settings | None = None):
    """Run `work(context)` in an event loop with real thread pools and an empty cache."""
    settings = settings or service_settings()
    workers = settings.executor_max_workers
    provider = BlockingTaskRunner(max_workers=workers, kept_free=DOWNLOADS_KEPT_FREE)
    compute = BlockingTaskRunner(max_workers=workers)

    async def run():
        return await work(
            ServiceContext(
                settings=settings,
                cache_backend=CacheBackend(settings),
                provider_runner=provider,
                compute_runner=compute,
                single_flight=SingleFlight(),
            )
        )

    try:
        return asyncio.run(run())
    finally:
        provider.shutdown(wait=True)
        compute.shutdown(wait=True)


def predict(settings: Settings | None = None, **payload: Any) -> PredictResponse:
    request = PredictRequest(**{"symbol": "AAPL", **payload})
    return run_in_context(
        lambda context: build_prediction_response(request, context=context), settings
    )


# --- The default forecast ---------------------------------------------------


def test_default_forecast_holds_the_last_price_and_widens(monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk()))
    response = predict(horizon=30)

    last = response.stats.last_close
    widths = [point.upper - point.lower for point in response.forecast]
    assert response.engine_requested == response.engine_used == "stat"
    assert response.degraded is False
    assert len(response.forecast) == 30
    assert all(point.predicted == pytest.approx(last) for point in response.forecast)
    assert all(later > earlier for earlier, later in zip(widths, widths[1:], strict=False))
    for point in response.forecast:
        assert point.lower_95 < point.lower < point.lower_50 < point.predicted
        assert point.predicted < point.upper_50 < point.upper < point.upper_95


def test_summary_describes_the_last_day(monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk()))
    response = predict(horizon=14)
    end, summary = response.forecast[-1], response.summary

    assert (summary.range_low, summary.range_high) == (end.lower, end.upper)
    assert summary.expected_price == end.predicted
    assert summary.range_low_pct == pytest.approx(
        (end.lower / response.stats.last_close - 1) * 100, abs=0.01
    )


def test_evaluation_scores_every_past_day_with_enough_history(monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk(500)))
    evaluation = predict(horizon=30).evaluation

    assert evaluation.validation_windows == 500 - 139 - 30
    assert evaluation.independent_windows == 12
    assert evaluation.range_held == pytest.approx(0.8, abs=0.15)
    assert evaluation.range_held_50 < evaluation.range_held < evaluation.range_held_95
    assert evaluation.directional_accuracy is None and evaluation.beats_no_change is None


def test_short_history_gives_an_untested_range(monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk(150)))
    response = predict(horizon=30)

    assert response.evaluation.range_verdict == "untested"
    assert response.evaluation.validation_windows == 0
    # Too short to compare periods as well, which is not a fault of the forecast.
    assert response.explanation.similar is None
    assert response.degraded is False
    assert predict(horizon=30, engine="ml").degradation_code == "model_validation_insufficient"


def test_history_holds_every_price_that_was_used(monkeypatch) -> None:
    close = random_walk(430)
    use_prices(monkeypatch, market_series(close))
    history = predict().history

    assert len(history) == 430
    assert history[-1].close == close.iloc[-1]
    assert history[-1].date == close.index[-1].date().isoformat()


def test_forecast_days_are_sessions_for_stocks_and_calendar_days_for_crypto(monkeypatch) -> None:
    close = pd.Series(
        random_walk(300).to_numpy(), index=pd.bdate_range(end="2026-12-23", periods=300)
    )
    use_prices(monkeypatch, market_series(close))
    stock = [point.date for point in predict(horizon=7).forecast]
    # New York is closed on Christmas Day and New Year's Day.
    assert stock[:2] == ["2026-12-24", "2026-12-28"]
    assert "2027-01-01" not in stock

    use_prices(monkeypatch, market_series(close, symbol="BTC-USD"))
    crypto = [point.date for point in predict(symbol="BTC", asset_type="crypto").forecast]
    assert crypto[:3] == ["2026-12-24", "2026-12-25", "2026-12-26"]


def test_response_names_the_asset_and_its_source(monkeypatch) -> None:
    series = market_series(symbol="SHEL.L", currency="GBP")
    series.quoted_as = "GBp"
    use_prices(monkeypatch, series)
    response = predict(symbol="SHEL.L", display_currency="NATIVE")

    assert (response.name, response.exchange) == ("Example Inc.", "London")
    assert response.source.quoted_as == "GBp"
    assert response.source.as_of == series.as_of.isoformat()
    assert response.currency == response.display_currency == "GBP"


def test_small_crypto_prices_remain_positive_and_consistent(monkeypatch) -> None:
    close = random_walk() / 100_000_000
    use_prices(monkeypatch, market_series(close, symbol="SHIB-USD"))
    response = predict(symbol="SHIB-USD", asset_type="crypto")

    assert response.stats.last_close == pytest.approx(float(close.iloc[-1]))
    assert all(point.lower_95 > 0 for point in response.forecast)
    # Rounding to cents would report a perfect forecast.
    assert response.evaluation.mae > 0 and response.evaluation.rmse > 0


def test_drivers_and_conditions_describe_the_recent_past(monkeypatch) -> None:
    steps = np.random.default_rng(2).normal(0, 0.01, 500)
    steps[-25:] = np.random.default_rng(3).normal(0, 0.04, 25)
    close = pd.Series(100 * np.exp(np.cumsum(steps)), index=random_walk(500).index)
    use_prices(monkeypatch, market_series(close))
    response = predict()

    drivers = response.explanation.drivers
    assert drivers.recent_daily_move_pct > 2 * drivers.usual_daily_move_pct
    assert response.conditions is not None and response.conditions.state == "turbulent"


# --- Similar periods --------------------------------------------------------


def test_similar_periods_are_shown_without_being_used(monkeypatch) -> None:
    use_prices(monkeypatch)
    use_model_drift(monkeypatch, 0.001)
    response = predict(horizon=30)

    similar = response.explanation.similar
    assert response.engine_used == "stat"
    assert response.source.analysis == "similar_periods"
    assert similar is not None and [len(p.path) for p in similar.periods] == [30, 30]
    assert similar.periods[0].end == response.history[99].date
    assert similar.top_features[0].label == "RSI (14 days)"
    assert [row.served for row in response.comparison] == [True, False]


def test_similar_periods_midpoint_is_served_when_it_passes(monkeypatch) -> None:
    use_prices(monkeypatch)  # rises every day
    use_model_drift(monkeypatch, 0.002)
    response = predict(engine="ml")

    assert response.engine_used == "ml"
    assert response.degraded is False
    assert response.source.forecast == "ml_analog"
    assert response.forecast[-1].predicted == pytest.approx(
        response.stats.last_close * np.exp(0.002 * 30)
    )
    assert response.summary.expected_return_pct > 0
    # The evaluation belongs to the forecast shown, not to the last price.
    assert response.evaluation.directional_accuracy == 1.0
    assert response.evaluation.beats_no_change is True
    assert response.evaluation.mape < response.evaluation.no_change_mape
    assert [row.served for row in response.comparison] == [False, True]


def test_both_engines_draw_the_same_width(monkeypatch) -> None:
    use_prices(monkeypatch)
    use_model_drift(monkeypatch, 0.002)
    stat, ml = predict().forecast[-1], predict(engine="ml").forecast[-1]
    assert ml.upper / ml.lower == pytest.approx(stat.upper / stat.lower)


@pytest.mark.parametrize(
    "drift, past_windows, code",
    [
        (0.002, 40, "model_validation_insufficient"),
        (-0.002, 100, "model_quality_insufficient"),
        # Right direction, but far too much of it.
        (0.03, 100, "model_baseline_underperforming"),
    ],
)
def test_failed_quality_check_falls_back_to_the_last_price(
    monkeypatch, drift, past_windows, code
) -> None:
    use_prices(monkeypatch)
    use_model_drift(monkeypatch, drift, past_windows=past_windows)
    response = predict(engine="ml")

    assert response.engine_used == response.source.forecast == "stat_fallback"
    assert response.degraded is True and response.degradation_code == code
    assert response.degradation_message == response.degradation_reason == response.engine_note
    assert response.summary.expected_return_pct == 0.0
    assert any(not check.passed for check in response.checks)
    # The periods can still be explored; the evaluation describes the forecast that is shown.
    assert response.explanation.similar is not None
    assert response.evaluation.directional_accuracy is None


def test_a_failed_check_does_not_degrade_the_default_forecast(monkeypatch) -> None:
    use_prices(monkeypatch)
    use_model_drift(monkeypatch, -0.002)
    response = predict()

    assert response.degraded is False and response.degradation_code is None
    assert any(not check.passed for check in response.checks)


def _model_offline(*_args):
    raise RuntimeError("model offline")


def test_broken_model_falls_back_and_is_logged_with_its_traceback(monkeypatch, caplog) -> None:
    use_prices(monkeypatch)
    use_model(monkeypatch, _model_offline)
    with caplog.at_level(logging.WARNING, logger="stock_predictor.prediction"):
        response = predict(engine="ml")

    assert response.engine_used == "stat_fallback"
    assert response.degradation_code == "ml_engine_unavailable"
    assert response.source.analysis is None
    assert response.explanation.similar is None
    assert response.comparison == [] and response.checks == []
    failure = next(r for r in caplog.records if "similar_periods_failed" in r.getMessage())
    assert failure.levelno == logging.ERROR and failure.exc_info is not None


def test_broken_model_leaves_the_default_forecast_whole(monkeypatch) -> None:
    use_prices(monkeypatch)
    use_model(monkeypatch, _model_offline)
    response = predict()

    assert response.degraded is False
    assert response.evaluation.range_held is not None
    assert response.explanation.similar is None


def test_slow_model_falls_back_with_its_own_code(monkeypatch) -> None:
    use_prices(monkeypatch)

    # Wide margins: the timeout also covers the instant steps, which can wait on a busy machine.
    def slow(close, _ohlcv, horizon):
        time.sleep(1.2)
        return model_answer(close, horizon, daily_drift=0.002)

    use_model(monkeypatch, slow)
    response = predict(service_settings(blocking_task_timeout_seconds=0.8), engine="ml")

    assert response.engine_used == "stat_fallback"
    assert response.degradation_code == "ml_engine_timeout"


# --- Errors -----------------------------------------------------------------


def test_slow_range_calculation_is_a_retryable_timeout(monkeypatch) -> None:
    use_prices(monkeypatch)

    def timeout(*_, **__):
        raise TimeoutError()

    monkeypatch.setattr("backend.services.prediction.forecast_range", timeout)
    with pytest.raises(ServiceError) as caught:
        predict()
    assert (caught.value.status_code, caught.value.code) == (504, "forecast_timeout")
    assert caught.value.retryable is True


@pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf")])
def test_unusable_prices_are_reported_instead_of_forecast(monkeypatch, bad) -> None:
    close = rising_prices()
    close.iloc[50] = bad
    use_prices(monkeypatch, market_series(close))
    with pytest.raises(ServiceError) as caught:
        predict()
    assert (caught.value.status_code, caught.value.code) == (502, "invalid_market_data")


# --- Currency ---------------------------------------------------------------


def test_conversion_runs_off_the_event_loop_and_covers_every_price(monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk()))
    caller_thread = threading.get_ident()
    lookup_threads: list[int] = []

    def lookup(*_):
        lookup_threads.append(threading.get_ident())
        return 0.5

    monkeypatch.setattr(EXCHANGE_RATE, lookup)
    dollars, euros = predict(), predict(display_currency="EUR")

    assert lookup_threads and lookup_threads[0] != caller_thread
    assert (euros.currency, euros.native_currency) == ("EUR", "USD")
    halves = [
        (dollars.stats.last_close, euros.stats.last_close),
        (dollars.history[0].close, euros.history[0].close),
        (dollars.evaluation.mae, euros.evaluation.mae),
        (dollars.evaluation.rmse, euros.evaluation.rmse),
        (dollars.summary.expected_price, euros.summary.expected_price),
        (dollars.summary.range_low, euros.summary.range_low),
        (dollars.summary.range_high, euros.summary.range_high),
    ]
    prices = [name for name in type(dollars.forecast[0]).model_fields if name != "date"]
    halves += [(getattr(dollars.forecast[-1], n), getattr(euros.forecast[-1], n)) for n in prices]
    for full, half in halves:
        assert half == pytest.approx(full / 2)
    assert euros.summary.range_low_pct == dollars.summary.range_low_pct
    assert euros.evaluation.mape == dollars.evaluation.mape


@pytest.mark.parametrize("answer", [None, 0.0, float("nan"), TimeoutError()])
def test_failed_conversion_keeps_the_trading_currency_and_says_so(monkeypatch, answer) -> None:
    use_prices(monkeypatch)

    def lookup(*_):
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(EXCHANGE_RATE, lookup)
    response = predict(display_currency="EUR")

    assert response.currency == response.display_currency == "USD"
    assert response.stats.last_close == 359.0
    assert any("conversion" in warning for warning in response.source.data_warnings)


def test_warnings_do_not_leak_into_the_shared_history(monkeypatch) -> None:
    series = market_series()
    use_prices(monkeypatch, series)
    monkeypatch.setattr(EXCHANGE_RATE, lambda *_: None)
    predict(display_currency="EUR")
    assert series.data_warnings == []


# --- Shared work ------------------------------------------------------------


def test_identical_requests_share_one_download_and_one_comparison(monkeypatch) -> None:
    downloads, comparisons = [], []

    def slow_download(**_):
        downloads.append(1)
        time.sleep(0.1)
        return market_series()

    def slow_model(close, _ohlcv, horizon):
        comparisons.append(1)
        time.sleep(0.1)
        return model_answer(close, horizon, daily_drift=0.001)

    monkeypatch.setattr(FETCH_PRICES, slow_download)
    use_model(monkeypatch, slow_model)

    async def eight_at_once(context):
        request = PredictRequest(symbol="AAPL")
        return await asyncio.gather(
            *(build_prediction_response(request, context=context) for _ in range(8))
        )

    responses = run_in_context(eight_at_once)
    assert len(responses) == 8
    assert (len(downloads), len(comparisons)) == (1, 1)


def test_concurrent_requests_keep_their_own_horizon_and_engine(monkeypatch) -> None:
    def slow_model(close, _ohlcv, horizon):
        time.sleep(0.2)
        return model_answer(close, horizon, daily_drift=0.001)

    use_prices(monkeypatch)
    use_model(monkeypatch, slow_model)
    asked = [(7, "stat"), (30, "stat"), (7, "ml"), (30, "ml")]

    async def together(context):
        requests = [
            PredictRequest(symbol="AAPL", horizon=days, engine=name) for days, name in asked
        ]
        return await asyncio.gather(
            *(build_prediction_response(request, context=context) for request in requests)
        )

    answers = run_in_context(together)
    assert [(answer.horizon_days, answer.engine_requested) for answer in answers] == asked
    assert [len(answer.forecast) for answer in answers] == [days for days, _ in asked]


def test_forecast_does_not_wait_behind_market_rows(monkeypatch) -> None:
    # Regression: rows for unknown symbols kept all threads busy and forecasts ended in 504.
    release, series = threading.Event(), market_series(random_walk())
    downloads: list[str] = []

    def download(symbol, **_):
        downloads.append(symbol)
        # The rows hang; a forecast that also needs ROW11 has to get a thread of its own.
        if symbol != "AAPL" and symbol != "ROW11":
            release.wait(5)
        return series

    monkeypatch.setattr(FETCH_PRICES, download)
    rows = [("stock", f"ROW{number}") for number in range(12)]

    async def work(context):
        market = asyncio.ensure_future(build_quotes(rows, 30, context))
        await asyncio.sleep(0.05)
        try:
            for symbol in ("AAPL", "ROW11"):
                request = PredictRequest(symbol=symbol)
                await asyncio.wait_for(build_prediction_response(request, context=context), 3)
            assert len(downloads) == 3, "one row at a time, and the two forecasts"
        finally:
            release.set()
        assert len((await market).quotes) == 12

    run_in_context(work)


def test_market_row_joins_the_download_of_a_forecast(monkeypatch) -> None:
    downloads = []

    def slow_download(**_):
        downloads.append(1)
        time.sleep(0.1)
        return market_series(random_walk())

    monkeypatch.setattr(FETCH_PRICES, slow_download)

    async def work(context):
        request = PredictRequest(symbol="AAPL")
        forecast = asyncio.ensure_future(build_prediction_response(request, context=context))
        await asyncio.sleep(0.05)
        await build_quotes([("stock", "AAPL")], 30, context)
        await forecast

    run_in_context(work)
    assert len(downloads) == 1


def test_hanging_downloads_do_not_block_an_asset_that_is_cached(monkeypatch) -> None:
    release = threading.Event()
    known = market_series(random_walk())

    def download(symbol, **_):
        if symbol == "AAPL":
            return known
        release.wait(5)
        raise ServiceError(status_code=502, code="provider_unavailable", message="Down.")

    monkeypatch.setattr(FETCH_PRICES, download)
    monkeypatch.setattr(
        "backend.services.context.read_cached_prices",
        lambda symbol, *_: known if symbol == "AAPL" else None,
    )

    async def work(context):
        stuck = [
            asyncio.ensure_future(
                build_prediction_response(PredictRequest(symbol=f"SLOW{n}"), context=context)
            )
            for n in range(8)
        ]
        await asyncio.sleep(0.05)
        try:
            return await asyncio.wait_for(
                build_prediction_response(PredictRequest(symbol="AAPL"), context=context), 3
            )
        finally:
            release.set()
            await asyncio.gather(*stuck, return_exceptions=True)

    assert run_in_context(work).symbol == "AAPL"


# --- Logging ----------------------------------------------------------------


def test_start_and_completion_are_logged(monkeypatch, caplog) -> None:
    use_prices(monkeypatch)
    with caplog.at_level(logging.INFO, logger="stock_predictor.prediction"):
        predict()

    events = {getattr(record, "prediction_event", None): record for record in caplog.records}
    assert events["prediction.started"].prediction_engine_requested == "stat"
    completed = events["prediction.completed"]
    assert completed.prediction_engine_used == completed.prediction_forecast_source == "stat"
    assert completed.prediction_range_verdict in {"as_intended", "too_narrow", "too_wide"}
