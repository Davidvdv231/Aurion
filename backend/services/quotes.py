"""Short answers built from the same history and range: market rows and the range's past tests."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Sequence
from datetime import datetime, timezone
from functools import partial
from typing import Final, get_args

import numpy as np

from backend.errors import ServiceError
from backend.models import (
    MarketConditions,
    Quote,
    QuoteFailure,
    QuoteRange,
    QuotesResponse,
    RangeHistoryResponse,
    normalize_symbol,
)
from backend.services.assessment import judge_range
from backend.services.conditions import measure_conditions
from backend.services.context import ServiceContext, calculate, load_history
from backend.services.market_series import MarketSeries
from backend.services.range_forecast import backtest_range, forecast_range
from backend.services.trading_calendar import exchange_for, next_sessions
from backend.ticker_catalog import AssetType

logger = logging.getLogger("stock_predictor.quotes")

MAX_QUOTES: Final = 12
SPARK_DAYS: Final = 60
MONTH_DAYS: Final = 30

Asset = tuple[AssetType, str]


def parse_assets(raw: str) -> list[Asset]:
    """Read "stock:AAPL,crypto:BTC-USD". ValueError when it is empty, too long or malformed."""
    assets: list[Asset] = []
    for part in (item.strip() for item in raw.split(",")):
        kind, separator, symbol = part.partition(":")
        asset_type = next((known for known in get_args(AssetType) if known == kind.lower()), None)
        if not separator or asset_type is None:
            raise ValueError("Write each symbol as stock:AAPL or crypto:BTC-USD.")
        asset: Asset = (asset_type, normalize_symbol(symbol))
        if asset not in assets:
            assets.append(asset)
    if len(assets) > MAX_QUOTES:
        raise ValueError(f"Ask for at most {MAX_QUOTES} symbols at a time.")
    return assets


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _change_pct(series: MarketSeries, days: int) -> float | None:
    if len(series.close) <= days:
        return None
    change = float(series.close.iloc[-1]) / float(series.close.iloc[-1 - days]) - 1.0
    return round(change * 100, 2)


def _build_range(series: MarketSeries, asset_type: AssetType, horizon: int) -> QuoteRange:
    prices = series.close.to_numpy(dtype=float)
    lower, upper = forecast_range(prices, horizon, asset_type).ranges[80]
    past = backtest_range(prices, horizon, asset_type)
    exchange = exchange_for(series.resolved_symbol, asset_type)
    last_day = next_sessions(series.as_of, horizon, asset_type, exchange)[-1]
    return QuoteRange(
        horizon_days=horizon,
        until=last_day.date().isoformat(),
        lower=float(lower[-1]),
        upper=float(upper[-1]),
        lower_pct=round((float(lower[-1]) / prices[-1] - 1.0) * 100, 2),
        upper_pct=round((float(upper[-1]) / prices[-1] - 1.0) * 100, 2),
        held=round(past.held[80], 4) if past else None,
        held_last_day=round(float(past.held_by_day[-1]), 4) if past else None,
        independent_windows=past.independent_windows if past else 0,
        verdict=judge_range(past.held[80], past.independent_windows) if past else "untested",
    )


def _build_quote(series: MarketSeries, asset: Asset, horizon: int) -> Quote:
    asset_type, requested = asset
    exchange = exchange_for(series.resolved_symbol, asset_type)
    conditions = measure_conditions(series.close)
    return Quote(
        requested_symbol=requested,
        symbol=series.resolved_symbol,
        asset_type=asset_type,
        name=series.name,
        exchange=exchange.name if exchange else None,
        currency=series.currency.upper(),
        last_close=float(series.close.iloc[-1]),
        as_of=series.as_of.isoformat(),
        change_1d_pct=_change_pct(series, 1),
        change_30d_pct=_change_pct(series, MONTH_DAYS),
        spark=[float(price) for price in series.close.iloc[-SPARK_DAYS:]],
        range=_build_range(series, asset_type, horizon),
        conditions=MarketConditions(
            state=conditions.state,
            daily_move_pct=conditions.daily_move_pct,
            percentile=conditions.percentile,
            compared_days=conditions.compared_days,
        )
        if conditions
        else None,
        stale=series.stale,
    )


async def _quote_or_failure(
    asset: Asset, horizon: int, context: ServiceContext
) -> Quote | QuoteFailure:
    asset_type, symbol = asset
    try:
        series = await load_history(symbol, asset_type, context, long=True)
        quote = await calculate(partial(_build_quote, series, asset, horizon), context)
        context.metrics.quotes.add("ok")
        return quote
    except ServiceError as exc:
        code, message, retryable = exc.code, exc.message, exc.retryable
    except Exception:
        logger.exception("Quote failed for %s:%s", asset_type, symbol)
        code, message, retryable = "quote_unavailable", "This quote could not be made.", True
    context.metrics.quotes.add(code)
    return QuoteFailure(
        requested_symbol=symbol,
        asset_type=asset_type,
        code=code,
        message=message,
        retryable=retryable,
    )


async def build_quotes(
    assets: Sequence[Asset], horizon: int, context: ServiceContext
) -> QuotesResponse:
    """One row per asset. An asset that fails is reported and leaves the others alone."""
    started = time.perf_counter()
    results = await asyncio.gather(
        *(_quote_or_failure(asset, horizon, context) for asset in assets)
    )
    failures = [result for result in results if isinstance(result, QuoteFailure)]
    logger.info(
        "quotes.completed",
        extra={
            "requested": len(results),
            "failed": len(failures),
            "duration_ms": round((time.perf_counter() - started) * 1000),
        },
    )
    return QuotesResponse(
        generated_at=_now(),
        horizon_days=horizon,
        quotes=[result for result in results if isinstance(result, Quote)],
        failures=failures,
    )


def _whole_percent(moves: np.ndarray) -> np.ndarray:
    """Percent of the way to the range edge. Rounding never turns a miss into a hit."""
    percent = moves * 100
    beyond = np.sign(percent) * np.maximum(np.ceil(np.abs(percent)), 101)
    return np.where(np.abs(moves) > 1, beyond, np.rint(percent)).astype(int)


def _build_range_history(
    series: MarketSeries, asset_type: AssetType, horizon: int
) -> RangeHistoryResponse:
    past = backtest_range(series.close.to_numpy(dtype=float), horizon, asset_type)
    if past is None:
        raise ServiceError(
            status_code=400,
            code="insufficient_history",
            message="There is too little price history to test this range on past days.",
        )
    return RangeHistoryResponse(
        symbol=series.resolved_symbol,
        asset_type=asset_type,
        generated_at=_now(),
        as_of=series.as_of.isoformat(),
        horizon_days=horizon,
        independent_windows=past.independent_windows,
        held=round(past.held[80], 4),
        held_by_day=[round(float(share), 4) for share in past.held_by_day],
        origins=[series.close.index[row].date().isoformat() for row in past.origins],
        moves=_whole_percent(past.moves).tolist(),
    )


async def build_range_history(
    symbol: str, asset_type: AssetType, horizon: int, context: ServiceContext
) -> RangeHistoryResponse:
    series = await load_history(symbol, asset_type, context, long=True)
    return await calculate(partial(_build_range_history, series, asset_type, horizon), context)
