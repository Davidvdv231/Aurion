"""Settings, read from the environment once.

A value that cannot be used is ignored in favour of the default and its variable is listed in
`Settings.unusable`. backend/startup_checks.py decides what happens next.
"""

from __future__ import annotations

import ipaddress
import math
import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

PROJECT_ROOT = Path(__file__).resolve().parent.parent

PRODUCTION_NAMES = frozenset({"prod", "production"})
OTHER_ENVIRONMENTS = frozenset({"development", "dev", "local", "test", "testing", "staging"})
DEFAULT_CORS_ORIGINS = ("http://127.0.0.1:8000", "http://localhost:8000")
REDIS_SCHEMES = frozenset({"redis", "rediss", "unix"})
TRUE_WORDS = frozenset({"1", "true", "yes", "on"})
FALSE_WORDS = frozenset({"0", "false", "no", "off"})


def _dotenv_value(raw: str) -> str:
    value = raw.strip()
    # A line such as `REDIS_URL=   # e.g. redis://...` has no value, only a comment.
    if value.startswith("#"):
        return ""
    if value and value[0] == value[-1] and value[0] in {'"', "'"}:
        return value[1:-1]
    return value.split(" #", 1)[0].rstrip()


def _load_local_env() -> None:
    env_path = PROJECT_ROOT / ".env"
    if not env_path.is_file():
        return

    preexisting_keys = set(os.environ)
    # "utf-8-sig" drops the invisible mark that Notepad puts before the first name.
    for raw_line in env_path.read_text(encoding="utf-8-sig").splitlines():
        line = raw_line.strip().removeprefix("export ").strip()
        key, separator, value = line.partition("=")
        key = key.strip()
        if not separator or not key or key.startswith("#") or key in preexisting_keys:
            continue
        os.environ[key] = _dotenv_value(value)


def _origin(text: str) -> str | None:
    """An origin the way browsers send it, or None when it is not one."""
    if text == "*":
        return text
    parts = urlsplit(text.rstrip("/"))
    if not parts.scheme or not parts.netloc or parts.path or parts.query or parts.fragment:
        return None
    return f"{parts.scheme}://{parts.netloc}".lower()


def _proxy(text: str) -> str | None:
    try:
        ipaddress.ip_network(text, strict=False)
    except ValueError:
        return None
    return text


def _is_redis_url(text: str) -> bool:
    try:
        parts = urlsplit(text)
        usable_port = parts.port is None or parts.port > 0
    except ValueError:
        return False
    return parts.scheme in REDIS_SCHEMES and bool(parts.hostname or parts.path) and usable_port


class _Environment:
    """Reads variables and keeps the names of those that held something unusable."""

    def __init__(self) -> None:
        self._unusable: dict[str, None] = {}

    @property
    def unusable(self) -> tuple[str, ...]:
        return tuple(self._unusable)

    def reject(self, name: str) -> None:
        self._unusable[name] = None

    @staticmethod
    def text(name: str, default: str = "") -> str:
        return os.getenv(name, "").strip() or default

    def number(
        self, name: str, default: float, minimum: float = 0.0, maximum: float = math.inf
    ) -> float:
        raw = self.text(name)
        if not raw:
            return default
        try:
            value = float(raw)
        except ValueError:
            value = math.nan
        if math.isfinite(value) and minimum <= value <= maximum:
            return value
        self.reject(name)
        return default

    def whole(self, name: str, default: int, minimum: int = 0) -> int:
        raw = self.text(name)
        if not raw:
            return default
        try:
            value = int(raw)
        except ValueError:
            value = minimum - 1
        if value >= minimum:
            return value
        self.reject(name)
        return default

    def boolean(self, name: str, default: bool) -> bool:
        word = self.text(name).lower()
        if word in TRUE_WORDS:
            return True
        if word in FALSE_WORDS:
            return False
        if word:
            self.reject(name)
        return default

    def many(self, name: str, read) -> tuple[str, ...]:
        """The usable parts of a comma-separated list."""
        parts = [part.strip() for part in self.text(name).split(",") if part.strip()]
        usable = [value for value in map(read, parts) if value is not None]
        if len(usable) < len(parts):
            self.reject(name)
        return tuple(usable)

    def redis_url(self, name: str) -> str:
        url = self.text(name)
        if not url or _is_redis_url(url):
            return url
        self.reject(name)
        return ""

    def app_env(self) -> str:
        name = self.text("APP_ENV", "development")
        if name.lower() in PRODUCTION_NAMES | OTHER_ENVIRONMENTS:
            return name
        # A typo such as "prodution" must not switch the production safeguards off.
        self.reject("APP_ENV")
        return "production"


