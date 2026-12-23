"""One Redis connection that knows when to leave Redis alone.

A Redis that is down or slow costs every caller the full timeout. After a failed connection, or a
second timeout in a row, the link answers at once with `RedisPaused` for a few seconds. Then it lets
a single call find out whether Redis is back. Callers treat both as "no Redis right now". One late
moment does not start the pause, however many calls were open: for rate limits in production a pause
means refusing everybody.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from threading import Lock
from typing import Final, TypeVar

from redis import Redis
from redis.backoff import NoBackoff
from redis.commands.core import Script
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import RedisError
from redis.exceptions import TimeoutError as RedisTimeoutError
from redis.retry import Retry

logger = logging.getLogger("stock_predictor.redis")

T = TypeVar("T")

PAUSE_SECONDS: Final = 5.0
TIMEOUTS_BEFORE_PAUSE: Final = 2


class RedisPaused(RedisError):
    """Redis failed a moment ago, so this call was not tried."""


class RedisFailureTracker:
    def __init__(self, component: str, throttle_seconds: float = 60.0) -> None:
        self._component = component
        self._throttle_seconds = throttle_seconds
        self._degraded = False
        self._last_signature: tuple[str, str] | None = None
        self._last_logged_at = 0.0

    def record_success(self, logger: logging.Logger) -> None:
        if not self._degraded:
            return
        self._degraded = False
        self._last_signature = None
        self._last_logged_at = time.monotonic()
        logger.info("Redis %s recovered.", self._component)

    def record_failure(self, logger: logging.Logger, exc: Exception) -> None:
        now = time.monotonic()
        signature = (type(exc).__name__, str(exc))
        should_log = (
            not self._degraded
            or signature != self._last_signature
            or (now - self._last_logged_at) >= self._throttle_seconds
        )
        self._degraded = True
        self._last_signature = signature
        if not should_log:
            return
        self._last_logged_at = now
        logger.warning("Redis %s unavailable: %s", self._component, exc)


class RedisLink:
    def __init__(
        self,
        url: str,
        component: str,
        *,
        timeout_seconds: float,
        on_failure: Callable[[str], None] | None = None,
    ) -> None:
        self._client = Redis.from_url(
            url,
            decode_responses=True,
            socket_timeout=timeout_seconds,
            socket_connect_timeout=timeout_seconds,
            # A restarted Redis leaves dead connections in the pool: reconnect once, at once.
            retry=Retry(NoBackoff(), 1, supported_errors=(RedisConnectionError,)),
        )
        self._component = component
        self._on_failure = on_failure
        self._tracker = RedisFailureTracker(component)
        self._lock = Lock()
        self._try_again_at: float | None = None
        self._timeouts_in_a_row = 0
        self._last_timeout_at = 0.0

    @property
    def available(self) -> bool:
        """Whether the last call got through. Asks nothing."""
        return self._try_again_at is None

    def call(self, command: Callable[[Redis], T]) -> T:
        """Run one command. Raises RedisError when Redis fails or is being left alone."""
        self._wait_for_turn()
        started = time.monotonic()
        try:
            answer = command(self._client)
        except (RedisConnectionError, RedisTimeoutError) as exc:
            self._count_failure(started, timed_out=isinstance(exc, RedisTimeoutError))
            self._report(exc)
            raise
        except RedisError as exc:
            # Redis answered: only this command or key is at fault.
            self._report(exc)
            raise
        with self._lock:
            self._try_again_at = None
            self._timeouts_in_a_row = 0
        self._tracker.record_success(logger)
        return answer

    def register_script(self, source: str) -> Script:
        """A Lua script to run inside `call`. Registering it does not contact Redis."""
        return self._client.register_script(source)

    def ping(self) -> bool:
        try:
            return bool(self.call(lambda client: client.ping()))
        except RedisError:
            return False

    def close(self) -> None:
        try:
            self._client.close()
        except Exception as exc:
            logger.warning("Closing Redis %s failed: %s", self._component, type(exc).__name__)

    def _wait_for_turn(self) -> None:
        with self._lock:
            if self._try_again_at is None:
                return
            now = time.monotonic()
            if now < self._try_again_at:
                raise RedisPaused(f"Redis {self._component} failed a moment ago.")
            # This caller finds out; the others keep going without Redis until it knows.
            self._try_again_at = now + PAUSE_SECONDS

    def _count_failure(self, started: float, *, timed_out: bool) -> None:
        with self._lock:
            if timed_out:
                if started < self._last_timeout_at:
                    # Open at the same time as a call that was already counted: the same trouble.
                    return
                self._last_timeout_at = time.monotonic()
                self._timeouts_in_a_row += 1
                if self._timeouts_in_a_row < TIMEOUTS_BEFORE_PAUSE:
                    return
            self._try_again_at = time.monotonic() + PAUSE_SECONDS

    def _report(self, exc: Exception) -> None:
        self._tracker.record_failure(logger, exc)
        if self._on_failure is not None:
            self._on_failure(self._component)
