"""Counters for this process. They start at zero with every restart.

Every label value comes from a short list in the code, never from a request: a symbol or address as
a label would make the number of time series grow without end.
"""

from __future__ import annotations

import statistics
import threading
from collections import defaultdict
from typing import Final

KEPT_LATENCIES: Final = 1000


class Counter:
    def __init__(self, name: str, help_text: str, *labels: str) -> None:
        self.name = name
        self._help = help_text
        self._labels = labels
        self._lock = threading.Lock()
        self._counts: dict[tuple[str, ...], float] = defaultdict(float)

    def add(self, *values: str, amount: float = 1) -> None:
        if len(values) != len(self._labels):
            raise ValueError(f"{self.name} takes the labels {self._labels}")
        with self._lock:
            self._counts[values] += amount

    def counts(self) -> dict[tuple[str, ...], float]:
        with self._lock:
            return dict(self._counts)

    def total(self) -> int:
        return int(sum(self.counts().values()))

    def nested(self) -> dict[str, dict[str, int]]:
        """For counters with two labels: {first: {second: count}}."""
        grouped: dict[str, dict[str, int]] = defaultdict(dict)
        for (first, second), count in sorted(self.counts().items()):
            grouped[first][second] = int(count)
        return dict(grouped)

    def samples(self, suffix: str = "") -> list[str]:
        return [
            f"{self.name}{suffix}{_label_text(self._labels, values)} {_number(count)}"
            for values, count in sorted(self.counts().items())
        ]

    def exposition(self, when_empty: str = "") -> list[str]:
        samples = self.samples() or ([when_empty] if when_empty else [])
        return [f"# HELP {self.name} {self._help}", f"# TYPE {self.name} counter", *samples, ""]


class Duration:
    """How often something ran and how long it took in all, per label."""

    def __init__(self, name: str, help_text: str, *labels: str) -> None:
        self._name = name
        self._help = help_text
        self._seconds = Counter(name, help_text, *labels)
        self._runs = Counter(name, help_text, *labels)

    def add(self, *values: str, seconds: float) -> None:
        self._seconds.add(*values, amount=seconds)
        self._runs.add(*values)

    def exposition(self) -> list[str]:
        head = [f"# HELP {self._name} {self._help}", f"# TYPE {self._name} summary"]
        return [*head, *self._seconds.samples("_sum"), *self._runs.samples("_count"), ""]


def _label_text(names: tuple[str, ...], values: tuple[str, ...]) -> str:
    pairs = ",".join(f'{name}="{value}"' for name, value in zip(names, values, strict=True))
    return f"{{{pairs}}}" if pairs else ""


def _number(value: float) -> str:
    return str(int(value)) if value == int(value) else f"{value:.6f}"


def _gauge(name: str, help_text: str, *samples: str) -> list[str]:
    return [f"# HELP {name} {help_text}", f"# TYPE {name} gauge", *samples, ""]


