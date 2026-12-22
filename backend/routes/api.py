from __future__ import annotations

import asyncio
import secrets
import time
from datetime import datetime, timezone
from functools import partial

from fastapi import APIRouter, Header, Query
from fastapi import Request as FastAPIRequest
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from backend.config import Settings
from backend.errors import ServiceError
from backend.models import (
    EngineType,
    HealthResponse,
    PredictRequest,
    PredictResponse,
    QuotesResponse,
    RangeHistoryResponse,
    TickerItem,
    TickerSearchResponse,
    TopAssetsResponse,
    normalize_symbol,
)
from backend.runtime import BlockingTaskRunner
from backend.services.cache import CacheBackend
from backend.services.context import ServiceContext
from backend.services.discovery import resolve_top_assets
from backend.services.metrics import PredictionMetrics
from backend.services.prediction import build_prediction_response
from backend.services.quotes import build_quotes, build_range_history, parse_assets
from backend.services.rate_limit import RateLimiter
from backend.ticker_catalog import AssetType, search_tickers

router = APIRouter()


def _check_metrics_token(request: FastAPIRequest, authorization: str | None) -> None:
    """Reject metrics requests when METRICS_TOKEN is configured and not provided."""
    token = _settings(request).metrics_token
    if not token:
        if _settings(request).is_production:
            raise ServiceError(
                status_code=503,
                code="metrics_unconfigured",
                message="Operational endpoints require a configured metrics token.",
            )
        return
    expected = f"Bearer {token}"
    if not secrets.compare_digest((authorization or "").encode(), expected.encode()):
        raise ServiceError(
            status_code=403, code="forbidden", message="Invalid or missing metrics token."
        )


def _settings(request: FastAPIRequest) -> Settings:
    return request.app.state.settings


def _cache_backend(request: FastAPIRequest) -> CacheBackend:
    return request.app.state.cache_backend


def _rate_limiter(request: FastAPIRequest) -> RateLimiter:
    return request.app.state.rate_limiter


def _metrics(request: FastAPIRequest) -> PredictionMetrics:
    return request.app.state.metrics


def _compute_runner(request: FastAPIRequest) -> BlockingTaskRunner:
    return request.app.state.compute_runner


def _provider_runner(request: FastAPIRequest) -> BlockingTaskRunner:
    return request.app.state.provider_runner


def _context(request: FastAPIRequest) -> ServiceContext:
    return ServiceContext(
        settings=_settings(request),
        cache_backend=_cache_backend(request),
        provider_runner=_provider_runner(request),
        compute_runner=_compute_runner(request),
        single_flight=request.app.state.single_flight,
    )


async def _predict_impl(request: FastAPIRequest, payload: PredictRequest) -> PredictResponse:
    await run_in_threadpool(
        _rate_limiter(request).enforce_predict_limit, request=request, engine=payload.engine
    )
    response = await build_prediction_response(
        payload,
        context=_context(request),
        metrics=_metrics(request),
        request_id=getattr(request.state, "request_id", None),
    )
    # Store latest evaluation for the validation-summary endpoint
    request.app.state.latest_evaluation = {
        "symbol": response.symbol,
        "engine_used": response.engine_used,
        "evaluation": response.evaluation.model_dump(),
        "generated_at": response.generated_at,
    }
    return response


@router.get("/api/health", response_model=HealthResponse)
def health(request: FastAPIRequest) -> HealthResponse:
    cache = _cache_backend(request)
    uptime = int(time.monotonic() - request.app.state.boot_time)

    return HealthResponse(
        status="ok",
        timestamp=datetime.now(timezone.utc).isoformat(),
        redis=cache.redis_ping(),
        cache_size=cache.memory_size,
        uptime_seconds=uptime,
    )


