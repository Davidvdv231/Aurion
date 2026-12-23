"""Judge a forecast by its own past: how often the range held, and which midpoint missed by less."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Final

from backend.config import Settings
from backend.models import (
    ForecastPoint,
    MethodScore,
    PredictionEvaluation,
    PredictionSummary,
    QualityCheck,
    RangeVerdict,
)
from backend.services.range_forecast import RANGE_LEVEL, RangeBacktest

RANGE_TARGET: Final = RANGE_LEVEL / 100

_FAILURES: Final[dict[str, tuple[str, str]]] = {
    "validation_windows": (
        "model_validation_insufficient",
        "There is too little price history to test the similar-periods midpoint on this asset, "
        "so the midpoint is the last price.",
    ),
    "directional_accuracy": (
        "model_quality_insufficient",
        "On this asset's past, similar periods pointed the wrong way too often, "
        "so the midpoint is the last price.",
    ),
    "error_vs_no_change": (
        "model_baseline_underperforming",
        "On this asset's past, the similar-periods midpoint missed by more than the last price "
        "did, so the midpoint is the last price.",
    ),
}


@dataclass(frozen=True, slots=True)
class Degradation:
    """Why the response is not the forecast that was asked for."""

    code: str
    message: str


def judge_range(held: float, independent_windows: int) -> RangeVerdict:
    """Compare the hold rate with the design target, allowing for luck.

    Days within one window rise and fall together, so a window counts as a single observation.
    """
    if independent_windows < 1:
        return "untested"
    tolerance = math.sqrt(RANGE_TARGET * (1 - RANGE_TARGET) / independent_windows)
    if held < RANGE_TARGET - tolerance:
        return "too_narrow"
    if held > RANGE_TARGET + tolerance:
        return "too_wide"
    return "as_intended"


def evaluate(
    served: RangeBacktest | None, last_price: RangeBacktest | None
) -> PredictionEvaluation:
    """Describe the forecast that is returned. `last_price` is scored on the same past days."""
    if served is None or last_price is None:
        return PredictionEvaluation(validation_windows=0, independent_windows=0)
    follows_last_price = served.directional_accuracy is None
    return PredictionEvaluation(
        # Price-unit errors keep full precision; rounding would zero them for sub-cent assets.
        mae=served.mae,
        rmse=served.rmse,
        mape=round(served.mape, 2),
        directional_accuracy=(
            None if served.directional_accuracy is None else round(served.directional_accuracy, 4)
        ),
        validation_windows=served.windows,
        independent_windows=served.independent_windows,
        no_change_mape=round(last_price.mape, 2),
        beats_no_change=None if follows_last_price else served.mape < last_price.mape,
        range_level=RANGE_TARGET,
        range_held=round(served.held[80], 4),
        range_held_last_day=round(float(served.held_by_day[-1]), 4),
        range_held_50=round(served.held[50], 4),
        range_held_95=round(served.held[95], 4),
        range_verdict=judge_range(served.held[80], served.independent_windows),
    )


def check_similar_periods(
    similar: RangeBacktest | None, last_price: RangeBacktest | None, settings: Settings
) -> list[QualityCheck]:
    """What the similar-periods midpoint has to show on past days before Aurion uses it."""
    windows = similar.independent_windows if similar else 0
    checks = [
        QualityCheck(
            code="validation_windows",
            value=windows,
            threshold=settings.ml_min_validation_windows,
            passed=windows >= settings.ml_min_validation_windows,
        )
    ]
    if similar is None or last_price is None:
        return checks
    direction = similar.directional_accuracy or 0.0
    error_ratio = similar.mape / last_price.mape if last_price.mape > 0 else math.inf
    if not math.isfinite(error_ratio):
        # A price that never moved: holding it was perfect, so nothing can improve on it.
        error_ratio = 1.0 if similar.mape == 0 else 2.0
    return [
        *checks,
        QualityCheck(
            code="directional_accuracy",
            value=round(direction, 4),
            threshold=settings.ml_min_directional_accuracy,
            passed=direction >= settings.ml_min_directional_accuracy,
        ),
        QualityCheck(
            code="error_vs_no_change",
            value=round(error_ratio, 4),
            threshold=settings.ml_max_mape_vs_baseline,
            passed=error_ratio <= settings.ml_max_mape_vs_baseline,
        ),
    ]


def too_little_history() -> Degradation:
    return Degradation(*_FAILURES["validation_windows"])


def first_failure(checks: list[QualityCheck]) -> Degradation | None:
    failed = next((check for check in checks if not check.passed), None)
    return Degradation(*_FAILURES[failed.code]) if failed else None


def compare_midpoints(
    similar: RangeBacktest | None, last_price: RangeBacktest | None, *, similar_served: bool
) -> list[MethodScore]:
    """Both midpoints on the same past days. Empty when there was nothing to test."""
    if similar is None or last_price is None:
        return []
    return [
        MethodScore(
            method="last_price",
            mape=round(last_price.mape, 2),
            windows=last_price.windows,
            served=not similar_served,
        ),
        MethodScore(
            method="similar_periods",
            mape=round(similar.mape, 2),
            directional_accuracy=round(similar.directional_accuracy or 0.0, 4),
            windows=similar.windows,
            served=similar_served,
        ),
    ]


def summarize(forecast: list[ForecastPoint], last_close: float) -> PredictionSummary:
    end = forecast[-1]

    def change_pct(price: float) -> float:
        return round((price / last_close - 1.0) * 100, 2)

    return PredictionSummary(
        expected_price=end.predicted,
        expected_return_pct=change_pct(end.predicted),
        range_low=end.lower,
        range_high=end.upper,
        range_low_pct=change_pct(end.lower),
        range_high_pct=change_pct(end.upper),
    )