class Metrics:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._latencies: list[float] = []
        self.predictions = Counter(
            "aurion_predictions_total",
            "Total predictions served",
            "engine_requested",
            "engine_used",
            "degraded",
        )
        self.fallbacks = Counter(
            "aurion_fallbacks_total", "Total fallback events", "degradation_code"
        )
        self.rate_limited = Counter("aurion_rate_limit_429_total", "Total 429 rate-limit responses")
        self.errors = Counter("aurion_errors_total", "Error answers by code, 4xx and 5xx", "code")
        self.http_requests = Counter(
            "aurion_http_requests_total", "HTTP answers by route and status", "route", "status"
        )
        self.http_duration = Duration(
            "aurion_http_request_duration_seconds", "Time to answer, by route", "route"
        )
        self.provider_requests = Counter(
            "aurion_provider_requests_total",
            "Lookups at outside providers by how they ended",
            "provider",
            "outcome",
        )
        self.provider_duration = Duration(
            "aurion_provider_request_duration_seconds", "Time spent on provider lookups", "provider"
        )
        self.cache_lookups = Counter(
            "aurion_cache_lookups_total",
            "Cache lookups by where the answer was found",
            "cache",
            "result",
        )
        self.shared_requests = Counter(
            "aurion_shared_requests_total",
            "Requests that joined work already under way for somebody else",
            "work",
        )
        self.quotes = Counter("aurion_quotes_total", "Market rows by outcome", "outcome")
        self.redis_failures = Counter(
            "aurion_redis_failures_total", "Failed Redis calls", "component"
        )

    def record_prediction(
        self,
        engine_requested: str,
        engine_used: str,
        total_ms: float,
        degraded: bool = False,
        degradation_code: str | None = None,
    ) -> None:
        self.predictions.add(engine_requested, engine_used, "true" if degraded else "false")
        if degraded and degradation_code:
            self.fallbacks.add(degradation_code)
        with self._lock:
            self._latencies = [*self._latencies[1 - KEPT_LATENCIES :], total_ms]

    def record_error(self, code: str) -> None:
        self.errors.add(code)
        if code == "rate_limited":
            self.rate_limited.add()

    def record_provider(self, provider: str, outcome: str, seconds: float) -> None:
        self.provider_requests.add(provider, outcome)
        self.provider_duration.add(provider, seconds=seconds)

    def record_http(self, route: str, status: int, seconds: float) -> None:
        self.http_requests.add(route, str(status))
        self.http_duration.add(route, seconds=seconds)

    def _percentile_ms(self, share: float) -> float:
        with self._lock:
            ordered = sorted(self._latencies)
        return ordered[min(int(len(ordered) * share), len(ordered) - 1)] if ordered else 0.0

    def _predictions_by(self, label: int) -> dict[str, int]:
        totals: dict[str, int] = defaultdict(int)
        for values, count in self.predictions.counts().items():
            totals[values[label]] += int(count)
        return dict(totals)

    def snapshot(self) -> dict:
        with self._lock:
            average = statistics.mean(self._latencies) if self._latencies else 0.0
        return {
            "predictions_total": self.predictions.total(),
            "predictions_by_engine": self._predictions_by(1),
            "predictions_by_requested_engine": self._predictions_by(0),
            "fallbacks_total": self.fallbacks.total(),
            "fallbacks_by_code": _by_name(self.fallbacks),
            "rate_limit_429_total": self.rate_limited.total(),
            "avg_prediction_ms": round(average, 1),
            "p95_prediction_ms": round(self._percentile_ms(0.95), 1),
            "errors_by_code": _by_name(self.errors),
            "provider_requests": self.provider_requests.nested(),
            "cache_lookups": self.cache_lookups.nested(),
            "shared_requests": _by_name(self.shared_requests),
            "quotes_by_outcome": _by_name(self.quotes),
            "redis_failures": _by_name(self.redis_failures),
        }

    def _latency_exposition(self) -> list[str]:
        name = "aurion_prediction_duration_seconds"
        quantiles = (
            f'{name}{{quantile="{share}"}} {round(self._percentile_ms(share) / 1000, 6)}'
            for share in (0.5, 0.95, 0.99)
        )
        return [
            f"# HELP {name} Prediction request duration",
            f"# TYPE {name} summary",
            *quantiles,
            "",
        ]

    def prometheus_exposition(
        self,
        *,
        uptime_seconds: int = 0,
        cache_size: int = 0,
        cache_bytes: int = 0,
        redis_available: dict[str, bool] | None = None,
    ) -> str:
        """Everything in the Prometheus text format."""
        sections = [
            self.predictions.exposition(
                'aurion_predictions_total{engine_requested="none",engine_used="none",'
                'degraded="false"} 0'
            ),
            self.fallbacks.exposition('aurion_fallbacks_total{degradation_code="none"} 0'),
            self._latency_exposition(),
            self.errors.exposition(),
            self.rate_limited.exposition("aurion_rate_limit_429_total 0"),
            self.http_requests.exposition(),
            self.http_duration.exposition(),
            self.provider_requests.exposition(),
            self.provider_duration.exposition(),
            self.cache_lookups.exposition(),
            self.shared_requests.exposition(),
            self.quotes.exposition(),
            self.redis_failures.exposition(),
            _gauge(
                "aurion_redis_available",
                "1 when the last call to Redis got through",
                *(
                    f'aurion_redis_available{{component="{component}"}} {int(available)}'
                    for component, available in sorted((redis_available or {}).items())
                ),
            ),
            _gauge(
                "aurion_cache_size",
                "Current cache size",
                f'aurion_cache_size{{layer="memory"}} {cache_size}',
            ),
            _gauge(
                "aurion_cache_bytes",
                "Bytes held by the cache in this process",
                f'aurion_cache_bytes{{layer="memory"}} {cache_bytes}',
            ),
            _gauge(
                "aurion_uptime_seconds", "Process uptime", f"aurion_uptime_seconds {uptime_seconds}"
            ),
        ]
        return "\n".join(line for section in sections for line in section)


def _by_name(counter: Counter) -> dict[str, int]:
    return {values[0]: int(count) for values, count in counter.counts().items()}
