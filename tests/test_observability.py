"""Integration tests for observability and hardening surfaces.

These tests lock in behavior that is easy to silently regress:

* Request-id sanitization + echo
* 500 exception handler carrying request_id
* /api/health/ready actually probing live dependencies
* /api/metrics token gating and Prometheus exposition shape
* Production startup fail-fast on unreplaced deploy-time placeholders
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time

import pytest
from fastapi.testclient import TestClient
from market_fixtures import market_series, ohlcv_from, random_walk, use_prices

from backend.app import create_app
from backend.config import get_settings
from backend.logs import JsonFormatter, current_request_id
from backend.runtime import BlockingTaskRunner
from backend.services.yahoo import DailyBars


def test_json_logs_preserve_operational_fields_without_arbitrary_secrets():
    record = logging.makeLogRecord(
        {
            "msg": "startup.complete",
            "levelname": "INFO",
            "boot_ms": 42,
            "app_env": "production",
            "request_id": "trace",
            "metrics_token": "must-not-be-logged",
        }
    )
    payload = json.loads(JsonFormatter().format(record))
    assert payload["boot_ms"] == 42 and payload["app_env"] == "production"
    assert "metrics_token" not in payload


def test_text_from_outside_cannot_forge_a_log_line() -> None:
    record = logging.makeLogRecord({"msg": 'x"}\n{"level": "ERROR", "msg": "forged'})
    printed = JsonFormatter().format(record)
    assert "\n" not in printed
    assert json.loads(printed)["msg"].endswith("forged")


def test_log_lines_carry_the_request_they_belong_to() -> None:
    token = current_request_id.set("trace-7")
    try:
        printed = JsonFormatter().format(logging.makeLogRecord({"msg": "provider.lookup"}))
    finally:
        current_request_id.reset(token)
    assert json.loads(printed)["request_id"] == "trace-7"


# ---------------------------------------------------------------------------
# Request-ID middleware
# ---------------------------------------------------------------------------


def test_request_id_echoed_when_client_provides_one(client: TestClient) -> None:
    response = client.get("/api/health", headers={"X-Request-Id": "abc-123_DEF"})

    assert response.status_code == 200
    assert response.headers["X-Request-Id"] == "abc-123_DEF"


def test_request_id_is_sanitized_to_safe_charset(client: TestClient) -> None:
    # Injected control chars and CRLF must be stripped before the value is echoed
    # or logged — otherwise this is a textbook log-injection vector.
    response = client.get(
        "/api/health",
        headers={"X-Request-Id": "abc\r\n123<script>"},
    )

    assert response.status_code == 200
    echoed = response.headers["X-Request-Id"]
    assert "\r" not in echoed and "\n" not in echoed
    assert "<" not in echoed and ">" not in echoed
    assert echoed == "abc123script"


def test_request_id_generated_when_missing(client: TestClient) -> None:
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.headers["X-Request-Id"]
    # uuid4().hex → 32 hex chars
    assert len(response.headers["X-Request-Id"]) == 32


# ---------------------------------------------------------------------------
# 500 handler must carry request_id
# ---------------------------------------------------------------------------


def test_unhandled_exception_response_includes_request_id(monkeypatch) -> None:
    # TestClient re-raises server exceptions by default for debuggability.
    # The 500 handler is exactly what we're exercising here, so we disable that.
    monkeypatch.delenv("REDIS_URL", raising=False)

    def boom(**_):
        raise RuntimeError("kaboom")

    monkeypatch.setattr("backend.services.context.fetch_close_prices", boom)

    app = create_app()
    with TestClient(app, raise_server_exceptions=False) as crash_client:
        response = crash_client.post(
            "/api/predict",
            json={"symbol": "AAPL", "horizon": 30, "engine": "stat", "asset_type": "stock"},
            headers={"X-Request-Id": "trace-42"},
        )

    assert response.status_code == 500
    body = response.json()
    assert body["error"]["code"] == "internal_error"
    assert body["error"]["details"]["request_id"] == "trace-42"
    assert response.headers["X-Request-Id"] == "trace-42"


# ---------------------------------------------------------------------------
# /api/health/ready deep-probe
# ---------------------------------------------------------------------------


def test_health_ready_reports_executor_and_redis_status(client: TestClient) -> None:
    response = client.get("/api/health/ready")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ready"] is True
    # Without REDIS_URL the dev default is "not_configured", which is acceptable
    # in non-production. Production config is covered by the fail-fast test below.
    assert payload["checks"]["redis"] in {"not_configured", "connected"}
    assert payload["checks"]["executor"] == "available"


def test_calculations_queue_instead_of_all_running_late_together(client: TestClient) -> None:
    # Regression: eight at once on one processor all passed the time limit, and none was served.
    lock, running, most = threading.Lock(), 0, 0

    def calculation() -> None:
        nonlocal running, most
        with lock:
            running += 1
            most = max(most, running)
        time.sleep(0.02)
        with lock:
            running -= 1

    async def eight_at_once() -> None:
        runner = client.app.state.compute_runner
        await asyncio.gather(*(runner.run(calculation, timeout_seconds=5) for _ in range(8)))

    client.portal.call(eight_at_once)
    assert most == 2


def test_forecast_is_served_while_comparisons_are_queued(monkeypatch) -> None:
    use_prices(monkeypatch, market_series(random_walk()))
    monkeypatch.setenv("BLOCKING_TASK_TIMEOUT_SECONDS", "3")
    get_settings.cache_clear()
    release = threading.Event()

    async def queue_comparisons(runner: BlockingTaskRunner) -> list[asyncio.Task]:
        waiting = (runner.run_to_end(release.wait, long=True) for _ in range(4))
        return [asyncio.create_task(comparison) for comparison in waiting]

    async def finish(work: list[asyncio.Task]) -> None:
        release.set()
        await asyncio.gather(*work)

    with TestClient(create_app()) as client:
        work = client.portal.call(queue_comparisons, client.app.state.compute_runner)
        try:
            response = client.post("/api/predict", json={"symbol": "AAPL"})
        finally:
            client.portal.call(finish, work)
    assert response.status_code == 200
    assert response.json()["explanation"]["similar"] is None


def test_busy_is_not_the_same_as_broken(client: TestClient, monkeypatch) -> None:
    # Taking a busy replica out of service sends its share to the others, until none is left.
    monkeypatch.setattr("backend.routes.api.READY_PATIENCE_SECONDS", 0.05)
    release = threading.Event()

    async def occupy() -> list[asyncio.Task]:
        runner = client.app.state.compute_runner
        work = [asyncio.create_task(runner.run(release.wait, timeout_seconds=30)) for _ in "ab"]
        await asyncio.sleep(0.05)
        return work

    async def finish(work: list[asyncio.Task]) -> None:
        release.set()
        await asyncio.gather(*work)

    work = client.portal.call(occupy)
    try:
        busy = client.get("/api/health/ready")
        runner = client.app.state.compute_runner
        monkeypatch.setattr(runner, "seconds_since_progress", lambda: 60.0)
        stuck = client.get("/api/health/ready")
    finally:
        client.portal.call(finish, work)
    assert (busy.status_code, busy.json()["checks"]["executor"]) == (200, "busy")
    assert (stuck.status_code, stuck.json()["checks"]["executor"]) == (503, "timeout")
    assert client.get("/api/health/ready").json()["checks"]["executor"] == "available"


def test_health_ready_returns_503_when_executor_is_unresponsive(
    client: TestClient, monkeypatch
) -> None:
    # Force the blocking runner to time out — this simulates a saturated pool
    # or a dead event-loop/semaphore binding. K8s must see 503 and stop routing.
    async def always_timeout(*_args, **_kwargs):
        raise asyncio.TimeoutError()

    monkeypatch.setattr(client.app.state.compute_runner, "run", always_timeout)

    response = client.get("/api/health/ready")

    assert response.status_code == 503
    payload = response.json()
    assert payload["ready"] is False
    assert payload["checks"]["executor"] == "timeout"


# ---------------------------------------------------------------------------
# /api/metrics and /api/metrics/prometheus
# ---------------------------------------------------------------------------


def test_metrics_json_without_token_returns_snapshot_shape(client: TestClient) -> None:
    response = client.get("/api/metrics")

    assert response.status_code == 200
    payload = response.json()
    # Lock in the dashboard contract so a refactor doesn't silently rename keys.
    assert "predictions_total" in payload
    assert "predictions_by_engine" in payload
    assert "predictions_by_requested_engine" in payload
    assert "fallbacks_total" in payload
    assert "fallbacks_by_code" in payload


def test_metrics_prometheus_without_token_returns_exposition_format(client: TestClient) -> None:
    response = client.get("/api/metrics/prometheus")

    assert response.status_code == 200
    assert "text/plain" in response.headers["content-type"]
    body = response.text
    assert "aurion_predictions_total" in body
    assert "aurion_prediction_duration_seconds" in body


def test_metrics_requires_token_when_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("METRICS_TOKEN", "s3cret")

    with TestClient(create_app()) as token_client:
        unauthorized = token_client.get("/api/metrics")
        authorized = token_client.get("/api/metrics", headers={"Authorization": "Bearer s3cret"})
        wrong = token_client.get("/api/metrics", headers={"Authorization": "Bearer nope"})

    assert unauthorized.status_code == 403
    assert authorized.status_code == 200
    assert wrong.status_code == 403


# ---------------------------------------------------------------------------
# /api/validation-summary
# ---------------------------------------------------------------------------


def test_validation_summary_returns_configured_quality_gates(client: TestClient) -> None:
    response = client.get("/api/validation-summary")

    assert response.status_code == 200
    payload = response.json()
    gates = payload["quality_gates"]
    assert set(gates) == {
        "ml_min_validation_windows",
        "ml_min_directional_accuracy",
        "ml_max_mape_vs_baseline",
    }
    assert isinstance(gates["ml_min_validation_windows"], int)


# ---------------------------------------------------------------------------
# Production fail-fast on unreplaced deploy-time placeholders
# ---------------------------------------------------------------------------


def _prod_env(monkeypatch: pytest.MonkeyPatch, **extra: str) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("REDIS_URL", "redis://unit-test")
    for k, v in extra.items():
        monkeypatch.setenv(k, v)

    class _DummyRedis:
        def register_script(self, _script):
            return lambda *args, **kwargs: 1

        def ping(self) -> bool:
            return True

        def close(self) -> None: ...

    monkeypatch.setattr("redis.Redis.from_url", lambda *args, **kwargs: _DummyRedis())


def test_production_refuses_to_start_with_template_cors_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _prod_env(
        monkeypatch,
        CORS_ALLOW_ORIGINS="https://your-domain.example",
    )

    app = create_app()
    with pytest.raises(RuntimeError, match="CORS template origins"):
        with TestClient(app):
            pass


def test_production_refuses_to_start_with_placeholder_metrics_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _prod_env(
        monkeypatch,
        CORS_ALLOW_ORIGINS="https://real-domain.example.com",
        METRICS_TOKEN="replace-me",
    )

    app = create_app()
    with pytest.raises(RuntimeError, match="placeholder METRICS_TOKEN") as refused:
        with TestClient(app):
            pass
    assert "replace-me" not in str(refused.value)


def test_production_starts_with_real_cors_and_real_metrics_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _prod_env(
        monkeypatch,
        CORS_ALLOW_ORIGINS="https://real-domain.example.com",
        METRICS_TOKEN="a-real-long-random-token-7f3e9",
    )

    # Should not raise — production boot is allowed when placeholders are gone.
    with TestClient(create_app()) as prod_client:
        response = prod_client.get("/api/health")
        assert response.status_code == 200


# ---------------------------------------------------------------------------
# What the metrics say about providers, caches and shared work
# ---------------------------------------------------------------------------


def _ask(client: TestClient, symbol: str) -> int:
    return client.post("/api/predict", json={"symbol": symbol, "engine": "stat"}).status_code


def test_metrics_show_provider_outcomes_and_cache_results(client, monkeypatch) -> None:
    def download(symbol: str, **_) -> DailyBars:
        if symbol.startswith("DOWN"):
            raise ConnectionError("offline")
        return (
            DailyBars() if symbol.startswith("NOPE") else DailyBars(frame=ohlcv_from(random_walk()))
        )

    monkeypatch.setattr("backend.services.market_data.fetch_daily_bars", download)
    statuses = [_ask(client, symbol) for symbol in ("AAPL", "AAPL", "NOPE", "DOWN")]
    assert statuses == [200, 200, 404, 502]

    snapshot = client.get("/api/metrics").json()
    assert snapshot["provider_requests"] == {"yfinance": {"failed": 1, "not_found": 1, "ok": 1}}
    assert snapshot["cache_lookups"]["history"]["memory"] == 1
    assert snapshot["errors_by_code"] == {"not_found": 1, "provider_unavailable": 1}

    exposition = client.get("/api/metrics/prometheus").text
    assert 'aurion_http_requests_total{route="/api/predict",status="200"} 2' in exposition
    assert 'aurion_http_requests_total{route="/api/predict",status="502"} 1' in exposition


def test_metrics_count_quotes_by_outcome(client, monkeypatch) -> None:
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars",
        lambda symbol, **_: DailyBars(frame=ohlcv_from(random_walk()))
        if symbol == "AAPL"
        else DailyBars(),
    )
    assert client.get("/api/quotes", params={"symbols": "stock:AAPL,stock:NOPE"}).status_code == 200
    assert client.get("/api/metrics").json()["quotes_by_outcome"] == {"ok": 1, "not_found": 1}


def test_paths_and_symbols_never_become_labels(client) -> None:
    for number in range(30):
        client.get(f"/wp-admin/{number}.php")
        client.get(f"/api/made-up-{number}")
    exposition = client.get("/api/metrics/prometheus").text
    assert "made-up" not in exposition and "wp-admin" not in exposition
    assert 'aurion_http_requests_total{route="static",status="404"} 30' in exposition
    assert 'aurion_http_requests_total{route="unknown_api",status="404"} 30' in exposition
