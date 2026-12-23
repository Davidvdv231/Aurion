"""Answer a forecast request: prices, range, midpoint, tests, currency."""

from __future__ import annotations

import asyncio
import logging
import math
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import partial

from backend.errors import ServiceError
from backend.ml.model import NotEnoughHistory
from backend.ml.service import SimilarPeriodsAnalysis
from backend.models import (
    NATIVE_CURRENCY,
    EngineUsed,
    ForecastPoint,
    HistoryPoint,
    MarketConditions,
    PredictionExplanation,
    PredictionSource,
    PredictRequest,
    PredictResponse,
    PredictStats,
)
from backend.services.assessment import (
    Degradation,
    check_similar_periods,
    compare_midpoints,
    evaluate,
    first_failure,
    summarize,
    too_little_history,
)
from backend.services.conditions import measure_conditions
from backend.services.context import ServiceContext, calculate, load_history, measured
from backend.services.currency_view import in_currency, without_conversion
from backend.services.explanation import describe_drivers, describe_similar_periods
from backend.services.market_data import normalize_symbol_input
from backend.services.market_series import MarketSeries
from backend.services.range_forecast import (
    RangeBacktest,
    RangeForecast,
    backtest_range,
    forecast_range,
    score_forecasts,
)
from backend.services.trading_calendar import exchange_for, next_sessions
from backend.ticker_catalog import AssetType

logger = logging.getLogger("stock_predictor.prediction")

DISCLAIMER = (
    "An estimate from past prices, not financial advice. Past prices do not guarantee future ones."
)
MODEL_NAMES: dict[EngineUsed, str] = {
    "stat": "Volatility range",
    "stat_fallback": "Volatility range",
    "ml": "Volatility range around similar periods",
}
ENGINE_NOTES: dict[EngineUsed, str] = {
    "stat": (
        "The midpoint is the last price. The range follows how much this asset has moved, lately "
        "and over all the prices used."
    ),
    "ml": (
        "The midpoint follows what came after similar periods in this asset's past. "
        "The range around it follows how much the asset has moved."
    ),
}
TIMED_OUT = Degradation(
    "ml_engine_timeout",
    "Comparing similar periods took too long, so the midpoint is the last price.",
)
UNAVAILABLE = Degradation(
    "ml_engine_unavailable",
    "Similar periods could not be compared, so the midpoint is the last price.",
)


@dataclass(frozen=True, slots=True)
class _RangeResult:
    forecast: RangeForecast
    past: RangeBacktest | None
    conditions: MarketConditions | None


@dataclass(frozen=True, slots=True)
class _SimilarResult:
    """The similar-periods midpoint, its forecast, and both midpoints scored on the same days."""

    analysis: SimilarPeriodsAnalysis
    forecast: RangeForecast
    past: RangeBacktest | None
    last_price_past: RangeBacktest | None


def _log_event(
    level: int,
    event: str,
    *,
    request_id: str | None,
    exc_info: BaseException | None = None,
    **fields: object,
) -> None:
    present = {key: value for key, value in fields.items() if value is not None}
    details = " ".join(f"{key}={present[key]}" for key in sorted(present))
    logger.log(
        level,
        f"{event} {details}".rstrip(),
        exc_info=exc_info,
        extra={
            "prediction_event": event,
            "request_id": request_id or "unknown",
            **{f"prediction_{key}": value for key, value in present.items()},
        },
    )


def _elapsed_ms(started: float) -> float:
    return round((time.perf_counter() - started) * 1000, 1)


def _compute_range(series: MarketSeries, horizon: int, asset_type: AssetType) -> _RangeResult:
    prices = series.close.to_numpy(dtype=float)
    conditions = measure_conditions(series.close)
    return _RangeResult(
        forecast=forecast_range(prices, horizon, asset_type),
        past=backtest_range(prices, horizon, asset_type),
        conditions=MarketConditions(
            state=conditions.state,
            daily_move_pct=conditions.daily_move_pct,
            percentile=conditions.percentile,
            compared_days=conditions.compared_days,
        )
        if conditions
        else None,
    )


def _compute_similar(series: MarketSeries, horizon: int, asset_type: AssetType) -> _SimilarResult:
    # Looked up at call time so tests can replace the model.
    from backend.ml.service import analyse_similar_periods

    prices = series.close.to_numpy(dtype=float)
    analysis = analyse_similar_periods(series.close, series.ohlcv, horizon)
    past = analysis.past
    return _SimilarResult(
        analysis=analysis,
        forecast=forecast_range(prices, horizon, asset_type, analysis.now.center),
        past=score_forecasts(prices, horizon, asset_type, past.origins, past.centers)
        if past
        else None,
        last_price_past=score_forecasts(prices, horizon, asset_type, past.origins)
        if past
        else None,
    )


