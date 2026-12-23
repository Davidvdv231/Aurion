from __future__ import annotations

import os
import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

with patch("backend.config._load_local_env"):
    # The module also constructs a global app during import, before fixtures run.
    from backend.app import create_app

from backend.config import get_settings
from backend.services import exchange_rates

APP_ENV_VARS = [
    "APP_ENV",
    "BLOCKING_TASK_TIMEOUT_SECONDS",
    "COMPUTE_MAX_WORKERS",
    "CORS_ALLOW_ORIGINS",
    "EXECUTOR_MAX_WORKERS",
    "HISTORY_CACHE_TTL_SECONDS",
    "MEMORY_CACHE_MAX_ITEMS",
    "MEMORY_CACHE_MAX_MB",
    "MEMORY_CACHE_SWEEP_BATCH_SIZE",
    "METRICS_TOKEN",
    "REDIS_URL",
    "REDIS_PREFIX",
    "REDIS_SOCKET_TIMEOUT_SECONDS",
    "RATE_LIMIT_MAX_REQUESTS_SEARCH",
    "RATE_LIMIT_MAX_REQUESTS_QUOTES",
    "RATE_LIMIT_FAIL_OPEN",
    "RATE_LIMIT_REDIS_URL",
    "TOP_CACHE_TTL_SECONDS",
    "TOP_ASSETS_TIMEOUT_SECONDS",
    "RATE_LIMIT_WINDOW_SECONDS",
    "RATE_LIMIT_MAX_REQUESTS_STAT",
    "RATE_LIMIT_MAX_REQUESTS_PREDICT",
    "TRUSTED_PROXY_IPS",
    "ML_MIN_VALIDATION_WINDOWS",
    "ML_MIN_DIRECTIONAL_ACCURACY",
    "ML_MAX_MAPE_VS_BASELINE",
]


@pytest.fixture(autouse=True)
def clear_settings_cache(monkeypatch, tmp_path) -> None:
    # Tests must never inherit the developer's real .env (including secrets).
    monkeypatch.setattr("backend.config.PROJECT_ROOT", tmp_path)
    get_settings.cache_clear()
    originals = {name: os.environ.get(name) for name in APP_ENV_VARS}
    for name in APP_ENV_VARS:
        os.environ.pop(name, None)

    yield

    get_settings.cache_clear()
    for name in APP_ENV_VARS:
        os.environ.pop(name, None)
    for name, value in originals.items():
        if value is not None:
            os.environ[name] = value


@pytest.fixture(autouse=True)
def forget_exchange_rates() -> None:
    exchange_rates._rate_cache.clear()
    yield
    exchange_rates._rate_cache.clear()


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.delenv("REDIS_URL", raising=False)
    monkeypatch.delenv("TRUSTED_PROXY_IPS", raising=False)
    app = create_app()
    with TestClient(app) as test_client:
        yield test_client
