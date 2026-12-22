"""The same forecast with its prices in another currency."""

from __future__ import annotations

from backend.models import PredictResponse


def in_currency(response: PredictResponse, currency: str, rate: float) -> PredictResponse:
    """A converted copy. Percentages stay as they are: today's rate applies to every day."""

    def converted(price: float | None) -> float | None:
        return None if price is None else price * rate

    forecast_prices = (
        "predicted",
        "lower",
        "upper",
        "lower_50",
        "upper_50",
        "lower_95",
        "upper_95",
    )
    return response.model_copy(
        update={
            "currency": currency,
            "display_currency": currency,
            "history": [
                point.model_copy(update={"close": point.close * rate}) for point in response.history
            ],
            "forecast": [
                point.model_copy(
                    update={name: getattr(point, name) * rate for name in forecast_prices}
                )
                for point in response.forecast
            ],
            "stats": response.stats.model_copy(
                update={"last_close": response.stats.last_close * rate}
            ),
            "summary": response.summary.model_copy(
                update={
                    name: getattr(response.summary, name) * rate
                    for name in ("expected_price", "range_low", "range_high")
                }
            ),
            "evaluation": response.evaluation.model_copy(
                update={
                    "mae": converted(response.evaluation.mae),
                    "rmse": converted(response.evaluation.rmse),
                }
            ),
        }
    )


def without_conversion(response: PredictResponse, wanted: str) -> PredictResponse:
    """Say that the prices stay in the trading currency because no exchange rate was available."""
    warning = (
        f"Currency conversion from {response.native_currency} to {wanted} unavailable; "
        f"prices shown in {response.native_currency}."
    )
    return response.model_copy(
        update={
            "source": response.source.model_copy(
                update={"data_warnings": [*response.source.data_warnings, warning]}
            )
        }
    )
