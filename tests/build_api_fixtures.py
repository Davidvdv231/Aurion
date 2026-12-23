"""Write tests/fixtures/api: one real response per case, made from invented prices.

The web and mobile tests read these files, so a contract change shows up in all three places.

Usage: python tests/build_api_fixtures.py
"""

from __future__ import annotations

import asyncio
import json
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any
from unittest.mock import patch

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.errors import ServiceError  # noqa: E402
from backend.models import PredictRequest  # noqa: E402
from backend.runtime import BlockingTaskRunner  # noqa: E402
from backend.services.context import ServiceContext  # noqa: E402
from backend.services.market_series import STALE_WARNING, MarketSeries  # noqa: E402
from backend.services.prediction import build_prediction_response  # noqa: E402
from backend.services.price_checks import describe_missing_days  # noqa: E402
from backend.services.quotes import build_quotes, build_range_history  # noqa: E402
from backend.services.single_flight import SingleFlight  # noqa: E402

FIXTURES = ROOT / "tests" / "fixtures" / "api"
LAST_DAY = "2026-12-21"
GENERATED_AT = "2026-12-22T09:30:00+00:00"


def _series(
    symbol: str,
    name: str,
    *,
    seed: int,
    days: int = 500,
    start: float = 100.0,
    daily: float = 0.012,
    drift: float = 0.0,
    freq: str = "B",
    currency: str = "USD",
    wild_end: float = 1.0,
    **details: Any,
) -> MarketSeries:
    rng = np.random.default_rng(seed)
    steps = rng.normal(drift, daily, days)
    steps[-15:] *= wild_end
    close = np.round(start * np.exp(np.cumsum(steps)), 2)
    frame = pd.DataFrame(
        {
            "Open": np.round(close * (1 + rng.normal(0, daily / 3, days)), 2),
            "High": np.round(close * (1 + rng.uniform(0.3, 1.0, days) * daily), 2),
            "Low": np.round(close * (1 - rng.uniform(0.3, 1.0, days) * daily), 2),
            "Close": close,
            "Volume": rng.integers(900_000, 1_500_000, days).astype(float),
        },
        index=pd.date_range(end=LAST_DAY, periods=days, freq=freq),
    )
    return MarketSeries(
        close=frame["Close"],
        ohlcv=frame,
        resolved_symbol=symbol,
        currency=currency,
        source="yfinance",
        name=name,
        **details,
    )


def _without_a_close(*days: str) -> list[str]:
    return describe_missing_days(pd.DatetimeIndex(days), pd.Timestamp(LAST_DAY))


SERIES: dict[str, MarketSeries] = {
    "XMPL": _series("XMPL", "Example Industries", seed=12),
    "XWLD": _series(
        "XWLD",
        "Example Wild Holdings",
        seed=5,
        daily=0.02,
        wild_end=2.6,
        data_quality="patched",
        data_warnings=_without_a_close("2026-12-22"),
    ),
    "XTRD": _series("XTRD", "Example Trend Fund", seed=4, daily=0.006, drift=0.0022),
    "XNEW": _series("XNEW", "Example Newcomer", seed=8, days=130),
    "XPNC.L": _series(
        "XPNC.L",
        "Example Pence plc",
        seed=21,
        start=24.0,
        currency="GBP",
        quoted_as="GBp",
        data_quality="patched",
        data_warnings=[*_without_a_close("2026-11-03", "2026-11-04", "2026-11-05"), STALE_WARNING],
        stale=True,
    ),
    "XCN-USD": _series(
        "XCN-USD", "Example Coin USD", seed=9, days=540, start=2_400.0, daily=0.03, freq="D"
    ),
}


def _lookup(symbol: str, **_: Any) -> MarketSeries:
    if symbol not in SERIES:
        raise ServiceError(
            status_code=404,
            code="not_found",
            message="No price data found. Try a Yahoo ticker like AAPL, INGA.AS, HEIA.AS, KBC.BR.",
            provider="yfinance",
        )
    return SERIES[symbol]


def _cases(context: ServiceContext) -> dict[str, Callable[[], Any]]:
    def predict(**payload: Any) -> Callable[[], Any]:
        return lambda: build_prediction_response(PredictRequest(**payload), context=context)

    return {
        "predict-stock": predict(symbol="XMPL"),
        "predict-crypto": predict(symbol="XCN-USD", asset_type="crypto", horizon=7),
        "predict-ml": predict(symbol="XTRD", engine="ml", horizon=14),
        "predict-fallback": predict(symbol="XWLD", engine="ml"),
        "predict-converted": predict(symbol="XPNC.L", display_currency="EUR"),
        "predict-untested": predict(symbol="XNEW"),
        "quotes": lambda: build_quotes(
            [
                ("stock", "XMPL"),
                ("stock", "XWLD"),
                ("stock", "XNEW"),
                ("stock", "NOPE"),
                ("stock", "XPNC.L"),
                ("crypto", "XCN-USD"),
            ],
            30,
            context,
        ),
        "range-history": lambda: build_range_history("XWLD", "stock", 30, context),
    }


async def _build(context: ServiceContext) -> dict[str, dict[str, Any]]:
    return {
        name: {**(await case()).model_dump(mode="json"), "generated_at": GENERATED_AT}
        for name, case in _cases(context).items()
    }


def build_fixtures() -> dict[str, dict[str, Any]]:
    """Every fixture as the code would write it now. Needs no network."""
    from test_prediction_service import service_settings

    from backend.services.cache import CacheBackend

    settings = service_settings()
    runners = [BlockingTaskRunner(max_workers=2) for _ in range(2)]
    context = ServiceContext(
        settings=settings,
        cache_backend=CacheBackend(settings),
        provider_runner=runners[0],
        compute_runner=runners[1],
        single_flight=SingleFlight(),
    )
    try:
        with (
            patch("backend.services.context.fetch_close_prices", _lookup),
            patch("backend.services.exchange_rates.try_get_exchange_rate", lambda *_: 1.15),
        ):
            return asyncio.run(_build(context))
    finally:
        for runner in runners:
            runner.shutdown(wait=True)


if __name__ == "__main__":
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, payload in build_fixtures().items():
        text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        (FIXTURES / f"{name}.json").write_text(text + "\n", encoding="utf-8", newline="\n")
        sys.stdout.write(f"{name}: {len(text)} characters\n")
