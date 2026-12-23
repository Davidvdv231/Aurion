"""Redis slow, down or holding nonsense: the app keeps serving and picks Redis up again by itself."""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import ResponseError
from redis.exceptions import TimeoutError as RedisTimeoutError

from backend.app import create_app
from backend.config import get_settings
from backend.services import redis_health
from backend.services.cache import CacheBackend
from backend.services.redis_health import RedisLink, RedisPaused


class FakeRedis:
    """Counts the calls that reach it. `trouble` is raised by every call while it is set."""

    def __init__(self) -> None:
        self.trouble: Exception | None = None
        self.calls = 0
        self.data: dict[str, Any] = {}

    def _call(self) -> None:
        self.calls += 1
        if self.trouble is not None:
            raise self.trouble

    def ping(self) -> bool:
        self._call()
        return True

    def get(self, key: str) -> Any:
        self._call()
        value = self.data.get(key)
        if isinstance(value, Exception):
            raise value
        return value

    def ttl(self, _key: str) -> int:
        self._call()
        return 60

    def setex(self, key: str, _ttl: int, value: str) -> None:
        self._call()
        self.data[key] = value

    def register_script(self, _script: str) -> Callable[..., int]:
        def run(**_: Any) -> int:
            self._call()
            return 1

        return run

    def close(self) -> None: ...


@pytest.fixture
def redis(monkeypatch: pytest.MonkeyPatch) -> FakeRedis:
    fake = FakeRedis()
    monkeypatch.setenv("REDIS_URL", "redis://unit-test")
    monkeypatch.setattr("redis.Redis.from_url", lambda *_, **__: fake)
    return fake


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    now = [1000.0]
    monkeypatch.setattr(redis_health.time, "monotonic", lambda: now[0])
    return now


@pytest.mark.parametrize(
    ("trouble", "calls"), [(RedisConnectionError("refused"), 1), (RedisTimeoutError("slow"), 2)]
)
def test_failed_redis_is_left_alone_for_a_while(redis, clock, trouble, calls) -> None:
    link = RedisLink("redis://unit-test", "cache", timeout_seconds=0.5)
    redis.trouble = trouble
    for _ in range(calls):
        with pytest.raises(type(trouble)):
            link.call(lambda client: client.ping())
    for _ in range(20):
        with pytest.raises(RedisPaused):
            link.call(lambda client: client.ping())
    assert redis.calls == calls
    assert link.available is False


def test_one_slow_reply_now_and_then_does_not_pause_redis(redis, clock) -> None:
    # Regression: one late reply made production refuse everybody for five seconds.
    link = RedisLink("redis://unit-test", "rate_limit", timeout_seconds=0.5)
    for _ in range(3):
        redis.trouble = RedisTimeoutError("slow")
        with pytest.raises(RedisTimeoutError):
            link.call(lambda client: client.ping())
        redis.trouble = None
        assert link.call(lambda client: client.ping()) is True
    assert link.available is True


def test_calls_that_were_late_together_count_as_one_late_reply(redis, clock) -> None:
    # Regression: one hiccup with several calls open made production refuse everybody again.
    link = RedisLink("redis://unit-test", "rate_limit", timeout_seconds=0.5)

    def late(client: Any) -> None:
        clock[0] += 0.5
        raise RedisTimeoutError("slow")

    def late_while_another_is_open(client: Any) -> None:
        with pytest.raises(RedisTimeoutError):
            link.call(late)
        raise RedisTimeoutError("slow")

    with pytest.raises(RedisTimeoutError):
        link.call(late_while_another_is_open)
    assert link.available is True

    with pytest.raises(RedisTimeoutError):
        link.call(late)
    assert link.available is False


def test_redis_that_is_still_slow_after_the_pause_is_left_alone_again(redis, clock) -> None:
    link = RedisLink("redis://unit-test", "cache", timeout_seconds=0.5)
    redis.trouble = RedisConnectionError("refused")
    with pytest.raises(RedisConnectionError):
        link.call(lambda client: client.ping())
    clock[0] += redis_health.PAUSE_SECONDS
    redis.trouble = RedisTimeoutError("slow")
    with pytest.raises(RedisTimeoutError):
        link.call(lambda client: client.ping())
    with pytest.raises(RedisPaused):
        link.call(lambda client: client.ping())