@router.get("/api/health/ready")
async def health_ready(request: FastAPIRequest) -> JSONResponse:
    """Readiness probe that verifies live dependencies, not just library imports.

    Checks:
      * Redis connectivity (when configured) — required in production.
      * Blocking task executor can accept and complete a trivial call under
        the configured readiness budget. This catches a saturated thread pool
        or a dead event-loop/semaphore binding before traffic is routed.

    Returns 200 only when every required check passes. 503 otherwise — K8s
    will stop routing traffic, which is the correct behavior when we are
    structurally unable to serve predictions.
    """
    checks: dict[str, str] = {}
    ready = True

    settings = _settings(request)
    cache = _cache_backend(request)

    # --- Redis check ---
    try:
        redis_status = await asyncio.wait_for(run_in_threadpool(cache.redis_ping), timeout=2.0)
    except Exception:
        redis_status = "unavailable"
    checks["redis"] = redis_status
    # In production Redis is mandatory; in dev "not_configured" is acceptable.
    if redis_status == "unavailable":
        ready = False
    if settings.is_production and redis_status != "connected":
        ready = False

    # --- Blocking executor check ---
    # Submit a trivial callable with a tight timeout. If the pool is wedged or
    # the per-loop semaphore is mis-bound, the timeout fires and readiness fails.
    try:
        runner = _compute_runner(request)
        await runner.run(lambda: True, timeout_seconds=2.0)
        checks["executor"] = "available"
    except asyncio.TimeoutError:
        checks["executor"] = "timeout"
        ready = False
    except Exception:
        checks["executor"] = "unavailable"
        ready = False

    status_code = 200 if ready else 503
    return JSONResponse(
        status_code=status_code,
        content={
            "ready": ready,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "checks": checks,
        },
    )


@router.get("/api/metrics")
def metrics(request: FastAPIRequest, authorization: str | None = Header(None)) -> dict:
    _check_metrics_token(request, authorization)
    return _metrics(request).snapshot()


@router.get("/api/metrics/prometheus")
def metrics_prometheus(
    request: FastAPIRequest, authorization: str | None = Header(None)
) -> PlainTextResponse:
    _check_metrics_token(request, authorization)
    cache = _cache_backend(request)
    uptime = int(time.monotonic() - request.app.state.boot_time)
    body = _metrics(request).prometheus_exposition(
        uptime_seconds=uptime,
        cache_size=cache.memory_size,
    )
    return PlainTextResponse(content=body, media_type="text/plain; charset=utf-8")


@router.get("/api/tickers", response_model=TickerSearchResponse)
def ticker_search(
    request: FastAPIRequest,
    query: str = Query("", max_length=30, description="Search text, e.g. K, KB, BTC"),
    limit: int = Query(20, ge=1, le=50),
    asset_type: AssetType = Query("stock", description="stock or crypto"),
) -> TickerSearchResponse:
    _rate_limiter(request).enforce_search_limit(request=request)
    tickers = [
        TickerItem.model_validate(item)
        for item in search_tickers(query=query, limit=limit, asset_type=asset_type)
    ]
    return TickerSearchResponse(
        query=query,
        asset_type=asset_type,
        tickers=tickers,
    )


@router.get("/api/top-assets", response_model=TopAssetsResponse)
@router.get("/api/top-stocks", response_model=TopAssetsResponse, include_in_schema=False)
async def top_assets(
    request: FastAPIRequest,
    limit: int = Query(10, ge=5, le=25),
    asset_type: AssetType = Query("stock", description="stock or crypto"),
) -> TopAssetsResponse:
    await run_in_threadpool(_rate_limiter(request).enforce_search_limit, request=request)
    try:
        items, source = await _provider_runner(request).run(
            partial(
                resolve_top_assets,
                limit=limit,
                asset_type=asset_type,
                cache_backend=_cache_backend(request),
                settings=_settings(request),
            ),
            timeout_seconds=_settings(request).top_assets_timeout_seconds,
        )
    except asyncio.TimeoutError as exc:
        raise ServiceError(
            status_code=504,
            code="top_assets_timeout",
            message="Top assets lookup timed out.",
            retryable=True,
        ) from exc
    typed_items = [TickerItem.model_validate(item) for item in items]
    return TopAssetsResponse(
        generated_at=datetime.now(timezone.utc).isoformat(),
        asset_type=asset_type,
        source=source,
        items=typed_items,
    )


