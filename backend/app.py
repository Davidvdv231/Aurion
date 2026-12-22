from __future__ import annotations

import json
import logging
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response

from backend.config import get_settings
from backend.errors import ApiErrorPayload, ErrorEnvelope, ServiceError
from backend.middleware import RequestIdMiddleware
from backend.routes import router as api_router
from backend.runtime import BlockingTaskRunner
from backend.services.cache import CacheBackend
from backend.services.metrics import PredictionMetrics
from backend.services.rate_limit import RateLimiter
from backend.services.single_flight import SingleFlight


class _JsonFormatter(logging.Formatter):
    """Emit one JSON object per log line for structured log aggregation."""

    def format(self, record: logging.LogRecord) -> str:
        entry: dict = {
            "ts": self.formatTime(record, self.datefmt),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        for key, value in record.__dict__.items():
            if key.startswith("prediction_") or key in {
                "request_id",
                "app_env",
                "is_production",
                "redis_configured",
                "rate_limit_fail_open",
                "executor_workers",
                "boot_ms",
                "detail",
                "ml_min_validation_windows",
                "ml_min_directional_accuracy",
                "ml_max_mape_vs_baseline",
                "from",
                "to",
                "rate",
                "source",
            }:
                entry[key] = value
        if record.exc_info and record.exc_info[0] is not None:
            entry["exc"] = self.formatException(record.exc_info)
        return json.dumps(entry, default=str)


_handler = logging.StreamHandler()
_handler.setFormatter(_JsonFormatter())
logging.basicConfig(level=logging.INFO, handlers=[_handler])
logger = logging.getLogger("stock_predictor.app")

_BOOT_TIME = time.monotonic()
MAX_REQUEST_BODY_BYTES = 1_048_576
FRONTEND_SHELL_ASSETS = {
    "/",
    "/index.html",
    "/app.js",
    "/styles.css",
    "/manifest.webmanifest",
    "/sw.js",
}


# Template/placeholder values that must be overridden before production boot.
_TEMPLATE_CORS_ORIGINS = frozenset(
    {
        "https://your-domain.example",
        "http://your-domain.example",
        "https://aurion.example.com",
        "http://aurion.example.com",
    }
)
_TEMPLATE_METRICS_TOKENS = frozenset({"replace-me", "changeme", "change-me", "example-token"})


def _validate_environment(settings) -> None:
    """Log environment configuration status at startup and fail-fast on unsafe production config."""
    _logger = logging.getLogger("stock_predictor.app")
    _logger.info(
        "environment.config",
        extra={
            "app_env": settings.app_env,
            "is_production": settings.is_production,
            "redis_configured": bool(settings.redis_url),
            "rate_limit_fail_open": settings.rate_limit_fail_open,
            "executor_workers": settings.executor_max_workers,
        },
    )
    if settings.is_production and not settings.redis_url:
        _logger.error(
            "production.redis_required",
            extra={"detail": "REDIS_URL is required in production"},
        )
    # --- Production-specific warnings and hard failures ---
    if settings.is_production:
        if "*" in settings.cors_allow_origins:
            _logger.warning(
                "production.cors_wildcard",
                extra={
                    "detail": "CORS allows wildcard origins in production — restrict to explicit domains"
                },
            )
        # Fail-fast: unreplaced deploy-time templates must not reach production.
        template_origins = [
            origin
            for origin in settings.cors_allow_origins
            if origin.lower().rstrip("/") in _TEMPLATE_CORS_ORIGINS
        ]
        if template_origins:
            raise RuntimeError(
                "Production refuses to start with unreplaced CORS template origins: "
                + ", ".join(template_origins)
                + ". Set CORS_ALLOW_ORIGINS to your real deploy domain(s)."
            )
        if settings.metrics_token and settings.metrics_token.lower() in _TEMPLATE_METRICS_TOKENS:
            raise RuntimeError(
                "Production refuses to start with a placeholder METRICS_TOKEN "
                f"({settings.metrics_token!r}). Generate a real secret."
            )
        if MAX_REQUEST_BODY_BYTES > 5 * 1024 * 1024:
            _logger.warning(
                "production.request_size_limit",
                extra={
                    "detail": (
                        f"Request size limit is {MAX_REQUEST_BODY_BYTES} bytes "
                        f"(>{5 * 1024 * 1024} bytes) — consider lowering for production"
                    )
                },
            )

    # --- Log quality gate thresholds ---
    _logger.info(
        "quality_gate.thresholds",
        extra={
            "ml_min_validation_windows": settings.ml_min_validation_windows,
            "ml_min_directional_accuracy": settings.ml_min_directional_accuracy,
            "ml_max_mape_vs_baseline": settings.ml_max_mape_vs_baseline,
        },
    )


def _normalized_validation_issues(exc: RequestValidationError) -> list[dict]:
    issues: list[dict] = []
    for issue in exc.errors():
        normalized = dict(issue)
        # Do not echo arbitrary bodies (or NaN values) into error responses.
        normalized.pop("input", None)
        context = normalized.get("ctx")
        if isinstance(context, dict):
            normalized["ctx"] = {
                key: str(value) if isinstance(value, Exception) else value
                for key, value in context.items()
            }
        issues.append(normalized)
    return issues


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        response = await call_next(request)
        return self.apply_headers(request, response)

    @staticmethod
    def apply_headers(request: Request, response: Response) -> Response:
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-XSS-Protection"] = "1; mode=block"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "script-src 'self'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; "
            "img-src 'self' data:; "
            "connect-src 'self'; "
            "frame-ancestors 'none'"
        )

        path = request.url.path
        if path.startswith("/vendor/") or path.startswith("/icons/"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        elif path in FRONTEND_SHELL_ASSETS:
            # The app shell uses stable filenames, so long-lived caching can pin a broken bundle.
            response.headers["Cache-Control"] = "no-cache"
        elif path.endswith((".css", ".js", ".webmanifest")):
            if request.app.state.settings.is_production:
                response.headers["Cache-Control"] = (
                    "public, max-age=3600, stale-while-revalidate=86400"
                )
            else:
                response.headers["Cache-Control"] = "no-cache"
        elif path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"

        return response


def _payload_too_large_response(max_body_bytes: int) -> JSONResponse:
    limit_kb = max_body_bytes // 1024
    return JSONResponse(
        status_code=413,
        content={
            "error": {
                "code": "payload_too_large",
                "message": f"Request body exceeds {limit_kb}KB limit.",
                "retryable": False,
            }
        },
    )


class RequestSizeLimitMiddleware:
    def __init__(self, app, max_body_bytes: int = MAX_REQUEST_BODY_BYTES) -> None:
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get("headers") or [])
        content_length_raw = headers.get(b"content-length")
        if content_length_raw is not None:
            try:
                if int(content_length_raw.decode("latin-1")) > self.max_body_bytes:
                    response = _payload_too_large_response(self.max_body_bytes)
                    await response(scope, receive, send)
                    return
            except ValueError:
                pass

        # Buffer the request once so size checks do not depend on downstream body consumption.
        total_bytes = 0
        buffered_messages: list[dict] = []
        while True:
            message = await receive()
            buffered_messages.append(message)
            if message["type"] == "http.request":
                total_bytes += len(message.get("body", b"") or b"")
                if total_bytes > self.max_body_bytes:
                    response = _payload_too_large_response(self.max_body_bytes)
                    await response(scope, receive, send)
                    return
                if not message.get("more_body", False):
                    break
            else:
                break

        buffered_iter = iter(buffered_messages)

        async def buffered_receive():
            try:
                return next(buffered_iter)
            except StopIteration:
                # ASGI: once the body is drained, receive() must block until http.disconnect.
                return await receive()

        await self.app(scope, buffered_receive, send)


