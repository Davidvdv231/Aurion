from __future__ import annotations

import logging
import time
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from backend.config import Settings, get_settings
from backend.http_errors import install_error_handlers
from backend.logs import configure_logging
from backend.middleware import (
    RequestContextMiddleware,
    RequestGuardMiddleware,
    SecurityHeadersMiddleware,
)
from backend.response_policy import ResponsePolicy
from backend.routes import router as api_router
from backend.runtime import BlockingTaskRunner
from backend.services.cache import CacheBackend
from backend.services.context import DOWNLOADS_KEPT_FREE
from backend.services.metrics import Metrics
from backend.services.rate_limit import RateLimiter
from backend.services.single_flight import SingleFlight
from backend.startup_checks import check_settings

configure_logging()
logger = logging.getLogger("stock_predictor.app")

_BOOT_TIME = time.monotonic()
FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
DOCS_PATH = "/docs"
# Level 9, the default, takes four times as long on a forecast to save 5% of its size, and the
# event loop waits for it.
GZIP_LEVEL = 4


def _lifespan(settings: Settings) -> Callable[[FastAPI], AbstractAsyncContextManager[None]]:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        check_settings(settings)
        metrics = Metrics()
        app.state.settings = settings
        app.state.metrics = metrics
        app.state.boot_time = _BOOT_TIME
        app.state.cache_backend = CacheBackend(settings, metrics)
        app.state.rate_limiter = RateLimiter(settings, metrics)
        await run_in_threadpool(app.state.rate_limiter.check_backend)
        await run_in_threadpool(app.state.cache_backend.redis_ping)
        app.state.provider_runner = BlockingTaskRunner(
            max_workers=settings.executor_max_workers,
            kept_free=DOWNLOADS_KEPT_FREE,
            thread_name_prefix="aurion-provider",
        )
        app.state.compute_runner = BlockingTaskRunner(
            max_workers=settings.compute_max_workers,
            # For the range itself, which takes far less time than comparing similar periods.
            kept_free=1,
            thread_name_prefix="aurion-compute",
        )
        app.state.single_flight = SingleFlight(on_share=metrics.shared_requests.add)
        logger.info(
            "startup.complete", extra={"boot_ms": round((time.monotonic() - _BOOT_TIME) * 1000)}
        )
        try:
            yield
        finally:
            logger.info("shutdown.start")
            for runner in (app.state.provider_runner, app.state.compute_runner):
                runner.shutdown(wait=True, cancel_futures=True)
            app.state.cache_backend.close()
            app.state.rate_limiter.close()
            logger.info("shutdown.complete")

    return lifespan


def create_app() -> FastAPI:
    settings = get_settings()
    docs_path = None if settings.is_production else DOCS_PATH
    policy = ResponsePolicy(is_production=settings.is_production, docs_path=docs_path)
    app = FastAPI(
        title=settings.app_title,
        version=settings.version,
        lifespan=_lifespan(settings),
        docs_url=docs_path,
        redoc_url=None,
        openapi_url="/openapi.json" if docs_path else None,
    )
    # The last one added runs first.
    app.add_middleware(GZipMiddleware, minimum_size=500, compresslevel=GZIP_LEVEL)
    app.add_middleware(RequestGuardMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_allow_origins),
        allow_methods=["GET", "POST"],
        allow_headers=["*"],
        expose_headers=["X-Request-Id", "Retry-After"],
    )
    app.add_middleware(SecurityHeadersMiddleware, policy=policy)
    app.add_middleware(RequestContextMiddleware)
    install_error_handlers(app, settings, policy)

    app.include_router(api_router)
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
    return app


app = create_app()
