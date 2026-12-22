"""Made-up price histories and model answers shared by the backend tests."""

from __future__ import annotations

from collections.abc import Callable

import numpy as np
import pandas as pd
import pytest

from backend.ml.model import FeatureDifference, MidpointTest, SimilarStretches, Stretch
from backend.ml.service import SimilarPeriodsAnalysis
from backend.services.market_data import MarketSeries

FETCH_PRICES = "backend.services.context.fetch_close_prices"
ANALYSE = "backend.ml.service.analyse_similar_periods"
EXCHANGE_RATE = "backend.services.exchange_rates.try_get_exchange_rate"


def rising_prices(days: int = 260, *, freq: str = "B") -> pd.Series:
    """100, 101, 102, ... ending on the last finished business day."""
    end = pd.Timestamp.now(tz="UTC").tz_localize(None).normalize() - pd.Timedelta(days=1)
    index = pd.date_range(end=end, periods=days, freq=freq)
    return pd.Series(np.arange(100, 100 + days, dtype=float), index=index)


def random_walk(days: int = 500, *, daily: float = 0.012, seed: int = 3) -> pd.Series:
    close = rising_prices(days)
    steps = np.random.default_rng(seed).normal(0.0, daily, days)
    return pd.Series(100 * np.exp(np.cumsum(steps)), index=close.index)


def ohlcv_from(close: pd.Series) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "Open": close * 0.997,
            "High": close * 1.006,
            "Low": close * 0.993,
            "Close": close,
            "Volume": 1_000_000.0 + 1_000.0 * np.arange(len(close)) % 7_000,
        },
        index=close.index,
        dtype=float,
    )


def market_series(
    close: pd.Series | None = None, *, symbol: str = "AAPL", currency: str = "USD"
) -> MarketSeries:
    prices = rising_prices() if close is None else close
    return MarketSeries(
        close=prices,
        ohlcv=ohlcv_from(prices),
        resolved_symbol=symbol,
        currency=currency,
        source="yfinance",
        name="Example Inc.",
    )


def use_prices(monkeypatch: pytest.MonkeyPatch, series: MarketSeries | None = None) -> None:
    """Answer every provider lookup with one history."""
    answer = series or market_series()
    monkeypatch.setattr(FETCH_PRICES, lambda **_: answer)


def model_answer(
    close: pd.Series, horizon: int, *, daily_drift: float, past_windows: int = 100
) -> SimilarPeriodsAnalysis:
    """A model whose midpoint moves `daily_drift` a day, now and on every past day tested."""
    path = daily_drift * np.arange(1, horizon + 1, dtype=float)
    last_origin = len(close) - 1 - horizon
    origins = np.arange(max(30, last_origin - past_windows + 1), last_origin + 1)
    return SimilarPeriodsAnalysis(
        now=SimilarStretches(
            center=path,
            stretches=(
                Stretch(first_row=40, last_row=99, distance=11.5, path=np.expm1(path)),
                Stretch(first_row=61, last_row=120, distance=14.0, path=np.expm1(2 * path)),
            ),
            average_distance=12.6,
            mean_return=float(np.expm1(path[-1])),
            share_higher=1.0 if daily_drift > 0 else 0.0,
            shrunk_toward_no_change=False,
            top_features=(FeatureDifference("rsi_14", 0.8, 68.0, "higher"),),
        ),
        past=MidpointTest(origins=origins, centers=np.tile(path, (len(origins), 1)))
        if len(origins)
        else None,
    )


def use_model(
    monkeypatch: pytest.MonkeyPatch,
    answer: Callable[[pd.Series, pd.DataFrame | None, int], SimilarPeriodsAnalysis],
) -> None:
    monkeypatch.setattr(ANALYSE, answer)


def use_model_drift(
    monkeypatch: pytest.MonkeyPatch, daily_drift: float, *, past_windows: int = 100
) -> None:
    use_model(
        monkeypatch,
        lambda close, _ohlcv, horizon: model_answer(
            close, horizon, daily_drift=daily_drift, past_windows=past_windows
        ),
    )
