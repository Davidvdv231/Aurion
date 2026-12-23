from __future__ import annotations

import logging
import re
from pathlib import Path

import conftest
import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import get_settings

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def dotenv(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    def write(text: str, encoding: str = "utf-8") -> None:
        (tmp_path / ".env").write_text(text, encoding=encoding)
        monkeypatch.setattr("backend.config.PROJECT_ROOT", tmp_path)

    return write


# --- The .env file ----------------------------------------------------------


def test_get_settings_loads_values_from_dotenv(dotenv) -> None:
    dotenv("REDIS_PREFIX=test-prefix\nCORS_ALLOW_ORIGINS=http://a,http://b\n")
    settings = get_settings()
    assert settings.redis_prefix == "test-prefix"
    assert settings.cors_allow_origins == ("http://a", "http://b")


def test_real_environment_overrides_dotenv(dotenv, monkeypatch) -> None:
    dotenv("REDIS_PREFIX=dotenv-value\n")
    monkeypatch.setenv("REDIS_PREFIX", "shell-value")
    assert get_settings().redis_prefix == "shell-value"


def test_file_saved_by_notepad_keeps_its_first_setting(dotenv) -> None:
    dotenv("REDIS_PREFIX=first\n", encoding="utf-8-sig")
    assert get_settings().redis_prefix == "first"


def test_untouched_example_file_changes_nothing(dotenv) -> None:
    # Regression: the comment behind an empty value became the value. METRICS_TOKEN was a sentence
    # from this repository, and an address in the comment became a trusted proxy.
    defaults = get_settings()
    get_settings.cache_clear()
    dotenv((ROOT / ".env.example").read_text(encoding="utf-8"))
    settings = get_settings()
    assert settings.metrics_token == ""
    assert settings.redis_url == ""
    assert settings.trusted_proxy_ips == ()
    assert set(settings.cors_allow_origins) == set(defaults.cors_allow_origins)
    for name in defaults.__slots__:
        if name != "cors_allow_origins":
            assert getattr(settings, name) == getattr(defaults, name), name


# --- Every setting is known everywhere ----------------------------------------


def _settings_read_by_the_code() -> set[str]:
    source = (ROOT / "backend" / "config.py").read_text(encoding="utf-8")
    return set(re.findall(r'"([A-Z][A-Z0-9]*_[A-Z0-9_]+)"', source))


def test_settings_are_documented_and_cleared_between_tests() -> None:
    names = _settings_read_by_the_code()
    example = set(re.findall(r"^([A-Z_]+)=", (ROOT / ".env.example").read_text("utf-8"), re.M))
    assert "RATE_LIMIT_WINDOW_SECONDS" in names
    assert names == set(conftest.APP_ENV_VARS)
    assert names - example == {"RATE_LIMIT_MAX_REQUESTS_STAT"}


def test_kubernetes_config_only_sets_what_the_code_reads() -> None:
    text = (ROOT / "infra" / "k8s" / "configmap.yaml").read_text(encoding="utf-8")
    configured = set(re.findall(r"^  ([A-Z_]+):", text, re.M))
    assert configured and configured <= _settings_read_by_the_code()


# --- Values that make no sense -------------------------------------------------

UNUSABLE = [
    ("RATE_LIMIT_MAX_REQUESTS_PREDICT", "100/min"),
    ("RATE_LIMIT_MAX_REQUESTS_PREDICT", "-1"),
    ("RATE_LIMIT_WINDOW_SECONDS", "0"),
    ("RATE_LIMIT_FAIL_OPEN", "maybe"),
    ("BLOCKING_TASK_TIMEOUT_SECONDS", "30s"),
    ("BLOCKING_TASK_TIMEOUT_SECONDS", "inf"),
    ("COMPUTE_MAX_WORKERS", "0"),
    ("ML_MIN_DIRECTIONAL_ACCURACY", "55"),
    ("TRUSTED_PROXY_IPS", "10.0.0.0/8,ingress.internal"),
    ("CORS_ALLOW_ORIGINS", "https://aurion.example/app"),
    ("CORS_ALLOW_ORIGINS", "aurion.example"),
    ("REDIS_URL", "localhost:6379"),
    ("REDIS_URL", "redis://"),
    ("RATE_LIMIT_REDIS_URL", "http://redis"),
    ("APP_ENV", "prodution"),
]


@pytest.mark.parametrize(("name", "value"), UNUSABLE)
def test_unusable_value_is_named_and_not_used(monkeypatch, name, value) -> None:
    monkeypatch.setenv(name, value)
    assert get_settings().unusable == (name,)


@pytest.mark.parametrize("value", ["", "   "])
def test_empty_value_means_the_default(monkeypatch, value) -> None:
    monkeypatch.setenv("RATE_LIMIT_WINDOW_SECONDS", value)
    settings = get_settings()
    assert settings.rate_limit_window_seconds == 60
    assert settings.unusable == ()


def test_negative_limit_does_not_switch_the_limit_off(monkeypatch) -> None:
    monkeypatch.setenv("RATE_LIMIT_MAX_REQUESTS_PREDICT", "-1")
    assert get_settings().rate_limit_max_requests_predict == 30


def test_usable_part_of_a_list_is_kept(monkeypatch) -> None:
    monkeypatch.setenv("TRUSTED_PROXY_IPS", "10.0.0.0/8, nonsense, 192.168.1.10")
    monkeypatch.setenv("CORS_ALLOW_ORIGINS", "https://Aurion.example/, capacitor://localhost")
    settings = get_settings()
    assert settings.trusted_proxy_ips == ("10.0.0.0/8", "192.168.1.10")
    # A trailing slash or capital would never match what a browser sends.
    assert settings.cors_allow_origins == ("https://aurion.example", "capacitor://localhost")


def test_development_warns_with_the_name_and_never_the_value(monkeypatch, caplog) -> None:
    monkeypatch.setenv("REDIS_URL", "hunter2@localhost")
    with caplog.at_level(logging.WARNING, logger="stock_predictor"):
        with TestClient(create_app()) as client:
            assert client.get("/api/health").status_code == 200
    warned = [record.setting for record in caplog.records if hasattr(record, "setting")]
    assert warned == ["REDIS_URL"]
    assert "hunter2" not in caplog.text


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("RATE_LIMIT_MAX_REQUESTS_PREDICT", "100/min"),
        ("TRUSTED_PROXY_IPS", "ingress"),
        ("REDIS_URL", "hunter2@localhost"),
        ("BLOCKING_TASK_TIMEOUT_SECONDS", "30s"),
    ],
)
def test_production_refuses_a_value_that_matters(monkeypatch, name, value) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("REDIS_URL", "redis://unit-test")
    monkeypatch.setenv(name, value)
    with pytest.raises(RuntimeError, match=name) as refused:
        with TestClient(create_app()):
            pass
    assert value not in str(refused.value)


def test_misspelt_environment_is_treated_as_production(monkeypatch) -> None:
    monkeypatch.setenv("APP_ENV", "prodution")
    assert get_settings().is_production is True
    with pytest.raises(RuntimeError, match="APP_ENV"):
        with TestClient(create_app()):
            pass


# --- Rate limits without Redis ---------------------------------------------------


@pytest.mark.parametrize(
    ("environment", "fail_open", "needs_redis"),
    [
        ("development", None, False),
        ("development", "true", False),
        ("development", "false", True),
        ("production", None, True),
        ("production", "false", True),
        # Production never trades its limits for uptime, whatever the setting says.
        ("production", "true", True),
    ],
)
def test_limits_need_redis_in_production_and_where_asked(
    monkeypatch, environment, fail_open, needs_redis
) -> None:
    monkeypatch.setenv("APP_ENV", environment)
    if fail_open is not None:
        monkeypatch.setenv("RATE_LIMIT_FAIL_OPEN", fail_open)
    assert get_settings().rate_limits_need_redis is needs_redis
