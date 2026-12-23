"""The API contract, through real HTTP, and the example responses that both clients test against."""

from __future__ import annotations

import json
import math
from typing import Any

import pytest
from build_api_fixtures import FIXTURES, build_fixtures
from market_fixtures import ANALYSE, market_series, random_walk, use_model_drift, use_prices

from backend.models import PredictResponse, QuotesResponse, RangeHistoryResponse

MODELS = {"predict": PredictResponse, "quotes": QuotesResponse, "range": RangeHistoryResponse}


def _assert_same(actual: Any, expected: Any, where: str) -> None:
    """Equal apart from the last digits, which differ between processors."""
    if isinstance(expected, dict):
        assert isinstance(actual, dict) and list(actual) == list(expected), where
        for key in expected:
            _assert_same(actual[key], expected[key], f"{where}.{key}")
    elif isinstance(expected, list):
        assert isinstance(actual, list) and len(actual) == len(expected), where
        for index, (left, right) in enumerate(zip(actual, expected, strict=True)):
            _assert_same(left, right, f"{where}[{index}]")
    elif isinstance(expected, float) and isinstance(actual, (int, float)):
        assert math.isclose(actual, expected, rel_tol=1e-9, abs_tol=1.01e-4), where
    else:
        assert actual == expected, where


@pytest.fixture(scope="module")
def rebuilt() -> dict[str, dict[str, Any]]:
    return build_fixtures()


@pytest.mark.parametrize("path", sorted(FIXTURES.glob("*.json")), ids=lambda path: path.stem)
def test_example_responses_match_the_code(path, rebuilt) -> None:
    """When this fails on purpose, run: python tests/build_api_fixtures.py"""
    stored = json.loads(path.read_text(encoding="utf-8"))
    MODELS[path.stem.split("-")[0]].model_validate(stored)
    _assert_same(rebuilt[path.stem], stored, path.stem)


def test_examples_cover_every_state_a_client_has_to_draw(rebuilt) -> None:
    assert {path.stem for path in FIXTURES.glob("*.json")} == set(rebuilt)
    predictions = {name: body for name, body in rebuilt.items() if name.startswith("predict")}

    assert {body["engine_used"] for body in predictions.values()} == {"stat", "ml", "stat_fallback"}
    assert predictions["predict-untested"]["evaluation"]["range_verdict"] == "untested"
    assert predictions["predict-untested"]["explanation"]["similar"] is None
    assert predictions["predict-converted"]["source"]["stale"] is True
    assert predictions["predict-converted"]["currency"] == "EUR"
    assert rebuilt["quotes"]["failures"][0]["code"] == "not_found"
    assert max(max(row) for row in rebuilt["range-history"]["moves"]) > 100


# --- /api/predict -----------------------------------------------------------


def test_get_and_post_give_the_same_default_forecast(client, monkeypatch) -> None:
    use_prices(monkeypatch)
    for asset_type in ("stock", "crypto"):
        query = {"symbol": "AAPL", "asset_type": asset_type, "horizon": 7}
        got = client.get("/api/predict", params=query).json()
        posted = client.post("/api/predict", json=query).json()
        assert got["engine_requested"] == posted["engine_requested"] == "stat"
        assert got["forecast"] == posted["forecast"]


def test_fallback_is_explicit_over_http(client, monkeypatch) -> None:
    use_prices(monkeypatch)
    use_model_drift(monkeypatch, -0.002)
    body = client.post("/api/predict", json={"symbol": "AAPL", "engine": "ml"}).json()

    PredictResponse.model_validate(body)
    assert body["engine_used"] == "stat_fallback"
    assert body["degraded"] is True
    assert body["degradation_code"] == "model_quality_insufficient"


def test_model_timeout_is_explicit_over_http(client, monkeypatch) -> None:
    def timeout(*_):
        raise TimeoutError()

    use_prices(monkeypatch)
    monkeypatch.setattr(ANALYSE, timeout)
    body = client.post("/api/predict", json={"symbol": "AAPL", "engine": "ml"}).json()
    assert body["degradation_code"] == "ml_engine_timeout"


def test_currency_can_stay_native(client, monkeypatch) -> None:
    use_prices(monkeypatch, market_series(currency="SEK"))
    body = client.post("/api/predict", json={"symbol": "VOLV-B.ST", "display_currency": "native"})
    assert body.json()["currency"] == "SEK"

    refused = client.post("/api/predict", json={"symbol": "AAPL", "display_currency": "SEK"})
    assert refused.status_code == 422


