from __future__ import annotations

import logging

import pytest
from fastapi import Request
from fastapi.testclient import TestClient
from redis.exceptions import RedisError

from backend.app import create_app
from backend.config import get_settings
from backend.services.rate_limit import EVICTION_CANDIDATES, InMemoryRateLimiter, RateLimiter
from backend.services.redis_health import RedisFailureTracker

REQUEST = Request({"type": "http", "headers": [], "client": ("203.0.113.5", 1234)})


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    now = [0.0]
    monkeypatch.setattr("backend.services.rate_limit.time.monotonic", lambda: now[0])
    return now


def test_requests_count_for_exactly_one_window(clock) -> None:
    limiter = InMemoryRateLimiter()
    assert [limiter.allow_request("one", 60, 2) for _ in range(3)] == [True, True, False]
    clock[0] = 59.9
    assert not limiter.allow_request("one", 60, 2)
    clock[0] = 60.0
    assert limiter.allow_request("one", 60, 2)


def test_a_request_for_more_counts_for_more(clock) -> None:
    limiter = InMemoryRateLimiter()
    assert limiter.allow_request("one", 60, 20, cost=12)
    # A refused request costs nothing, so the rest of the limit can still be used.
    assert not limiter.allow_request("one", 60, 20, cost=12)
    assert limiter.allow_request("one", 60, 20, cost=8)
    assert not limiter.allow_request("one", 60, 20)
    clock[0] = 60.0
    assert limiter.allow_request("one", 60, 20, cost=12)


def test_redis_counts_a_request_for_more_as_more(monkeypatch: pytest.MonkeyPatch) -> None:
    counted: list[int] = []

    class Redis:
        def register_script(self, _source: str):
            return lambda keys, args: counted.append(args[5]) or 1

    monkeypatch.setattr("redis.Redis.from_url", lambda *_, **__: Redis())
    monkeypatch.setenv("REDIS_URL", "redis://unit-test")
    limiter = RateLimiter(get_settings())
    limiter.enforce_search_limit(REQUEST)
    limiter.enforce_quotes_limit(REQUEST, assets=12)
    assert counted == [1, 12]


def test_idle_clients_are_forgotten(clock) -> None:
    limiter = InMemoryRateLimiter()
    for name in ("one", "two", "three"):
        limiter.allow_request(name, 60, 5)
    clock[0] = 60.0
    limiter.allow_request("four", 60, 5)
    assert len(limiter) == 1


def test_new_clients_are_served_however_many_there_are(clock) -> None:
    # Regression: at 10,000 known addresses every new client was refused.
    limiter = InMemoryRateLimiter(max_clients=100)
    for number in range(1_000):
        clock[0] += 0.001
        assert limiter.allow_request(f"client-{number}", 60, 5)
    assert len(limiter) == 100


def test_client_at_its_limit_is_kept_while_others_can_make_room(clock) -> None:
    limiter = InMemoryRateLimiter(max_clients=10)
    for _ in range(5):
        limiter.allow_request("greedy", 60, 5)
    for number in range(500):
        clock[0] += 0.001
        limiter.allow_request(f"client-{number}", 60, 5)
    assert not limiter.allow_request("greedy", 60, 5)
    assert len(limiter) == 10


def test_making_room_looks_at_a_limited_number_of_clients(clock) -> None:
    limiter = InMemoryRateLimiter(max_clients=EVICTION_CANDIDATES * 2)
    for number in range(EVICTION_CANDIDATES * 2):
        clock[0] += 0.001
        limiter.allow_request(f"exhausted-{number}", 60, 1)
    assert limiter.allow_request("new", 60, 1)
    # Nobody nearby had quota left, so the longest-idle client made room.
    assert limiter.allow_request("exhausted-0", 60, 1)
    assert not limiter.allow_request("exhausted-9", 60, 1)


def test_search_limit_uses_configured_setting(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RATE_LIMIT_MAX_REQUESTS_SEARCH", "1")
    with TestClient(create_app()) as client:
        first = client.get("/api/tickers?query=AA&limit=5&asset_type=stock")
        second = client.get("/api/tickers?query=AA&limit=5&asset_type=stock")
    assert first.status_code == 200
    assert second.status_code == 429
    assert second.json()["error"]["code"] == "rate_limited"


def test_strict_mode_without_redis_refuses(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RATE_LIMIT_FAIL_OPEN", "false")
    with TestClient(create_app()) as client:
        response = client.get("/api/tickers?query=AA&limit=5&asset_type=stock")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "rate_limit_backend_unavailable"


def test_redis_failure_tracker_logs_recovery_and_changed_failures(
    caplog: pytest.LogCaptureFixture,
) -> None:
    tracker = RedisFailureTracker("rate_limit", throttle_seconds=999.0)
    logger = logging.getLogger("tests.redis_health")

    with caplog.at_level(logging.WARNING, logger=logger.name):
        tracker.record_failure(logger, RedisError("first failure"))
        tracker.record_failure(logger, RedisError("first failure"))
        tracker.record_failure(logger, RedisError("second failure"))

    warning_messages = [record.getMessage() for record in caplog.records]
    assert warning_messages == [
        "Redis rate_limit unavailable: first failure",
        "Redis rate_limit unavailable: second failure",
    ]

    caplog.clear()
    with caplog.at_level(logging.INFO, logger=logger.name):
        tracker.record_success(logger)

    assert [record.getMessage() for record in caplog.records] == ["Redis rate_limit recovered."]
