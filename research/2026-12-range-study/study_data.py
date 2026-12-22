"""Which prices the study used, and the past days it forecast from. See protocol.md, "Split"."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Literal

import numpy as np
import pandas as pd
from numpy.typing import NDArray

STUDY: Final = Path(__file__).resolve().parent
ROOT: Final = STUDY.parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.ticker_catalog import AssetType  # noqa: E402

FloatArray = NDArray[np.float64]
Period = Literal["development", "after_2021", "before_2022"]

STOCKS: Final = (
    "AAPL AMD AMZN ASML.AS BA CAT DIS EEM F GE GLD GME GOOG HSBA.L INGA.AS INTC IWM JNJ JPM KBC.BR "
    "KO MC.PA META MSFT NESN.SW NFLX NVDA PFE PG PLTR QQQ RY.TO SAP.DE SHEL.L SPY T TLT TSLA WMT XOM"
).split()
CRYPTO: Final = "ADA-USD BNB-USD BTC-USD DOGE-USD ETH-USD LTC-USD SOL-USD XRP-USD".split()
SYMBOLS: Final = tuple(sorted(STOCKS + CRYPTO))
# Drawn at random (seed 20261222) and never opened by the code that developed the range.
UNSEEN: Final = ("AMD", "AMZN", "JNJ", "MC.PA", "SPY", "T", "BNB-USD", "DOGE-USD")

HORIZONS: Final = (7, 14, 30)
LONGEST: Final = max(HORIZONS)
# The rows Aurion downloads for one forecast: 730 calendar days of a stock, 540 of a coin.
WINDOW_ROWS: Final[dict[AssetType, int]] = {"stock": 501, "crypto": 541}
FIRST_DOWNLOAD_DAY: Final = "2013-01-01"
LAST_DAY: Final = pd.Timestamp("2026-12-21")
DEVELOPMENT_END: Final = pd.Timestamp("2021-12-31")
HOLDOUT_START: Final = pd.Timestamp("2022-01-01")
FORECAST_DATES: Final = pd.date_range("2015-01-15", LAST_DAY, freq="30D")
COLUMNS: Final = ["Open", "High", "Low", "Close", "Volume"]


@dataclass(frozen=True, slots=True)
class PastDay:
    """One day the study forecast from."""

    symbol: str
    asset_type: AssetType
    # Position of that day's close in the asset's price table.
    row: int
    # Position of the forecast date in FORECAST_DATES. All assets share it, so it is the unit that
    # the bootstrap resamples.
    block: int


def asset_type_of(symbol: str) -> AssetType:
    return "crypto" if symbol.endswith("-USD") else "stock"


def load_prices(folder: Path, symbol: str) -> pd.DataFrame:
    """Daily bars, adjusted for splits and dividends, from <symbol>.csv or <symbol>.pkl."""
    saved = folder / f"{symbol}.csv"
    if saved.exists():
        frame = pd.read_csv(saved, index_col=0, parse_dates=True)
    else:
        # Only open pickles that you made yourself: a pickle can run code when it is read.
        frame = pd.read_pickle(folder / f"{symbol}.pkl")
    return frame.loc[:LAST_DAY, COLUMNS].astype(float)


def download_prices(folder: Path) -> None:
    """Fetch the study's prices from Yahoo. Later dividends rescale them, which changes no return."""
    from backend.services.yahoo import fetch_daily_bars

    folder.mkdir(parents=True, exist_ok=True)
    for symbol in SYMBOLS:
        bars = fetch_daily_bars(
            symbol,
            start=pd.Timestamp(FIRST_DOWNLOAD_DAY).date(),
            end=(LAST_DAY + pd.Timedelta(days=1)).date(),
            timeout=30,
        )
        bars.frame[COLUMNS].dropna(subset=["Close"]).to_csv(folder / f"{symbol}.csv")
        print(f"{symbol}: {len(bars.frame)} days")


def symbols_in(period: Period) -> tuple[str, ...]:
    if period == "before_2022":
        return UNSEEN
    if period == "development":
        return tuple(symbol for symbol in SYMBOLS if symbol not in UNSEEN)
    return SYMBOLS


def past_days(prices: pd.DataFrame, symbol: str, period: Period) -> Iterator[PastDay]:
    """Forecast dates with a full window before them and 30 rows after them."""
    asset_type = asset_type_of(symbol)
    rows = prices.index.searchsorted(FORECAST_DATES, side="right") - 1
    for block, row in enumerate(rows.tolist()):
        if row < WINDOW_ROWS[asset_type] - 1 or row + LONGEST >= len(prices):
            continue
        in_period = (
            prices.index[row] >= HOLDOUT_START
            if period == "after_2021"
            else prices.index[row + LONGEST] <= DEVELOPMENT_END
        )
        if in_period:
            yield PastDay(symbol, asset_type, row, block)