@router.get("/api/predict", response_model=PredictResponse, include_in_schema=False)
async def predict_get(
    request: FastAPIRequest,
    symbol: str = Query(
        ..., min_length=1, max_length=20, description="Ticker symbol, e.g. AAPL or BTC"
    ),
    horizon: int = Query(30, ge=7, le=45, description="Days to forecast"),
    engine: EngineType = Query("stat", description="Prediction engine"),
    asset_type: AssetType = Query("stock", description="stock or crypto"),
    display_currency: str = Query("USD", description="Currency for displayed prices"),
) -> PredictResponse:
    try:
        payload = PredictRequest(
            symbol=symbol,
            horizon=horizon,
            engine=engine,
            asset_type=asset_type,
            display_currency=display_currency,
        )
    except ValidationError as exc:
        issues = [{**issue, "loc": ("query", *issue["loc"])} for issue in exc.errors()]
        raise RequestValidationError(issues) from exc
    return await _predict_impl(request, payload)


@router.post("/api/predict", response_model=PredictResponse)
async def predict_post(request: FastAPIRequest, payload: PredictRequest) -> PredictResponse:
    return await _predict_impl(request, payload)


def _query_error(name: str, value: str, problem: ValueError) -> RequestValidationError:
    return RequestValidationError(
        [{"type": "value_error", "loc": ("query", name), "msg": str(problem), "input": value}]
    )


@router.get("/api/quotes", response_model=QuotesResponse)
async def quotes(
    request: FastAPIRequest,
    symbols: str = Query(
        ..., min_length=1, max_length=400, description="E.g. stock:AAPL,crypto:BTC-USD; at most 12"
    ),
    horizon: int = Query(30, ge=7, le=45, description="Days ahead for the range"),
) -> QuotesResponse:
    """Last price, recent change, range and its record for several assets."""
    try:
        assets = parse_assets(symbols)
    except ValueError as exc:
        raise _query_error("symbols", symbols, exc) from exc
    await run_in_threadpool(_rate_limiter(request).enforce_quotes_limit, request=request)
    return await build_quotes(assets, horizon, _context(request))


@router.get("/api/range-history", response_model=RangeHistoryResponse)
async def range_history(
    request: FastAPIRequest,
    symbol: str = Query(..., min_length=1, max_length=20, description="E.g. AAPL or BTC"),
    asset_type: AssetType = Query("stock", description="stock or crypto"),
    horizon: int = Query(30, ge=7, le=45, description="Days ahead"),
) -> RangeHistoryResponse:
    """Every past test of the range on one asset."""
    try:
        ticker = normalize_symbol(symbol)
    except ValueError as exc:
        raise _query_error("symbol", symbol, exc) from exc
    await run_in_threadpool(_rate_limiter(request).enforce_quotes_limit, request=request)
    return await build_range_history(ticker, asset_type, horizon, _context(request))


@router.get("/api/validation-summary")
def validation_summary(request: FastAPIRequest, authorization: str | None = Header(None)) -> dict:
    """Return configured ML quality-gate thresholds and the latest prediction evaluation."""
    _check_metrics_token(request, authorization)
    settings = _settings(request)
    latest = getattr(request.app.state, "latest_evaluation", None)
    return {
        "quality_gates": {
            "ml_min_validation_windows": settings.ml_min_validation_windows,
            "ml_min_directional_accuracy": settings.ml_min_directional_accuracy,
            "ml_max_mape_vs_baseline": settings.ml_max_mape_vs_baseline,
        },
        "latest_evaluation": latest,
    }
