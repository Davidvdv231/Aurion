"""Turn the price unit an exchange quotes in into a real currency.

London quotes most shares in pence and Johannesburg in cents. Yahoo labels those "GBp" and "ZAc", so
reading the label case-insensitively, or guessing it from the ticker suffix, is wrong by 100 times.
"""

from __future__ import annotations

from dataclasses import dataclass

import pandas as pd

from backend.ticker_catalog import AssetType

PRICE_COLUMNS = ("Open", "High", "Low", "Close")

# Provider label -> (ISO 4217 currency, quoted units in one unit of that currency).
SUB_UNITS = {
    "GBp": ("GBP", 100),
    "GBX": ("GBP", 100),
    "ILA": ("ILS", 100),
    "ZAc": ("ZAR", 100),
    "ZAC": ("ZAR", 100),
}

# What a venue usually quotes in, for when the provider does not say.
USUAL_QUOTE_BY_SUFFIX = {
    ".AS": "EUR",
    ".BR": "EUR",
    ".PA": "EUR",
    ".DE": "EUR",
    ".MI": "EUR",
    ".MC": "EUR",
    ".L": "GBp",
    ".SW": "CHF",
    ".TO": "CAD",
    ".V": "CAD",
}


@dataclass(frozen=True, slots=True)
class QuoteUnit:
    # ISO 4217, always upper case.
    currency: str
    # Quoted units per unit of currency: 100 for a share quoted in pence.
    divisor: int = 1
    # The exchange's own label ("GBp"), so clients can explain the conversion.
    quoted_as: str = ""


def parse_quote_unit(label: str) -> QuoteUnit:
    # Case matters here: "GBp" is pence and "GBP" is pounds.
    if label in SUB_UNITS:
        currency, divisor = SUB_UNITS[label]
        return QuoteUnit(currency=currency, divisor=divisor, quoted_as=label)
    return QuoteUnit(currency=label.upper(), divisor=1, quoted_as=label.upper())


def infer_quote_unit(symbol: str, asset_type: AssetType) -> QuoteUnit | None:
    """The usual unit for a symbol, or None when guessing would risk the wrong currency."""
    normalized = symbol.upper()
    if asset_type == "crypto":
        _, dash, quote = normalized.rpartition("-")
        return parse_quote_unit(quote if dash and quote else "USD")
    if normalized.startswith("^") or "=" in normalized:
        return None
    _, dot, suffix = normalized.rpartition(".")
    if not dot:
        # Yahoo marks venues outside the US with a suffix, so a bare symbol is a US listing.
        return parse_quote_unit("USD")
    label = USUAL_QUOTE_BY_SUFFIX.get(f".{suffix}")
    return parse_quote_unit(label) if label else None


def to_currency_units(frame: pd.DataFrame, unit: QuoteUnit) -> pd.DataFrame:
    """The same bars with prices in whole currency units. Volume counts shares and stays as is."""
    if unit.divisor == 1:
        return frame
    prices = {name: frame[name] / unit.divisor for name in PRICE_COLUMNS if name in frame}
    return frame.assign(**prices)