async def _run_range(
    series: MarketSeries, payload: PredictRequest, context: ServiceContext
) -> _RangeResult:
    try:
        return await calculate(
            partial(_compute_range, series, payload.horizon, payload.asset_type), context
        )
    except ValueError as exc:
        raise ServiceError(
            status_code=502,
            code="invalid_market_data",
            message="Market data contains unusable prices.",
            retryable=True,
        ) from exc


async def _run_similar(
    series: MarketSeries,
    payload: PredictRequest,
    context: ServiceContext,
    request_id: str | None,
) -> _SimilarResult | Degradation:
    """The similar periods, or why there are none. The range never depends on them."""

    async def compare() -> _SimilarResult:
        return await context.compute_runner.run_to_end(
            partial(_compute_similar, series, payload.horizon, payload.asset_type), long=True
        )

    key = ("similar", payload.asset_type, series.resolved_symbol, series.as_of, payload.horizon)
    failure: Degradation
    error: BaseException
    try:
        return await context.single_flight.run(
            key, compare, timeout_seconds=context.settings.blocking_task_timeout_seconds
        )
    except asyncio.TimeoutError as exc:
        failure, error, level = TIMED_OUT, exc, logging.WARNING
    except NotEnoughHistory as exc:
        failure, error, level = too_little_history(), exc, logging.INFO
    except Exception as exc:
        failure, error, level = UNAVAILABLE, exc, logging.ERROR
    _log_event(
        level,
        "prediction.similar_periods_failed",
        request_id=request_id,
        exc_info=error if level == logging.ERROR else None,
        symbol=series.resolved_symbol,
        degradation_code=failure.code,
        error=str(error) or type(error).__name__,
    )
    return failure


def _forecast_points(
    forecast: RangeForecast, series: MarketSeries, asset_type: AssetType
) -> list[ForecastPoint]:
    days = next_sessions(
        series.as_of,
        len(forecast.center),
        asset_type,
        exchange_for(series.resolved_symbol, asset_type),
    )
    (lower_50, upper_50), (lower, upper), (lower_95, upper_95) = (
        forecast.ranges[level] for level in (50, 80, 95)
    )
    return [
        ForecastPoint(
            date=day.date().isoformat(),
            predicted=float(forecast.center[step]),
            lower=float(lower[step]),
            upper=float(upper[step]),
            lower_50=float(lower_50[step]),
            upper_50=float(upper_50[step]),
            lower_95=float(lower_95[step]),
            upper_95=float(upper_95[step]),
        )
        for step, day in enumerate(days)
    ]


def _assemble(
    payload: PredictRequest,
    series: MarketSeries,
    range_result: _RangeResult,
    similar: _SimilarResult | Degradation,
    context: ServiceContext,
) -> PredictResponse:
    """The full response in the currency the asset trades in."""
    found = similar if isinstance(similar, _SimilarResult) else None
    checks = (
        check_similar_periods(found.past, found.last_price_past, context.settings) if found else []
    )
    degradation: Degradation | None = None
    if payload.engine == "ml":
        degradation = similar if isinstance(similar, Degradation) else first_failure(checks)

    engine_used: EngineUsed = "stat"
    forecast, evaluation = range_result.forecast, evaluate(range_result.past, range_result.past)
    if degradation is not None:
        engine_used = "stat_fallback"
    elif payload.engine == "ml" and found is not None:
        engine_used = "ml"
        forecast, evaluation = found.forecast, evaluate(found.past, found.last_price_past)

    points = _forecast_points(forecast, series, payload.asset_type)
    last_close = float(series.close.iloc[-1])
    exchange = exchange_for(series.resolved_symbol, payload.asset_type)
    currency = series.currency.upper()
    message = degradation.message if degradation else None
    return PredictResponse(
        symbol=series.resolved_symbol,
        requested_symbol=normalize_symbol_input(payload.symbol),
        name=series.name,
        exchange=exchange.name if exchange else None,
        asset_type=payload.asset_type,
        currency=currency,
        native_currency=currency,
        display_currency=currency,
        generated_at=datetime.now(timezone.utc).isoformat(),
        horizon_days=payload.horizon,
        engine_requested=payload.engine,
        engine_used=engine_used,
        model_name=MODEL_NAMES[engine_used],
        engine_note=message or ENGINE_NOTES[engine_used],
        source=PredictionSource(
            market_data=series.source,
            forecast="ml_analog" if engine_used == "ml" else engine_used,
            analysis="similar_periods" if found else None,
            as_of=series.as_of.isoformat(),
            quoted_as=series.quoted_as if series.quoted_as != currency else None,
            data_quality=series.data_quality,
            data_warnings=list(series.data_warnings),
            stale=series.stale,
        ),
        degraded=degradation is not None,
        degradation_code=degradation.code if degradation else None,
        degradation_message=message,
        degradation_reason=message,
        history=[
            HistoryPoint(date=day.date().isoformat(), close=float(price))
            for day, price in series.close.items()
        ],
        forecast=points,
        stats=PredictStats(
            last_close=last_close,
            daily_volatility_pct=round(range_result.forecast.volatility.sigma * 100, 2),
        ),
        summary=summarize(points, last_close),
        evaluation=evaluation,
        comparison=compare_midpoints(
            found.past, found.last_price_past, similar_served=engine_used == "ml"
        )
        if found
        else [],
        checks=checks,
        explanation=PredictionExplanation(
            drivers=describe_drivers(range_result.forecast.volatility),
            similar=describe_similar_periods(
                found.analysis.now, series.close.index, payload.horizon, payload.asset_type
            )
            if found
            else None,
        ),
        conditions=range_result.conditions,
        disclaimer=DISCLAIMER,
    )


