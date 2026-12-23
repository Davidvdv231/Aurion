from __future__ import annotations

import re

import pytest

from backend.services.metrics import Counter, Metrics


@pytest.fixture
def degraded() -> Metrics:
    metrics = Metrics()
    metrics.record_prediction(
        engine_requested="ml",
        engine_used="stat_fallback",
        total_ms=120.0,
        degraded=True,
        degradation_code="model_quality_insufficient",
    )
    return metrics


def test_snapshot_tracks_requested_and_used_engines(degraded: Metrics) -> None:
    degraded.record_prediction(engine_requested="stat", engine_used="stat", total_ms=80.0)
    snapshot = degraded.snapshot()
    assert snapshot["predictions_total"] == 2
    assert snapshot["predictions_by_engine"] == {"stat_fallback": 1, "stat": 1}
    assert snapshot["predictions_by_requested_engine"] == {"ml": 1, "stat": 1}
    assert snapshot["fallbacks_total"] == 1
    assert snapshot["fallbacks_by_code"] == {"model_quality_insufficient": 1}
    assert snapshot["avg_prediction_ms"] == 100.0


def test_prometheus_exposition_preserves_requested_engine_label(degraded: Metrics) -> None:
    body = degraded.prometheus_exposition(uptime_seconds=42, cache_size=7)
    assert (
        'aurion_predictions_total{engine_requested="ml",engine_used="stat_fallback",degraded="true"} 1'
        in body
    )
    assert 'aurion_fallbacks_total{degradation_code="model_quality_insufficient"} 1' in body
    assert 'aurion_cache_size{layer="memory"} 7' in body
    assert "aurion_uptime_seconds 42" in body


def test_exposition_is_valid_line_by_line(degraded: Metrics) -> None:
    degraded.record_provider("yfinance", "ok", 0.25)
    degraded.record_http("/api/predict", 200, 0.5)
    degraded.cache_lookups.add("history", "miss")
    body = degraded.prometheus_exposition(redis_available={"cache": False})
    sample = re.compile(r'[a-z_0-9]+(\{[a-z_]+="[^"]*"(,[a-z_]+="[^"]*")*\})? [0-9.]+')
    names = [line.split()[2] for line in body.splitlines() if line.startswith("# TYPE")]
    assert len(names) == len(set(names))
    for line in body.splitlines():
        assert not line or line.startswith("# ") or sample.fullmatch(line), line
    assert 'aurion_provider_request_duration_seconds_sum{provider="yfinance"} 0.250000' in body
    assert 'aurion_provider_request_duration_seconds_count{provider="yfinance"} 1' in body
    assert 'aurion_redis_available{component="cache"} 0' in body


def test_only_recent_latencies_are_kept() -> None:
    metrics = Metrics()
    for _ in range(1_500):
        metrics.record_prediction("stat", "stat", 10.0)
    metrics.record_prediction("stat", "stat", 10.0)
    assert len(metrics._latencies) == 1_000


def test_counter_refuses_a_wrong_number_of_labels() -> None:
    with pytest.raises(ValueError, match="aurion_test"):
        Counter("aurion_test", "Test", "route").add("one", "two")
