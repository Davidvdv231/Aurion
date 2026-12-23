"""Say in words what set the range and what the similar periods show."""

from __future__ import annotations

from typing import Final

import pandas as pd

from backend.ml.model import LOOKBACK, SimilarStretches
from backend.models import ExplanationFeature, RangeDrivers, SimilarPeriod, SimilarPeriods
from backend.services.range_forecast import ABS_TO_STD, Volatility
from backend.ticker_catalog import AssetType

FEATURE_LABELS: Final[dict[str, str]] = {
    "return_1": "1-day return",
    "log_return_1": "1-day return (log)",
    "return_5": "5-day return",
    "volatility_5": "5-day volatility",
    "volatility_20": "20-day volatility",
    "sma_5": "Gap to 5-day average",
    "sma_10": "Gap to 10-day average",
    "sma_20": "Gap to 20-day average",
    "sma_50": "Gap to 50-day average",
    "ema_12": "Gap to 12-day weighted average",
    "ema_26": "Gap to 26-day weighted average",
    "macd": "MACD",
    "macd_signal": "MACD signal",
    "macd_hist": "MACD histogram",
    "rsi_14": "RSI (14 days)",
    "momentum_10": "10-day return",
    "bb_bandwidth": "Bollinger band width",
    "bb_position": "Position in the Bollinger band",
    "price_to_sma_20": "Price against 20-day average",
    "high_low_range": "Daily high-low range",
    "close_open_gap": "Close against open",
    "volume_change_5": "Volume against 5-day average",
    "volume_zscore_20": "Volume against 20-day normal",
}


def describe_drivers(volatility: Volatility) -> RangeDrivers:
    return RangeDrivers(
        # Back from standard deviations to the average size of a daily move.
        recent_daily_move_pct=round(volatility.recent_move / ABS_TO_STD * 100, 2),
        usual_daily_move_pct=round(volatility.usual_move / ABS_TO_STD * 100, 2),
        fall_adjustment_pct=round((volatility.fall_factor - 1.0) * 100, 1),
    )


def _tell_single_period(mean_return: float, horizon: int, days: str) -> str:
    start = f"The one stretch most like the last {LOOKBACK} {days} ended"
    size = f"{abs(mean_return) * 100:.1f}%"
    if size == "0.0%":
        return f"{start} about where it started {horizon} {days} later."
    where, moved = ("higher", "gained") if mean_return > 0 else ("lower", "lost")
    return f"{start} {where} {horizon} {days} later. It {moved} {size}."


def tell_similar_periods(similar: SimilarStretches, horizon: int, asset_type: AssetType) -> str:
    days = "days" if asset_type == "crypto" else "trading days"
    count = len(similar.stretches)
    if count == 1:
        return _tell_single_period(similar.mean_return, horizon, days)
    higher = round(similar.share_higher * count)
    average = f"{abs(similar.mean_return) * 100:.1f}%"
    if average == "0.0%":
        outcome = "ended about where they started"
    else:
        outcome = f"{'gained' if similar.mean_return > 0 else 'lost'} {average}"
    sentences = [
        f"Of the {count} stretches most like the last {LOOKBACK} {days}, {higher} ended higher "
        f"{horizon} {days} later.",
        f"On average they {outcome}, with closer matches counting for more.",
    ]
    if similar.shrunk_toward_no_change:
        sentences.append("They disagree too much for that average to say much.")
    return " ".join(sentences)


def describe_similar_periods(
    similar: SimilarStretches, days: pd.Index, horizon: int, asset_type: AssetType
) -> SimilarPeriods:
    def day(row: int) -> str:
        return pd.Timestamp(days[row]).date().isoformat()

    return SimilarPeriods(
        neighbors_used=len(similar.stretches),
        avg_neighbor_distance=round(similar.average_distance, 2),
        mean_return_pct=round(similar.mean_return * 100, 2),
        share_higher=round(similar.share_higher, 4),
        shrunk_toward_no_change=similar.shrunk_toward_no_change,
        top_features=[
            ExplanationFeature(
                feature=item.feature,
                label=FEATURE_LABELS[item.feature],
                difference_score=item.difference_score,
                value=item.value,
                relation=item.relation,
            )
            for item in similar.top_features
        ],
        periods=[
            SimilarPeriod(
                start=day(stretch.first_row),
                end=day(stretch.last_row),
                distance=round(stretch.distance, 2),
                path=[round(float(value), 4) for value in stretch.path],
            )
            for stretch in similar.stretches
        ],
        narrative=tell_similar_periods(similar, horizon, asset_type),
    )
