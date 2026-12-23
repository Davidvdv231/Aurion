"""How often one client may ask. Counted in Redis, so all replicas share one count.

While Redis is away, production refuses requests, because with N replicas a client could otherwise get
N times its limit. Elsewhere the process counts for itself, unless RATE_LIMIT_FAIL_OPEN=false.
"""

from __future__ import annotations

import time
from collections import OrderedDict, deque
from itertools import islice
from threading import Lock
from typing import Final
from uuid import uuid4

from fastapi import Request as FastAPIRequest
from redis.exceptions import RedisError

from backend.config import Settings
from backend.errors import ServiceError
from backend.models import EngineType
from backend.services.client_address import client_identifier, parse_networks
from backend.services.metrics import Metrics
from backend.services.redis_health import RedisLink

# A sliding window in a sorted set. A key that holds something else is dropped, because otherwise
# every request of that client would fail until the key expires.
REDIS_RATE_LIMIT_SCRIPT: Final = """
local kind = redis.call('TYPE', KEYS[1]).ok
if kind ~= 'zset' and kind ~= 'none' then
  redis.call('DEL', KEYS[1])
end
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1])
local cost = tonumber(ARGV[6])
if redis.call('ZCARD', KEYS[1]) + cost > tonumber(ARGV[2]) then
  return 0
end
for unit = 1, cost do
  redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4] .. ':' .. unit)
end
redis.call('EXPIRE', KEYS[1], ARGV[5])
return 1
"""

MAX_CLIENTS: Final = 10_000
# How many of the longest-idle clients to look at for one that has not used up its limit.
EVICTION_CANDIDATES: Final = 64


class InMemoryRateLimiter:
    """Sliding windows for the clients that were allowed something most recently.

    `cost` is how much of the limit one request uses. A refused request uses nothing.
    """

    def __init__(self, max_clients: int = MAX_CLIENTS) -> None:
        # Times of allowed requests, once per unit of cost, ordered by each client's latest one.
        self._clients: OrderedDict[str, deque[float]] = OrderedDict()
        self._max_clients = max_clients
        self._lock = Lock()

    def __len__(self) -> int:
        with self._lock:
            return len(self._clients)

    def allow_request(self, key: str, window_seconds: int, limit: int, cost: int = 1) -> bool:
        now = time.monotonic()
        with self._lock:
            self._forget_idle(now - window_seconds)
            times = self._clients.get(key)
            if times is None:
                self._make_room(limit)
                times = self._clients[key] = deque()
            while times and times[0] <= now - window_seconds:
                times.popleft()
            if len(times) + cost > limit:
                return False
            times.extend([now] * cost)
            self._clients.move_to_end(key)
            return True

    def _forget_idle(self, window_start: float) -> None:
        while self._clients:
            key, times = next(iter(self._clients.items()))
            if times and times[-1] > window_start:
                return
            del self._clients[key]

    def _make_room(self, limit: int) -> None:
        """Forget one client when full, if possible one whose limit is not used up.

        Turning new clients away instead would let anybody with many addresses lock everyone out.
        """
        if len(self._clients) < self._max_clients:
            return
        candidates = list(islice(self._clients.items(), EVICTION_CANDIDATES))
        with_quota_left = (key for key, times in candidates if len(times) < limit)
        del self._clients[next(with_quota_left, candidates[0][0])]


class RateLimiter:
    def __init__(self, settings: Settings, metrics: Metrics | None = None) -> None:
        self._settings = settings
        self._trusted_proxies = parse_networks(settings.trusted_proxy_ips)
        self._memory = InMemoryRateLimiter()
        self._redis: RedisLink | None = None
        url = settings.rate_limit_redis_url or settings.redis_url
        if url:
            self._redis = RedisLink(
                url,
                "rate_limit",
                timeout_seconds=settings.redis_socket_timeout_seconds,
                on_failure=(metrics or Metrics()).redis_failures.add,
            )
            self._script = self._redis.register_script(REDIS_RATE_LIMIT_SCRIPT)

    @property
    def redis_status(self) -> str:
        if self._redis is None:
            return "not_configured"
        return "connected" if self._redis.available else "unavailable"

    def redis_ping(self) -> str:
        """Ask Redis now, unless it failed a moment ago, and return the status."""
        if self._redis is not None and not self._redis.ping():
            return "unavailable"
        return self.redis_status

    def check_backend(self) -> None:
        """Refuse to start production without the Redis that counts requests."""
        is_connected = self.redis_ping() == "connected"
        if self._settings.is_production and not is_connected:
            raise RuntimeError(
                "Production requires Redis for rate limiting, and it is unavailable."
            )

    def close(self) -> None:
        if self._redis is not None:
            self._redis.close()

    def _client_identifier(self, request: FastAPIRequest) -> str:
        return client_identifier(
            request.client.host if request.client else None,
            request.headers.getlist("x-forwarded-for"),
            self._trusted_proxies,
        )

    def _is_allowed(self, key: str, window_seconds: int, limit: int, cost: int) -> bool:
        if self._redis is not None:
            try:
                return self._ask_redis(self._redis, key, window_seconds, limit, cost)
            except RedisError as exc:
                if self._settings.rate_limits_need_redis:
                    raise _backend_unavailable() from exc
        elif self._settings.rate_limits_need_redis:
            raise _backend_unavailable()
        return self._memory.allow_request(key, window_seconds, limit, cost)

    def _ask_redis(
        self, redis: RedisLink, key: str, window_seconds: int, limit: int, cost: int
    ) -> bool:
        now_ms = int(time.time() * 1000)
        name = f"{self._settings.redis_prefix}:rate-limit:{key}"
        arguments: list[str | int] = [
            now_ms - window_seconds * 1000,
            limit,
            now_ms,
            f"{now_ms}:{uuid4().hex}",
            window_seconds,
            cost,
        ]
        return bool(redis.call(lambda _client: self._script(keys=[name], args=arguments)))

    def _enforce(
        self, request: FastAPIRequest, bucket: str, limit: int, what: str, cost: int = 1
    ) -> None:
        window_seconds = self._settings.rate_limit_window_seconds
        if limit <= 0:
            return
        if self._is_allowed(
            f"{bucket}:{self._client_identifier(request)}",
            window_seconds=window_seconds,
            limit=limit,
            cost=cost,
        ):
            return
        raise ServiceError(
            status_code=429,
            code="rate_limited",
            message=f"Too many {what}. Max {limit} per {window_seconds}s.",
            retryable=True,
        )

    def enforce_predict_limit(self, request: FastAPIRequest, engine: EngineType) -> None:
        # The limit applies to each engine on its own. The legacy
        # ``rate_limit_max_requests_stat`` variable still sets it when the newer name is absent.
        limit = self._settings.rate_limit_max_requests_predict
        self._enforce(request, engine, limit, f"requests for engine={engine}")

    def enforce_search_limit(self, request: FastAPIRequest) -> None:
        limit = self._settings.rate_limit_max_requests_search
        self._enforce(request, "search", limit, "search requests")

    def enforce_quotes_limit(self, request: FastAPIRequest, assets: int) -> None:
        # Per asset, because each one can cost a download, or several for an unknown symbol.
        limit = self._settings.rate_limit_max_assets_quotes
        self._enforce(request, "quotes", limit, "assets asked for", cost=assets)


def _backend_unavailable() -> ServiceError:
    return ServiceError(
        status_code=503,
        code="rate_limit_backend_unavailable",
        message="Rate limit backend unavailable.",
        retryable=True,
    )
