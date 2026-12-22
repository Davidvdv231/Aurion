from __future__ import annotations

import pandas as pd
import pytest

from backend.services.quote_units import (
    QuoteUnit,
    infer_quote_unit,
    parse_quote_unit,
    to_currency_units,
)


@pytest.mark.parametrize(
    ("label", "expected"),
    [
        ("GBp", QuoteUnit("GBP", 100, "GBp")),
        ("GBP", QuoteUnit("GBP", 1, "GBP")),
        ("ILA", QuoteUnit("ILS", 100, "ILA")),
        ("ZAc", QuoteUnit("ZAR", 100, "ZAc")),
        ("JPY", QuoteUnit("JPY", 1, "JPY")),
    ],
)
def test_parse_quote_unit(label: str, expected: QuoteUnit) -> None:
    assert parse_quote_unit(label) == expected


@pytest.mark.parametrize(
    ("symbol", "asset_type", "currency", "divisor"),
    [
        ("AAPL", "stock", "USD", 1),
        ("BRK-B", "stock", "USD", 1),
        ("SHEL.L", "stock", "GBP", 100),
        ("ASML.AS", "stock", "EUR", 1),
        ("BTC-USD", "crypto", "USD", 1),
        ("BTC-EUR", "crypto", "EUR", 1),
    ],
)
def test_infer_quote_unit(symbol: str, asset_type: str, currency: str, divisor: int) -> None:
    unit = infer_quote_unit(symbol, asset_type)
    assert unit is not None
    assert (unit.currency, unit.divisor) == (currency, divisor)


@pytest.mark.parametrize("symbol", ["7203.T", "TEVA.TA", "^FTSE", "EURUSD=X"])
def test_unknown_venues_are_not_guessed_to_be_dollars(symbol: str) -> None:
    assert infer_quote_unit(symbol, "stock") is None


def test_pence_become_pounds_without_touching_volume_or_the_input() -> None:
    frame = pd.DataFrame(
        {"Open": [3600.0], "High": [3650.0], "Low": [3590.0], "Close": [3620.5], "Volume": [1e6]}
    )
    converted = to_currency_units(frame, parse_quote_unit("GBp"))
    assert converted["Close"].iloc[0] == pytest.approx(36.205)
    assert converted["Volume"].iloc[0] == 1e6
    assert frame["Close"].iloc[0] == 3620.5
