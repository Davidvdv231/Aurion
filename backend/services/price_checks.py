"""Look for problems in a price history and say in plain words what was found.

The texts reach readers as they are. Both clients recognise the start "Yahoo has no closing price
for" and show that sentence next to the price.
"""

from __future__ import annotations

import pandas as pd

# Five trading days span a week; a longer silence is more than a holiday.
USUAL_GAP_DAYS = 7
EXTREME_MOVE = 0.50


def _day(moment: pd.Timestamp) -> str:
    return f"{moment.day} {moment.month_name()}"


def describe_gap(close: pd.Series) -> list[str]:
    longest = close.index.to_series().diff().dt.days.max()
    if pd.isna(longest) or longest <= USUAL_GAP_DAYS:
        return []
    return [f"The price history has a gap of {int(longest)} days."]


def describe_extreme_moves(close: pd.Series) -> list[str]:
    count = int((close.pct_change().abs() > EXTREME_MOVE).sum())
    if count == 0:
        return []
    when = "one day" if count == 1 else f"{count} days"
    return [
        f"The price moved more than {EXTREME_MOVE:.0%} on {when}. "
        "That can be a split or an error in the data."
    ]


def describe_missing_days(missing: pd.DatetimeIndex, last_close: pd.Timestamp) -> list[str]:
    """What days without a closing price mean. The newest ones move the start of the range."""
    newest = missing[missing > last_close].sort_values()
    texts = []
    if len(newest) > 0:
        days = " to ".join(dict.fromkeys([_day(newest[0]), _day(newest[-1])]))
        texts.append(
            f"Yahoo has no closing price for {days} yet, "
            f"so the range starts from {_day(last_close)}."
        )
    earlier = len(missing) - len(newest)
    if earlier == 1:
        texts.append("One day had no closing price and was left out.")
    elif earlier > 1:
        texts.append(f"{earlier} days had no closing price and were left out.")
    return texts


def describe_invalid_prices(count: int) -> list[str]:
    if count <= 0:
        return []
    if count == 1:
        return ["One price was impossible or appeared twice, and was left out."]
    return [f"{count} prices were impossible or appeared twice, and were left out."]