def create_app() -> FastAPI:
    settings = get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.settings = settings
        _validate_environment(settings)
        app.state.cache_backend = CacheBackend(settings)
        app.state.rate_limiter = RateLimiter(settings)
        app.state.metrics = PredictionMetrics()
        app.state.boot_time = _BOOT_TIME
        app.state.provider_runner = BlockingTaskRunner(
            max_workers=settings.executor_max_workers, thread_name_prefix="aurion-provider"
        )
        app.state.compute_runner = BlockingTaskRunner(
            max_workers=settings.executor_max_workers, thread_name_prefix="aurion-compute"
        )
        app.state.single_flight = SingleFlight()
        logger.info(
            "startup.complete", extra={"boot_ms": round((time.monotonic() - _BOOT_TIME) * 1000)}
        )
        try:
            yield
        finally:
            logger.info("shutdown.start")
            for runner in (app.state.provider_runner, app.state.compute_runner):
                runner.shutdown(wait=True, cancel_futures=True)
            cache: CacheBackend | None = getattr(app.state, "cache_backend", None)
            if cache is not None:
                await cache.close()
            app.state.rate_limiter.close()
            logger.info("shutdown.complete")

    app = FastAPI(title=settings.app_title, version=settings.version, lifespan=lifespan)
    app.add_middleware(GZipMiddleware, minimum_size=500)
    app.add_middleware(RequestSizeLimitMiddleware, max_body_bytes=MAX_REQUEST_BODY_BYTES)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_allow_origins),
        allow_methods=["GET", "POST"],
        allow_headers=["*"],
        expose_headers=["X-Request-Id", "Retry-After"],
    )
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(RequestIdMiddleware)

    @app.exception_handler(ServiceError)
    async def handle_service_error(request: Request, exc: ServiceError) -> JSONResponse:
        if exc.code == "rate_limited":
            metrics: PredictionMetrics | None = getattr(request.app.state, "metrics", None)
            if metrics is not None:
                metrics.record_rate_limit()
        envelope = exc.to_envelope()
        return JSONResponse(
            status_code=exc.status_code,
            content=jsonable_encoder(envelope),
            headers={"Retry-After": str(settings.rate_limit_window_seconds)}
            if exc.code == "rate_limited"
            else None,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        envelope = ErrorEnvelope(
            error=ApiErrorPayload(
                code="invalid_request",
                message="Invalid request payload.",
                details={"issues": _normalized_validation_issues(exc)},
            ),
        )
        return JSONResponse(status_code=422, content=jsonable_encoder(envelope))

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        request_id = getattr(request.state, "request_id", None)
        logger.exception(
            "Unhandled application error",
            exc_info=exc,
            extra={"request_id": request_id or "unknown"},
        )
        envelope = ErrorEnvelope(
            error=ApiErrorPayload(
                code="internal_error",
                message="Internal server error.",
                retryable=False,
                details={"request_id": request_id} if request_id else None,
            ),
        )
        response = JSONResponse(status_code=500, content=jsonable_encoder(envelope))
        if request_id:
            response.headers["X-Request-Id"] = request_id
        # ServerErrorMiddleware sits outside user middleware, so 500 responses
        # must receive the same cache/security/CORS policy explicitly.
        origin = request.headers.get("origin")
        if origin and (origin in settings.cors_allow_origins or "*" in settings.cors_allow_origins):
            response.headers["Access-Control-Allow-Origin"] = (
                "*" if "*" in settings.cors_allow_origins else origin
            )
            response.headers["Access-Control-Expose-Headers"] = "X-Request-Id, Retry-After"
            if "*" not in settings.cors_allow_origins:
                response.headers["Vary"] = "Origin"
        SecurityHeadersMiddleware.apply_headers(request, response)
        return response

    app.include_router(api_router)

    frontend_dir = Path(__file__).resolve().parent.parent / "frontend"
    app.mount("/", StaticFiles(directory=frontend_dir, html=True), name="frontend")
    return app


app = create_app()