# --- /api/quotes ------------------------------------------------------------


def test_quotes_keep_the_requested_order_and_never_convert(client, monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk(), currency="EUR"))
    body = client.get("/api/quotes", params={"symbols": "stock:MSFT, crypto:btc,stock:MSFT"}).json()

    quotes = QuotesResponse.model_validate(body).quotes
    assert [(q.asset_type, q.requested_symbol) for q in quotes] == [
        ("stock", "MSFT"),
        ("crypto", "BTC"),
    ]
    assert {quote.currency for quote in quotes} == {"EUR"}


def test_quote_range_matches_the_full_forecast(client, monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk()))
    quote = client.get("/api/quotes", params={"symbols": "stock:AAPL", "horizon": 14}).json()
    full = client.get("/api/predict", params={"symbol": "AAPL", "horizon": 14}).json()

    shown = quote["quotes"][0]
    assert shown["range"]["lower"] == full["summary"]["range_low"]
    assert shown["range"]["upper"] == full["summary"]["range_high"]
    assert shown["range"]["until"] == full["forecast"][-1]["date"]
    assert shown["range"]["held"] == full["evaluation"]["range_held"]
    assert shown["range"]["held_last_day"] == full["evaluation"]["range_held_last_day"]
    assert shown["range"]["verdict"] == full["evaluation"]["range_verdict"]
    assert shown["conditions"] == full["conditions"]
    assert shown["spark"] == [point["close"] for point in full["history"][-60:]]


def test_one_unexpected_error_costs_one_row(client, monkeypatch) -> None:
    good = market_series(random_walk())

    def fetch(symbol, **_):
        if symbol == "BAD":
            raise RuntimeError("private details")
        return good

    monkeypatch.setattr("backend.services.context.fetch_close_prices", fetch)
    response = client.get("/api/quotes", params={"symbols": "stock:BAD,stock:AAPL"})
    body = response.json()
    assert [quote["requested_symbol"] for quote in body["quotes"]] == ["AAPL"]
    assert body["failures"][0]["code"] == "quote_unavailable"
    assert "private details" not in response.text


@pytest.mark.parametrize(
    "symbols",
    ["AAPL", "bond:AAPL", "stock:", "stock:A A", ",", "stock:" + "A" * 21]
    + [",".join(f"stock:S{n}" for n in range(13))],
)
def test_malformed_quote_requests_are_refused(client, symbols) -> None:
    response = client.get("/api/quotes", params={"symbols": symbols})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_request"


def test_quotes_are_limited_by_the_number_of_assets(monkeypatch) -> None:
    from fastapi.testclient import TestClient

    from backend.app import create_app

    monkeypatch.setenv("RATE_LIMIT_MAX_ASSETS_QUOTES", "4")
    use_prices(monkeypatch, market_series(random_walk()))
    with TestClient(create_app()) as client:
        three = {"symbols": "stock:AAPL,stock:MSFT,stock:KO"}
        assert client.get("/api/quotes", params=three).status_code == 200
        assert client.get("/api/quotes", params=three).status_code == 429
        # Past tests of one asset count as one, in the same limit.
        codes = [
            client.get("/api/range-history", params={"symbol": "AAPL"}).status_code
            for _ in range(2)
        ]
        assert codes == [200, 429]
        assert client.get("/api/predict", params={"symbol": "AAPL"}).status_code == 200


# --- /api/range-history -----------------------------------------------------


def test_range_history_adds_up_to_the_published_record(client, monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk()))
    params = {"symbol": "AAPL", "horizon": 14}
    body = client.get("/api/range-history", params=params).json()
    evaluation = client.get("/api/predict", params=params).json()["evaluation"]

    moves = [move for row in body["moves"] for move in row]
    assert len(body["moves"]) == len(body["origins"]) == evaluation["validation_windows"]
    assert {len(row) for row in body["moves"]} == {14}
    # Rounding must not turn a miss into a hit, so counting cells gives the same share.
    held = sum(abs(move) <= 100 for move in moves) / len(moves)
    assert held == pytest.approx(evaluation["range_held"], abs=1e-4)
    assert body["held"] == evaluation["range_held"]
    # The headline names one date, so the record beside it counts that day alone.
    assert body["held_by_day"][-1] == evaluation["range_held_last_day"]
    assert body["origins"] == sorted(body["origins"])


def test_range_history_needs_enough_prices(client, monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk(150)))
    response = client.get("/api/range-history", params={"symbol": "AAPL"})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "insufficient_history"
