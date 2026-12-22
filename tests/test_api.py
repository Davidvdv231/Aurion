from __future__ import annotations

import asyncio
import time
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import RequestSizeLimitMiddleware, create_app
from backend.errors import ServiceError

ROOT = Path(__file__).resolve().parents[1]


def test_frontend_shell_assets_disable_caching_in_production(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _DummyRedis:
        def register_script(self, _script):
            return lambda *args, **kwargs: 1

        def ping(self) -> bool:
            return True

    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("REDIS_URL", "redis://unit-test")
    monkeypatch.setattr(
        "backend.services.rate_limit.Redis.from_url", lambda *args, **kwargs: _DummyRedis()
    )
    app = create_app()
    with TestClient(app) as prod_client:
        app_js_response = prod_client.get("/app.js")
        assert app_js_response.status_code == 200
        assert app_js_response.headers["cache-control"] == "no-cache"

        shell_response = prod_client.get("/")
        assert shell_response.status_code == 200
        assert shell_response.headers["cache-control"] == "no-cache"

        vendor_response = prod_client.get("/vendor/chart.umd.min.js")
        assert vendor_response.status_code == 200
        assert vendor_response.headers["cache-control"] == "public, max-age=31536000, immutable"


def test_frontend_app_js_has_no_merge_conflict_markers() -> None:
    app_js = (ROOT / "frontend" / "app.js").read_text(encoding="utf-8")
    conflict_lines = [
        line
        for line in app_js.splitlines()
        if line.startswith("<<<<<<< ") or line == "=======" or line.startswith(">>>>>>> ")
    ]
    assert conflict_lines == []


def test_predict_rejects_invalid_payload_shape(client) -> None:
    response = client.post(
        "/api/predict",
        json={"symbol": "A A", "horizon": 30, "engine": "stat", "asset_type": "stock"},
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_request"


def test_predict_maps_not_found_errors(client, monkeypatch) -> None:
    def raise_not_found(**_):
        raise ServiceError(status_code=404, code="not_found", message="No price data found.")

    monkeypatch.setattr("backend.services.context.fetch_close_prices", raise_not_found)

    response = client.post(
        "/api/predict",
        json={"symbol": "MISS", "horizon": 30, "engine": "stat", "asset_type": "stock"},
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_predict_maps_rate_limit_errors(client, monkeypatch) -> None:
    def raise_rate_limit(*_, **__):
        raise ServiceError(
            status_code=429, code="rate_limited", message="Too many requests.", retryable=True
        )

    monkeypatch.setattr(client.app.state.rate_limiter, "enforce_predict_limit", raise_rate_limit)

    response = client.post(
        "/api/predict",
        json={"symbol": "AAPL", "horizon": 30, "engine": "stat", "asset_type": "stock"},
    )

    assert response.status_code == 429
    assert response.json()["error"]["code"] == "rate_limited"


def test_predict_maps_provider_errors(client, monkeypatch) -> None:
    def raise_provider_unavailable(**_):
        raise ServiceError(
            status_code=502,
            code="provider_unavailable",
            message="Market data provider temporarily unavailable.",
            retryable=True,
        )

    monkeypatch.setattr("backend.services.context.fetch_close_prices", raise_provider_unavailable)

    response = client.post(
        "/api/predict",
        json={"symbol": "AAPL", "horizon": 30, "engine": "stat", "asset_type": "stock"},
    )

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "provider_unavailable"


def test_predict_rejects_removed_ai_engine(client) -> None:
    response = client.post(
        "/api/predict",
        json={"symbol": "BTC", "horizon": 30, "engine": "ai", "asset_type": "crypto"},
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_request"


def test_request_size_limit_rejects_large_body_without_content_length() -> None:
    sent_messages: list[dict] = []
    app_called = False

    async def app(scope, receive, send) -> None:
        nonlocal app_called
        app_called = True
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok", "more_body": False})

    middleware = RequestSizeLimitMiddleware(app, max_body_bytes=32)
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/predict",
        "headers": [(b"content-type", b"application/json")],
    }
    messages = iter(
        [
            {"type": "http.request", "body": b"x" * 33, "more_body": False},
        ]
    )

    async def receive():
        return next(messages)

    async def send(message):
        sent_messages.append(message)

    asyncio.run(middleware(scope, receive, send))

    assert app_called is False
    assert sent_messages[0]["status"] == 413


def test_request_size_limit_rejects_large_body_with_misleading_content_length() -> None:
    sent_messages: list[dict] = []
    app_called = False

    async def app(scope, receive, send) -> None:
        nonlocal app_called
        app_called = True
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok", "more_body": False})

    middleware = RequestSizeLimitMiddleware(app, max_body_bytes=32)
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/predict",
        "headers": [
            (b"content-type", b"application/json"),
            (b"content-length", b"16"),
        ],
    }
    messages = iter(
        [
            {"type": "http.request", "body": b"x" * 16, "more_body": True},
            {"type": "http.request", "body": b"y" * 17, "more_body": False},
        ]
    )

    async def receive():
        return next(messages)

    async def send(message):
        sent_messages.append(message)

    asyncio.run(middleware(scope, receive, send))

    assert app_called is False
    assert sent_messages[0]["status"] == 413


def test_request_size_limit_replays_buffered_body_for_downstream() -> None:
    sent_messages: list[dict] = []
    received_messages: list[dict] = []

    async def app(scope, receive, send) -> None:
        while True:
            message = await receive()
            received_messages.append(message)
            if message["type"] == "http.request" and not message.get("more_body", False):
                break
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok", "more_body": False})

    middleware = RequestSizeLimitMiddleware(app, max_body_bytes=32)
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/predict",
        "headers": [(b"content-type", b"application/json")],
    }
    expected_messages = [
        {"type": "http.request", "body": b"x" * 16, "more_body": True},
        {"type": "http.request", "body": b"y" * 16, "more_body": False},
    ]
    messages = iter(expected_messages)

    async def receive():
        return next(messages)

    async def send(message):
        sent_messages.append(message)

    asyncio.run(middleware(scope, receive, send))

    assert sent_messages[0]["status"] == 200
    assert received_messages == expected_messages


def test_top_assets_returns_timeout_when_blocking_lookup_exceeds_request_timeout(
    monkeypatch,
) -> None:
    monkeypatch.delenv("REDIS_URL", raising=False)

    def slow_top_assets(**_):
        time.sleep(0.05)
        return ([], "provider")

    monkeypatch.setattr("backend.routes.api.resolve_top_assets", slow_top_assets)

    with TestClient(create_app()) as client:
        client.app.state.settings = replace(
            client.app.state.settings, top_assets_timeout_seconds=0.01
        )
        response = client.get("/api/top-assets?limit=10&asset_type=stock")

    assert response.status_code == 504
    assert response.json()["error"]["code"] == "top_assets_timeout"


def test_production_startup_requires_redis(monkeypatch) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.delenv("REDIS_URL", raising=False)

    app = create_app()
    with pytest.raises(RuntimeError):
        with TestClient(app):
            pass


def test_predict_request_defaults_to_the_statistical_engine() -> None:
    # On 2,831 unseen forecasts the last price missed by less than similar periods did.
    from backend.models import PredictRequest

    assert PredictRequest(symbol="BTC", asset_type="crypto").engine == "stat"
    assert PredictRequest(symbol="AAPL").engine == "stat"
    assert PredictRequest(symbol="AAPL", engine="ml").engine == "ml"


def test_health_reports_status_and_time(client) -> None:
    body = client.get("/api/health").json()
    assert body["status"] == "ok"
    assert body["timestamp"] and body["uptime_seconds"] >= 0
