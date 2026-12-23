"""Say at start what is wrong with the configuration, and refuse to run production on it."""

from __future__ import annotations

import logging

from backend.config import Settings

logger = logging.getLogger("stock_predictor.startup")

# These decide who gets in, how much they may ask, and which forecast they see. The others only
# affect speed, so a default is good enough to keep running on.
SETTINGS_THAT_MATTER = frozenset(
    {
        "APP_ENV",
        "BLOCKING_TASK_TIMEOUT_SECONDS",
        "CORS_ALLOW_ORIGINS",
        "ML_MAX_MAPE_VS_BASELINE",
        "ML_MIN_DIRECTIONAL_ACCURACY",
        "ML_MIN_VALIDATION_WINDOWS",
        "RATE_LIMIT_FAIL_OPEN",
        "RATE_LIMIT_MAX_REQUESTS_PREDICT",
        "RATE_LIMIT_MAX_REQUESTS_QUOTES",
        "RATE_LIMIT_MAX_REQUESTS_SEARCH",
        "RATE_LIMIT_MAX_REQUESTS_STAT",
        "RATE_LIMIT_REDIS_URL",
        "RATE_LIMIT_WINDOW_SECONDS",
        "REDIS_URL",
        "TRUSTED_PROXY_IPS",
    }
)

# Values from the example files that must be replaced before a real deployment.
_TEMPLATE_CORS_ORIGINS = frozenset(
    {
        "https://your-domain.example",
        "http://your-domain.example",
        "https://aurion.example.com",
        "http://aurion.example.com",
    }
)
_TEMPLATE_METRICS_TOKENS = frozenset({"replace-me", "changeme", "change-me", "example-token"})


def check_settings(settings: Settings) -> None:
    logger.info(
        "environment.config",
        extra={
            "app_env": settings.app_env,
            "is_production": settings.is_production,
            "redis_configured": bool(settings.redis_url),
            "rate_limits_need_redis": settings.rate_limits_need_redis,
            "executor_workers": settings.executor_max_workers,
            "compute_workers": settings.compute_max_workers,
        },
    )
    logger.info(
        "quality_gate.thresholds",
        extra={
            "ml_min_validation_windows": settings.ml_min_validation_windows,
            "ml_min_directional_accuracy": settings.ml_min_directional_accuracy,
            "ml_max_mape_vs_baseline": settings.ml_max_mape_vs_baseline,
        },
    )
    for name in settings.unusable:
        # The name only: the value may hold a password.
        logger.warning(
            "settings.unusable_value",
            extra={"setting": name, "detail": "Ignored; the default applies. See .env.example."},
        )
    if settings.is_production:
        _refuse_unsafe_production(settings)


def _refuse_unsafe_production(settings: Settings) -> None:
    unusable = sorted(SETTINGS_THAT_MATTER.intersection(settings.unusable))
    if unusable:
        raise RuntimeError(
            "Production refuses to start with unusable values in: "
            + ", ".join(unusable)
            + ". See .env.example for what each one accepts."
        )
    if not settings.redis_url:
        raise RuntimeError("Production requires REDIS_URL, so that replicas share rate limits.")
    template_origins = _TEMPLATE_CORS_ORIGINS.intersection(settings.cors_allow_origins)
    if template_origins:
        raise RuntimeError(
            "Production refuses to start with unreplaced CORS template origins: "
            + ", ".join(sorted(template_origins))
            + ". Set CORS_ALLOW_ORIGINS to your real deploy domain(s)."
        )
    if settings.metrics_token.lower() in _TEMPLATE_METRICS_TOKENS:
        raise RuntimeError(
            "Production refuses to start with a placeholder METRICS_TOKEN. Generate a real secret."
        )
    if "*" in settings.cors_allow_origins:
        logger.warning(
            "production.cors_wildcard",
            extra={"detail": "CORS allows every origin. List the domains that need access."},
        )
