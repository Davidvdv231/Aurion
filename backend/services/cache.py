"""A small cache in this process, backed by Redis when there is one."""

from __future__ import annotations

import json
import logging
import math
import time
from collections import OrderedDict
from threading import Lock
from typing import Any

from redis.exceptions import RedisError

from backend.config import Settings
from backend.services.metrics import Metrics
from backend.services.redis_health import RedisLink

logger = logging.getLogger("stock_predictor.cache")

BYTES_PER_MB = 1_000_000


class InMemoryTTLCache:
    """Least recently used entries leave first, once there are too many or they take too much room."""

    def __init__(
        self, *, max_items: int, sweep_every_sets: int = 64, max_bytes: float = math.inf
    ) -> None:
        # key -> (expires at, value, size)
        self._items: OrderedDict[str, tuple[float, Any, int]] = OrderedDict()
        self._lock = Lock()
        self._max_items = max_items
        self._max_bytes = max_bytes
        self._bytes = 0
        self._sweep_every_sets = max(1, sweep_every_sets)
        self._set_operations = 0

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)

    @property
    def size_bytes(self) -> int:
        with self._lock:
            return self._bytes

    def get(self, key: str) -> Any | None:
        with self._lock:
            item = self._items.get(key)
            if item is None:
                return None
            expires_at, value, _size = item
            if expires_at <= time.monotonic():
                self._drop(key)
                return None
            self._items.move_to_end(key)
            return value

    def set(self, key: str, value: Any, ttl_seconds: float, *, size_bytes: int = 0) -> None:
        with self._lock:
            self._drop(key)
            if size_bytes > self._max_bytes:
                return
            self._items[key] = (time.monotonic() + ttl_seconds, value, size_bytes)
            self._bytes += size_bytes
            self._set_operations += 1
            if self._is_too_full() or self._set_operations >= self._sweep_every_sets:
                self._drop_expired()
                self._set_operations = 0
            while self._is_too_full():
                self._drop(next(iter(self._items)))

    def _is_too_full(self) -> bool:
        return len(self._items) > self._max_items or self._bytes > self._max_bytes

    def _drop(self, key: str) -> None:
        item = self._items.pop(key, None)
        if item is not None:
            self._bytes -= item[2]

    def _drop_expired(self) -> None:
        now = time.monotonic()
        for key in [key for key, item in self._items.items() if item[0] <= now]:
            self._drop(key)


class CacheBackend:
    """Values are kept as JSON text, in memory as in Redis.

    That makes their size known and small (a two-year history is about 50 kB of text and three times
    that as Python lists), and every reader gets a copy of its own.
    """

    def __init__(self, settings: Settings, metrics: Metrics | None = None) -> None:
        self._memory = InMemoryTTLCache(
            max_items=settings.memory_cache_max_items,
            max_bytes=settings.memory_cache_max_mb * BYTES_PER_MB,
            sweep_every_sets=settings.memory_cache_sweep_batch_size,
        )
        self._prefix = settings.redis_prefix
        self._metrics = metrics or Metrics()
        self._redis: RedisLink | None = None
        if settings.redis_url:
            self._redis = RedisLink(
                settings.redis_url,
                "cache",
                timeout_seconds=settings.redis_socket_timeout_seconds,
                on_failure=self._metrics.redis_failures.add,
            )

    @property
    def memory_size(self) -> int:
        return len(self._memory)

    @property
    def memory_bytes(self) -> int:
        return self._memory.size_bytes

    @property
    def redis_status(self) -> str:
        """What the last call showed: 'connected', 'unavailable' or 'not_configured'."""
        if self._redis is None:
            return "not_configured"
        return "connected" if self._redis.available else "unavailable"

    def redis_ping(self) -> str:
        """Ask Redis now, unless it failed a moment ago, and return the status."""
        if self._redis is not None and not self._redis.ping():
            return "unavailable"
        return self.redis_status

    def get_json(self, key: str) -> Any | None:
        text = self._memory.get(key)
        if text is not None:
            value, found_in = _parsed(text, key), "memory"
        else:
            value, found_in = self._read_redis(key), "redis"
        # The part before the first colon names the kind of entry: "history", "refused", ...
        kind = key.partition(":")[0]
        self._metrics.cache_lookups.add(kind, "miss" if value is None else found_in)
        return value

    def set_json(self, key: str, value: Any, ttl_seconds: int) -> None:
        try:
            text = json.dumps(value, separators=(",", ":"))
        except (TypeError, ValueError) as exc:
            logger.warning("Cannot cache %s: %s", key, exc)
            return
        self._memory.set(key, text, ttl_seconds, size_bytes=len(text))
        if self._redis is None:
            return
        try:
            self._redis.call(lambda client: client.setex(self._namespaced(key), ttl_seconds, text))
        except RedisError:
            logger.debug("Kept %s in this process only", key)

    def close(self) -> None:
        if self._redis is not None:
            self._redis.close()

    def _namespaced(self, key: str) -> str:
        return f"{self._prefix}:cache:{key}"

    def _read_redis(self, key: str) -> Any | None:
        """The stored value, which also stays in this process for the time it has left."""
        if self._redis is None:
            return None
        name = self._namespaced(key)
        try:
            raw = self._redis.call(lambda client: client.get(name))
            text = raw.decode("utf-8") if isinstance(raw, bytes) else raw
            if not isinstance(text, str):
                return None
            value = _parsed(text, key)
            if value is None:
                return None
            seconds_left = self._redis.call(lambda client: client.ttl(name))
        except RedisError:
            return None
        except UnicodeDecodeError:
            logger.warning("Ignoring undecodable data in Redis for key=%s", key)
            return None
        if isinstance(seconds_left, int) and seconds_left > 0:
            self._memory.set(key, text, seconds_left, size_bytes=len(text))
        return value


def _parsed(text: str, key: str) -> Any | None:
    try:
        return json.loads(text)
    except (ValueError, RecursionError):
        logger.warning("Ignoring invalid JSON in the cache for key=%s", key)
        return None
