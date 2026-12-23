"""One JSON object per log line, each carrying the id of the request it belongs to."""

from __future__ import annotations

import json
import logging
from contextvars import ContextVar
from typing import Final

# Follows a request into the tasks and threads that work for it.
current_request_id: ContextVar[str | None] = ContextVar("current_request_id", default=None)

# Only these extras are printed, so a stray `extra=` can never leak a secret.
PRINTED_FIELDS: Final = frozenset(
    {
        "app_env",
        "boot_ms",
        "code",
        "detail",
        "duration_ms",
        "compute_workers",
        "executor_workers",
        "failed",
        "is_production",
        "ml_max_mape_vs_baseline",
        "ml_min_directional_accuracy",
        "ml_min_validation_windows",
        "outcome",
        "provider",
        "rate",
        "rate_limits_need_redis",
        "redis_configured",
        "request_id",
        "requested",
        "route",
        "setting",
        "source",
        "status",
        "symbol",
    }
)


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        request_id = current_request_id.get()
        entry: dict[str, object] = {
            "ts": self.formatTime(record, self.datefmt),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
            **({"request_id": request_id} if request_id else {}),
            **{
                key: value
                for key, value in record.__dict__.items()
                if key in PRINTED_FIELDS or key.startswith("prediction_")
            },
        }
        if record.exc_info and record.exc_info[0] is not None:
            entry["exc"] = self.formatException(record.exc_info)
        # json.dumps escapes line breaks, so text from outside cannot forge a second line.
        return json.dumps(entry, default=str)


def configure_logging() -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    logging.basicConfig(level=logging.INFO, handlers=[handler])