async def _forecast(
    payload: PredictRequest,
    series: MarketSeries,
    context: ServiceContext,
    request_id: str | None,
) -> PredictResponse:
    """The forecast in the currency the asset trades in. Identical requests share the work."""

    async def work() -> PredictResponse:
        range_result = await _run_range(series, payload, context)
        similar = await _run_similar(series, payload, context, request_id)
        return await calculate(
            partial(_assemble, payload, series, range_result, similar, context), context
        )

    key = (
        "forecast",
        payload.asset_type,
        normalize_symbol_input(payload.symbol),
        series.resolved_symbol,
        series.source,
        series.as_of,
        payload.horizon,
        payload.engine,
    )
    return await context.single_flight.run(key, work)


async def _exchange_rate(source: str, target: str, context: ServiceContext) -> float | None:
    # Looked up at call time so tests can replace the provider call.
    from backend.services.exchange_rates import remembered_rate, try_get_exchange_rate

    known = remembered_rate(source, target)
    if known is not None:
        return known.rate
    look_up = partial(
        measured,
        "yfinance_exchange_rate",
        partial(try_get_exchange_rate, source, target),
        context.metrics,
        lambda rate: "ok" if rate else "failed",
    )
    try:
        return await context.single_flight.run(
            ("exchange_rate", source, target),
            lambda: context.provider_runner.run_to_end(look_up),
            timeout_seconds=context.settings.blocking_task_timeout_seconds,
        )
    except Exception:
        logger.warning("Currency conversion unavailable", exc_info=True)
        return None


async def _show_in(
    response: PredictResponse, wanted: str, context: ServiceContext
) -> PredictResponse:
    if wanted in (NATIVE_CURRENCY, response.native_currency):
        return response
    rate = await _exchange_rate(response.native_currency, wanted, context)
    if rate is None or not math.isfinite(rate) or rate <= 0:
        return without_conversion(response, wanted)
    return in_currency(response, wanted, rate)


async def build_prediction_response(
    payload: PredictRequest,
    *,
    context: ServiceContext,
    request_id: str | None = None,
) -> PredictResponse:
    started = time.perf_counter()
    ticker = normalize_symbol_input(payload.symbol)
    _log_event(
        logging.INFO,
        "prediction.started",
        request_id=request_id,
        requested_symbol=ticker,
        asset_type=payload.asset_type,
        engine_requested=payload.engine,
        horizon_days=payload.horizon,
    )

    series = await load_history(ticker, payload.asset_type, context)
    market_data_ms = _elapsed_ms(started)

    model_started = time.perf_counter()
    native = await _forecast(payload, series, context, request_id)
    model_ms = _elapsed_ms(model_started)

    response = await _show_in(native, payload.display_currency, context)
    total_ms = _elapsed_ms(started)
    _log_event(
        logging.WARNING if response.degraded else logging.INFO,
        "prediction.completed",
        request_id=request_id,
        symbol=response.symbol,
        asset_type=response.asset_type,
        engine_requested=response.engine_requested,
        engine_used=response.engine_used,
        degraded=response.degraded,
        degradation_code=response.degradation_code,
        market_data_source=response.source.market_data,
        forecast_source=response.source.forecast,
        analysis_source=response.source.analysis,
        data_quality=response.source.data_quality,
        stale=response.source.stale,
        range_held=response.evaluation.range_held,
        range_verdict=response.evaluation.range_verdict,
        independent_windows=response.evaluation.independent_windows,
        market_data_ms=market_data_ms,
        model_ms=model_ms,
        total_ms=total_ms,
    )
    context.metrics.record_prediction(
        engine_requested=response.engine_requested,
        engine_used=response.engine_used,
        total_ms=total_ms,
        degraded=response.degraded,
        degradation_code=response.degradation_code,
    )
    return response
