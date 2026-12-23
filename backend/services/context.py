"""What a request needs to reach prices and calculations, and the one way to load a history."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from functools import partial
from typing import Final, TypeVar

from backend.config import Settings
from backend.errors import ServiceError
from backend.runtime import BlockingTaskRunner
from backend.services.cache import CacheBackend
from backend.services.market_data import (
    PROVIDER,
    fetch_close_prices,
    history_identity,
    read_cached_prices,
)
from backend.services.market_series import MarketSeries
from backend.services.metrics import Metrics
from backend.services.single_flight import SingleFlight
from backend.ticker_catalog import AssetType

logger = logging.getLogger("stock_predictor.provider")

T = TypeVar("T")

# Download threads that rows and past tests leave free, so that a forecast always finds one.
DOWNLOADS_KEPT_FREE: Final = 3

# How a lookup ended, for the metrics. Refusals are the provider doing its job.
PROVIDER_OUTCOMES: Final = {
    "insufficient_history": "refused",
    "market_data_timeout": "timeout",
    "no_recent_prices": "refused",
    "not_found": "not_found",
    "wrong_asset_type": "refused",
}


@dataclass(frozen=True, slots=True)
class ServiceContext:
    settings: Settings
    cache_backend: CacheBackend
    # Downloads can hang until they time out. Calculations and cache reads run in their own
    # pool, so a slow provider does not hold up assets whose prices are already here.
    provider_runner: BlockingTaskRunner
    compute_runner: BlockingTaskRunner
    single_flight: SingleFlight
    metrics: Metrics = field(default_factory=Metrics)


async def calculate(work: Callable[[], T], context: ServiceContext) -> T:
    """Run a calculation in a thread, for at most the time one request may take."""
    try:
        return await context.compute_runner.run(
            work, timeout_seconds=context.settings.blocking_task_timeout_seconds
        )
    except asyncio.TimeoutError as exc:
        raise ServiceError(
            status_code=504,
            code="forecast_timeout",
            message="Forecast calculation timed out.",
            retryable=True,
        ) from exc


def measured(
    provider: str,
    work: Callable[[], T],
    metrics: Metrics,
    judge: Callable[[T], str | None] = lambda _answer: "ok",
) -> T:
    """Do a lookup at a provider, and count and log how it ended.

    `judge` names the outcome of an answer, or gives None when no provider was asked. This runs in
    the thread that does the lookup, so the time spent waiting for a thread is left out.
    """
    started = time.perf_counter()
    outcome: str | None = "failed"
    try:
        answer = work()
        outcome = judge(answer)
        return answer
    except ServiceError as exc:
        outcome = PROVIDER_OUTCOMES.get(exc.code, "failed")
        raise
    finally:
        if outcome is not None:
            seconds = time.perf_counter() - started
            metrics.record_provider(provider, outcome, seconds)
            logger.log(
                logging.WARNING if outcome in ("failed", "timeout") else logging.INFO,
                "provider.lookup",
                extra={
                    "provider": provider,
                    "outcome": outcome,
                    "duration_ms": round(seconds * 1000),
                },
            )


async def load_history(
    symbol: str, asset_type: AssetType, context: ServiceContext, *, long: bool = False
) -> MarketSeries:
    """Prices from the cache or the provider. Requests for one asset share a single download.

    `long` is for work that asks for many assets at once. It leaves threads free for forecasts. It
    joins a forecast's download, but a forecast does not join one of these: that could still be
    waiting in the queue. The two then cost two downloads.
    """
    key: tuple[str, ...] = ("history", history_identity(symbol, asset_type))
    if long and not context.single_flight.is_running(key):
        # Under a name of its own: a forecast must not end up waiting in the queue of the rows.
        key = (*key, "long")

    async def load() -> MarketSeries:
        cached = await context.compute_runner.run_to_end(
            partial(read_cached_prices, symbol, asset_type, context.cache_backend)
        )
        if cached is not None:
            return cached
        download = partial(
            fetch_close_prices,
            symbol=symbol,
            asset_type=asset_type,
            cache_backend=context.cache_backend,
            settings=context.settings,
        )
        return await context.provider_runner.run_to_end(
            partial(measured, PROVIDER, download, context.metrics), long=long
        )

    try:
        # The limit is on the waiting. A download that hangs stays known, so the next request for
        # this asset joins it instead of occupying another thread.
        return await context.single_flight.run(
            key,
            load,
            timeout_seconds=context.settings.blocking_task_timeout_seconds,
        )
    except asyncio.TimeoutError as exc:
        raise ServiceError(
            status_code=504,
            code="market_data_timeout",
            message="Market data lookup timed out.",
            retryable=True,
        ) from exc
