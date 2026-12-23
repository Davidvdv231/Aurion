from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.ticker_catalog import AssetType

EngineType = Literal["stat", "ml"]
EngineUsed = Literal["stat", "ml", "stat_fallback"]
RangeVerdict = Literal["as_intended", "too_narrow", "too_wide", "untested"]

SUPPORTED_CURRENCIES = {"USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD"}
# Ask for this to get prices in the currency the asset trades in, whichever that is.
NATIVE_CURRENCY = "NATIVE"
SYMBOL_PATTERN = r"[A-Z0-9^][A-Z0-9.^=_-]*"
MAX_SYMBOL_LENGTH = 20


def normalize_symbol(value: str) -> str:
    """Upper-case symbol, or ValueError when it cannot be one."""
    normalized = value.strip().upper()
    if len(normalized) > MAX_SYMBOL_LENGTH or re.fullmatch(SYMBOL_PATTERN, normalized) is None:
        raise ValueError("Invalid ticker symbol.")
    return normalized


class ApiModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class HistoryPoint(ApiModel):
    date: str
    close: float


class ForecastPoint(ApiModel):
    """One day ahead. `lower` and `upper` are the 80% range; the others are 50% and 95%."""

    date: str
    predicted: float
    lower: float
    upper: float
    lower_50: float
    upper_50: float
    lower_95: float
    upper_95: float


class PredictStats(ApiModel):
    last_close: float
    # Volatility of one day behind the range, in percent.
    daily_volatility_pct: float


class PredictionSummary(ApiModel):
    """The last forecast day."""

    expected_price: float
    expected_return_pct: float
    range_low: float
    range_high: float
    range_low_pct: float
    range_high_pct: float


class PredictionEvaluation(ApiModel):
    """Backtest of the forecast that is returned, on this asset's own past."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    mae: float | None = None
    rmse: float | None = None
    mape: float | None = None
    # None for the statistical engine: its midpoint is the last price, which picks no direction.
    directional_accuracy: float | None = Field(default=None, ge=0, le=1)
    # Past forecasts scored. Neighbours overlap; `independent_windows` fit side by side.
    validation_windows: int | None = Field(default=None, ge=0)
    independent_windows: int | None = Field(default=None, ge=0)
    # MAPE of holding the last close flat over the same windows.
    no_change_mape: float | None = None
    # None for the statistical engine, which is that forecast.
    beats_no_change: bool | None = None
    # The share of days the 80% range is designed to hold.
    range_level: float = Field(default=0.8, gt=0, lt=1)
    # The share of past forecast days that ended inside each range.
    range_held: float | None = Field(default=None, ge=0, le=1)
    # The same share counted on the last day only: the day `summary.range_low` and `range_high` are
    # about. Fewer independent observations, so the verdict rests on `range_held`.
    range_held_last_day: float | None = Field(default=None, ge=0, le=1)
    range_held_50: float | None = Field(default=None, ge=0, le=1)
    range_held_95: float | None = Field(default=None, ge=0, le=1)
    range_verdict: RangeVerdict = "untested"


class MethodScore(ApiModel):
    """How far one kind of midpoint missed, on the same past windows as the others."""

    method: Literal["last_price", "similar_periods"]
    mape: float
    directional_accuracy: float | None = Field(default=None, ge=0, le=1)
    windows: int = Field(ge=1)
    # Whether the returned forecast uses this midpoint.
    served: bool


class QualityCheck(ApiModel):
    """One condition the similar-periods midpoint has to meet before it is used."""

    code: Literal["validation_windows", "directional_accuracy", "error_vs_no_change"]
    value: float
    threshold: float
    passed: bool


class ExplanationFeature(ApiModel):
    feature: str
    label: str
    difference_score: float = Field(ge=0.0)
    value: float
    relation: Literal["higher", "lower", "similar"]


class RangeDrivers(ApiModel):
    """What set the width of the range."""

    recent_daily_move_pct: float
    usual_daily_move_pct: float
    # How much a recent fall (or rise) in the price widened (or narrowed) the range.
    fall_adjustment_pct: float


class SimilarPeriod(ApiModel):
    """A stretch of this asset's own past that looked like the last 60 trading days."""

    start: str
    end: str
    distance: float
    # What followed, day by day, as a return from the close on `end`: 0.02 is 2% higher.
    path: list[float]


class SimilarPeriods(ApiModel):
    neighbors_used: int
    avg_neighbor_distance: float
    mean_return_pct: float
    # Share of the periods that ended higher on the last forecast day.
    share_higher: float = Field(ge=0, le=1)
    shrunk_toward_no_change: bool
    top_features: list[ExplanationFeature]
    # Closest match first.
    periods: list[SimilarPeriod]
    narrative: str


class PredictionExplanation(ApiModel):
    drivers: RangeDrivers
    # None when the model could not run; the forecast does not depend on it.
    similar: SimilarPeriods | None = None


class MarketConditions(ApiModel):
    """The last 20 trading days compared with this asset's own earlier 20-day stretches."""

    state: Literal["calm", "typical", "turbulent"]
    daily_move_pct: float
    percentile: int = Field(ge=0, le=100)
    compared_days: int


