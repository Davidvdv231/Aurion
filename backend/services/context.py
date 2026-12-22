"""What a request needs to reach prices and calculations, and the one way to load a history."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from functools import partial

from backend.config import Settings
from backend.errors import ServiceError
from backend.runtime import BlockingTaskRunner
from backend.services.cache import CacheBackend
from backend.services.market_data import (
    fetch_close_prices,
    history_identity,
    read_cached_prices,
)
from backend.services.market_series import MarketSeries
from backend.services.single_flight import SingleFlight
from backend.ticker_catalog import AssetType


@dataclass(frozen=True, slots=True)
class ServiceContext:
    settings: Settings
    cache_backend: CacheBackend
    # Downloads can hang until they time out. Calculations and cache reads run in their own
    # pool, so a slow provider does not hold up assets whose prices are already here.
    provider_runner: BlockingTaskRunner
    compute_runner: BlockingTaskRunner
    single_flight: SingleFlight


async def load_history(symbol: str, asset_type: AssetType, context: ServiceContext) -> MarketSeries:
    """Prices from the cache or the provider. Requests for one asset share a single download."""
    timeout = context.settings.blocking_task_timeout_seconds

    async def load() -> MarketSeries:
        cached = await context.compute_runner.run(
            partial(read_cached_prices, symbol, asset_type, context.cache_backend),
            timeout_seconds=timeout,
        )
        if cached is not None:
            return cached
        return await context.provider_runner.run(
            partial(
                fetch_close_prices,
                symbol=symbol,
                asset_type=asset_type,
                cache_backend=context.cache_backend,
                settings=context.settings,
            ),
            timeout_seconds=timeout,
        )

    try:
        return await context.single_flight.run(
            ("history", history_identity(symbol, asset_type)), load
        )
    except asyncio.TimeoutError as exc:
        raise ServiceError(
            status_code=504,
            code="market_data_timeout",
            message="Market data lookup timed out.",
            retryable=True,
        ) from exc