def test_one_call_at_a_time_finds_out_that_redis_is_back(redis, clock) -> None:
    link = RedisLink("redis://unit-test", "cache", timeout_seconds=0.5)
    redis.trouble = RedisConnectionError("refused")
    for _ in range(2):
        with pytest.raises(RedisConnectionError):
            link.call(lambda client: client.ping())
        clock[0] += redis_health.PAUSE_SECONDS
    redis.trouble = None
    assert link.call(lambda client: client.ping()) is True
    assert link.call(lambda client: client.ping()) is True
    assert link.available is True


def test_one_bad_key_does_not_switch_redis_off(redis, clock) -> None:
    link = RedisLink("redis://unit-test", "cache", timeout_seconds=0.5)
    redis.trouble = ResponseError("WRONGTYPE Operation against a key holding the wrong kind")
    with pytest.raises(ResponseError):
        link.call(lambda client: client.get("key"))
    redis.trouble = None
    assert link.call(lambda client: client.ping()) is True


@pytest.mark.parametrize(
    "stored",
    [
        "{not json",
        b"\xff\xfe",
        ResponseError("WRONGTYPE"),
        UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte"),
    ],
    ids=["text", "bytes", "wrong type", "undecodable"],
)
def test_nonsense_in_a_cache_key_counts_as_a_miss(redis, stored) -> None:
    cache = CacheBackend(get_settings())
    redis.data["stock-predictor:cache:history:x"] = stored
    assert cache.get_json("history:x") is None
    # Another replica that writes a good value is read at once.
    redis.data["stock-predictor:cache:history:x"] = '{"ok": 1}'
    assert cache.get_json("history:x") == {"ok": 1}


def test_app_starts_and_serves_without_redis_and_recovers(redis, clock, monkeypatch) -> None:
    monkeypatch.setenv("RATE_LIMIT_MAX_REQUESTS_SEARCH", "2")
    redis.trouble = RedisConnectionError("refused")
    with TestClient(create_app()) as client:
        # Each process counts for itself while Redis is away, so the limit still holds.
        codes = [client.get("/api/tickers").status_code for _ in range(3)]
        assert codes == [200, 200, 429]
        ready = client.get("/api/health/ready")
        assert ready.status_code == 200
        assert ready.json()["checks"]["redis"] == "unavailable"

        redis.trouble = None
        clock[0] += redis_health.PAUSE_SECONDS
        assert client.get("/api/health/ready").json()["checks"]["redis"] == "connected"


STRICT = [("production", "false"), ("production", "true"), ("development", "false")]


@pytest.mark.parametrize(("environment", "fail_open"), STRICT)
def test_strict_mode_refuses_instead_of_counting_locally(
    redis, monkeypatch, environment, fail_open
) -> None:
    monkeypatch.setenv("APP_ENV", environment)
    monkeypatch.setenv("RATE_LIMIT_FAIL_OPEN", fail_open)
    with TestClient(create_app()) as client:
        redis.trouble = RedisConnectionError("refused")
        refused = client.get("/api/tickers")
        assert refused.status_code == 503
        assert refused.json()["error"]["code"] == "rate_limit_backend_unavailable"
        assert client.get("/api/health/ready").status_code == 503


@pytest.mark.parametrize("fail_open", ["false", "true"])
def test_production_does_not_start_without_redis(redis, monkeypatch, fail_open) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("RATE_LIMIT_FAIL_OPEN", fail_open)
    redis.trouble = RedisConnectionError("refused")
    with pytest.raises(RuntimeError, match="Redis"):
        with TestClient(create_app()):
            pass


def test_liveness_does_not_ask_redis(redis) -> None:
    with TestClient(create_app()) as client:
        before = redis.calls
        assert client.get("/api/health").json()["redis"] == "connected"
        assert redis.calls == before


def test_rate_limits_can_have_their_own_redis(monkeypatch) -> None:
    urls: list[str] = []

    def connect(url: str, **_: Any) -> FakeRedis:
        urls.append(url)
        return FakeRedis()

    monkeypatch.setattr("redis.Redis.from_url", connect)
    monkeypatch.setenv("REDIS_URL", "redis://cache:6379/0")
    monkeypatch.setenv("RATE_LIMIT_REDIS_URL", "redis://limits:6379/0")
    with TestClient(create_app()):
        pass
    assert sorted(urls) == ["redis://cache:6379/0", "redis://limits:6379/0"]


def test_address_of_redis_never_reaches_the_log(redis, monkeypatch, caplog) -> None:
    monkeypatch.setenv("REDIS_URL", "redis://:hunter2@unit-test")
    redis.trouble = RedisConnectionError("refused")
    with caplog.at_level(logging.DEBUG):
        with TestClient(create_app()) as client:
            client.get("/api/tickers")
    assert "hunter2" not in caplog.text