class PredictionSource(ApiModel):
    market_data: str
    forecast: str
    analysis: str | None = None
    # The day of the last finished session.
    as_of: str
    # The exchange's own price label when it is not the currency itself: "GBp" is pence.
    quoted_as: str | None = None
    data_quality: Literal["clean", "patched", "degraded"] = "clean"
    data_warnings: list[str] = Field(default_factory=list)
    stale: bool = False


class PredictRequest(ApiModel):
    symbol: str = Field(..., min_length=1, max_length=MAX_SYMBOL_LENGTH)
    horizon: int = Field(30, ge=7, le=45)
    engine: EngineType = Field(
        "stat",
        description=(
            "The midpoint: 'stat' holds the last price, 'ml' follows similar past periods. "
            "The range is the same. 'stat' missed by less in out-of-sample tests."
        ),
    )
    asset_type: AssetType = "stock"
    display_currency: str = "USD"

    @field_validator("symbol")
    @classmethod
    def validate_symbol(cls, value: str) -> str:
        return normalize_symbol(value)

    @field_validator("display_currency")
    @classmethod
    def validate_display_currency(cls, value: str) -> str:
        normalized = value.strip().upper()
        if normalized != NATIVE_CURRENCY and normalized not in SUPPORTED_CURRENCIES:
            # Without the value: it can be long, or hold text that cannot be sent back.
            raise ValueError(
                "Unsupported currency. "
                f"Supported: {', '.join(sorted(SUPPORTED_CURRENCIES))}, {NATIVE_CURRENCY}"
            )
        return normalized


class PredictResponse(ApiModel):
    symbol: str
    requested_symbol: str
    name: str | None = None
    exchange: str | None = None
    asset_type: AssetType
    currency: str
    native_currency: str
    display_currency: str
    generated_at: str
    horizon_days: int
    engine_requested: EngineType
    engine_used: EngineUsed
    model_name: str
    engine_note: str
    source: PredictionSource
    degraded: bool = False
    degradation_code: str | None = None
    degradation_message: str | None = None
    # Deprecated compatibility alias. Mirrors degradation_message for older clients.
    degradation_reason: str | None = None
    history: list[HistoryPoint]
    forecast: list[ForecastPoint]
    stats: PredictStats
    summary: PredictionSummary
    evaluation: PredictionEvaluation
    # Empty when the similar-periods model could not be tested.
    comparison: list[MethodScore] = Field(default_factory=list)
    checks: list[QualityCheck] = Field(default_factory=list)
    explanation: PredictionExplanation
    conditions: MarketConditions | None = None
    disclaimer: str


class QuoteRange(ApiModel):
    """The 80% range on the last day of the horizon."""

    horizon_days: int
    until: str
    lower: float
    upper: float
    lower_pct: float
    upper_pct: float
    # Over all days up to `until`, and on `until` alone.
    held: float | None = Field(default=None, ge=0, le=1)
    held_last_day: float | None = Field(default=None, ge=0, le=1)
    independent_windows: int | None = Field(default=None, ge=0)
    verdict: RangeVerdict = "untested"


class Quote(ApiModel):
    requested_symbol: str
    symbol: str
    asset_type: AssetType
    name: str | None = None
    exchange: str | None = None
    # The currency the asset trades in; quotes are never converted.
    currency: str
    last_close: float
    as_of: str
    change_1d_pct: float | None = None
    change_30d_pct: float | None = None
    # The last 60 closes, oldest first.
    spark: list[float]
    range: QuoteRange
    conditions: MarketConditions | None = None
    stale: bool = False


class QuoteFailure(ApiModel):
    requested_symbol: str
    asset_type: AssetType
    code: str
    message: str
    retryable: bool


class QuotesResponse(ApiModel):
    generated_at: str
    horizon_days: int
    # In the order requested.
    quotes: list[Quote]
    failures: list[QuoteFailure]


class RangeHistoryResponse(ApiModel):
    """Every past test of the 80% range on one asset."""

    symbol: str
    asset_type: AssetType
    generated_at: str
    as_of: str
    horizon_days: int
    range_level: float = Field(default=0.8, gt=0, lt=1)
    independent_windows: int = Field(ge=1)
    held: float = Field(ge=0, le=1)
    # The share held one day ahead, two days ahead, and so on.
    held_by_day: list[float]
    # The day each past forecast started from, oldest first.
    origins: list[str]
    # moves[i][n]: the move n+1 days after origins[i]. 100 is the top edge of the range, -100 the
    # bottom edge; anything beyond is a miss.
    moves: list[list[int]]


class HealthResponse(ApiModel):
    status: str
    timestamp: str
    redis: str = "not_configured"
    cache_size: int = 0
    uptime_seconds: int = 0


class TickerItem(ApiModel):
    symbol: str
    name: str
    exchange: str
    region: str
    popularity: int
    asset_type: AssetType
    score: int | None = None
    source: str | None = None


class TickerSearchResponse(ApiModel):
    query: str
    asset_type: AssetType
    tickers: list[TickerItem]


class TopAssetsResponse(ApiModel):
    generated_at: str
    asset_type: AssetType
    source: str
    items: list[TickerItem]
