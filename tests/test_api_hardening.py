from __future__ import annotations

from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.middleware import MAX_REQUEST_BODY_BYTES


@pytest.mark.parametrize("method", ["get", "post"])
@pytest.mark.parametrize(
    "invalid",
    [{"symbol": "AAPL\tMSFT"}, {"symbol": "../AAPL"}, {"symbol": " "}, {"display_currency": "XYZ"}],
)
def test_invalid_prediction_input_is_422(method, invalid, monkeypatch):
    def no_provider(**_):
        pytest.fail("Invalid input reached the market data provider")

    monkeypatch.setattr("backend.services.context.fetch_close_prices", no_provider)
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        payload = {"symbol": "AAPL", "engine": "stat", **invalid}
        response = getattr(client, method)(
            "/api/predict", **({"params": payload} if method == "get" else {"json": payload})
        )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_request"


def test_invalid_nonfinite_input_has_serializable_validation_error(client):
    response = client.post(
        "/api/predict",
        content='{"symbol":"AAPL","horizon":NaN}',
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert "input" not in response.json()["error"]["details"]["issues"][0]


@pytest.mark.parametrize("sent", ["\\ud800", "x" * 15_000], ids=["half a character", "long"])
def test_unknown_currency_is_refused_without_repeating_it(client, sent):
    # Regression: the message held the value, so half a character could not be sent back: 500.
    response = client.post(
        "/api/predict",
        content=f'{{"symbol":"AAPL","display_currency":"{sent}"}}',
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert "Unsupported currency. Supported: AUD, " in response.text
    assert "ud800" not in response.text and "xxx" not in response.text.lower()


def test_top_assets_is_rate_limited_before_provider_work(monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_MAX_REQUESTS_SEARCH", "1")
    monkeypatch.setattr("backend.routes.api.resolve_top_assets", lambda **_: ([], "catalog"))
    with TestClient(create_app()) as client:
        assert client.get("/api/top-assets").status_code == 200
        response = client.get("/api/top-stocks")
    assert response.status_code == 429
    assert int(response.headers["Retry-After"]) > 0


@pytest.mark.parametrize(
    "path", ["/api/metrics", "/api/metrics/prometheus", "/api/validation-summary"]
)
def test_production_operational_endpoints_fail_closed_without_token(client, path):
    client.app.state.settings = replace(
        client.app.state.settings, app_env="production", metrics_token=""
    )
    assert client.get(path).status_code == 503


def test_oversized_request_keeps_security_and_cache_headers(client):
    response = client.post("/api/predict", content="x" * (MAX_REQUEST_BODY_BYTES + 1))
    assert response.status_code == 413
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["X-Content-Type-Options"] == "nosniff"


def test_crash_keeps_security_and_cors_headers(monkeypatch):
    def crash(**_):
        raise RuntimeError("private details")

    monkeypatch.setattr("backend.services.context.fetch_close_prices", crash)
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        response = client.post(
            "/api/predict",
            json={"symbol": "AAPL", "engine": "stat"},
            headers={"Origin": "http://localhost:8000"},
        )
    assert response.status_code == 500
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["Access-Control-Allow-Origin"] == "http://localhost:8000"
    assert "private details" not in response.text