@dataclass(frozen=True, slots=True)
class Settings:
    app_env: str
    app_title: str
    version: str
    cors_allow_origins: tuple[str, ...]
    top_cache_ttl_seconds: int
    history_cache_ttl_seconds: int
    blocking_task_timeout_seconds: float
    top_assets_timeout_seconds: float
    executor_max_workers: int
    memory_cache_max_items: int
    memory_cache_sweep_batch_size: int
    rate_limit_window_seconds: int
    rate_limit_max_requests_stat: int  # legacy name; applies to BOTH stat and ml predict buckets
    rate_limit_max_requests_predict: int  # canonical name (defaults to legacy value)
    rate_limit_max_requests_search: int
    rate_limit_max_requests_quotes: int
    # Whether each process counts for itself while Redis is away, instead of answering 503.
    # Read `rate_limits_need_redis` instead: production never does.
    rate_limit_fail_open: bool
    redis_url: str
    redis_prefix: str
    redis_socket_timeout_seconds: float
    trusted_proxy_ips: tuple[str, ...]
    ml_min_validation_windows: int
    ml_min_directional_accuracy: float
    ml_max_mape_vs_baseline: float
    metrics_token: str
    # Calculations are mostly Python, which runs one thread at a time. More threads give no more
    # answers per second; they only make all of them late together.
    compute_max_workers: int = 2
    memory_cache_max_mb: int = 32
    # Empty: rate limits share REDIS_URL with the cache.
    rate_limit_redis_url: str = ""
    # Variables that held something unusable, so the default applies instead.
    unusable: tuple[str, ...] = ()

    @property
    def is_production(self) -> bool:
        return self.app_env.lower() in PRODUCTION_NAMES

    @property
    def rate_limits_need_redis(self) -> bool:
        """Whether requests are refused while the shared counters are out of reach."""
        return self.is_production or not self.rate_limit_fail_open


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    _load_local_env()
    env = _Environment()
    legacy_limit = env.whole("RATE_LIMIT_MAX_REQUESTS_STAT", 30)
    settings = Settings(
        app_env=env.app_env(),
        app_title="Aurion - Market Intelligence API",
        version="0.6.0",
        cors_allow_origins=env.many("CORS_ALLOW_ORIGINS", _origin) or DEFAULT_CORS_ORIGINS,
        top_cache_ttl_seconds=env.whole("TOP_CACHE_TTL_SECONDS", 15 * 60, minimum=30),
        history_cache_ttl_seconds=env.whole("HISTORY_CACHE_TTL_SECONDS", 5 * 60, minimum=30),
        blocking_task_timeout_seconds=env.number(
            "BLOCKING_TASK_TIMEOUT_SECONDS", 15.0, minimum=1.0, maximum=300.0
        ),
        top_assets_timeout_seconds=env.number(
            "TOP_ASSETS_TIMEOUT_SECONDS", 8.0, minimum=1.0, maximum=300.0
        ),
        executor_max_workers=env.whole("EXECUTOR_MAX_WORKERS", 8, minimum=1),
        compute_max_workers=env.whole("COMPUTE_MAX_WORKERS", 2, minimum=1),
        memory_cache_max_items=env.whole("MEMORY_CACHE_MAX_ITEMS", 512, minimum=32),
        memory_cache_max_mb=env.whole("MEMORY_CACHE_MAX_MB", 32, minimum=1),
        memory_cache_sweep_batch_size=env.whole("MEMORY_CACHE_SWEEP_BATCH_SIZE", 64, minimum=1),
        rate_limit_window_seconds=env.whole("RATE_LIMIT_WINDOW_SECONDS", 60, minimum=1),
        rate_limit_max_requests_stat=legacy_limit,
        rate_limit_max_requests_predict=env.whole("RATE_LIMIT_MAX_REQUESTS_PREDICT", legacy_limit),
        rate_limit_max_requests_search=env.whole("RATE_LIMIT_MAX_REQUESTS_SEARCH", 60),
        rate_limit_max_requests_quotes=env.whole("RATE_LIMIT_MAX_REQUESTS_QUOTES", 30),
        rate_limit_fail_open=env.boolean("RATE_LIMIT_FAIL_OPEN", default=True),
        redis_url=env.redis_url("REDIS_URL"),
        rate_limit_redis_url=env.redis_url("RATE_LIMIT_REDIS_URL"),
        redis_prefix=env.text("REDIS_PREFIX", "stock-predictor"),
        redis_socket_timeout_seconds=env.number(
            "REDIS_SOCKET_TIMEOUT_SECONDS", 0.5, minimum=0.05, maximum=10.0
        ),
        trusted_proxy_ips=env.many("TRUSTED_PROXY_IPS", _proxy),
        ml_min_validation_windows=env.whole("ML_MIN_VALIDATION_WINDOWS", 3, minimum=1),
        ml_min_directional_accuracy=env.number("ML_MIN_DIRECTIONAL_ACCURACY", 0.45, maximum=1.0),
        ml_max_mape_vs_baseline=env.number("ML_MAX_MAPE_VS_BASELINE", 1.0),
        metrics_token=env.text("METRICS_TOKEN"),
        unusable=env.unusable,
    )
    return settings
