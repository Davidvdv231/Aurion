"""The in-process cache: bounded by size, and never a way to change what others read."""

from __future__ import annotations

import json
from dataclasses import replace

import numpy as np
import pandas as pd

from backend.config import get_settings
from backend.services.cache import CacheBackend, InMemoryTTLCache
from backend.services.market_data import fetch_close_prices
from backend.services.yahoo import DailyBars


def test_oldest_entries_make_room_when_the_size_runs_out() -> None:
    cache = InMemoryTTLCache(max_items=100, max_bytes=100)
    for name in ("one", "two", "three"):
        cache.set(name, name, 60, size_bytes=40)
    assert cache.get("one") is None
    assert (cache.get("two"), cache.get("three")) == ("two", "three")
    assert cache.size_bytes == 80


def test_replacing_or_expiring_an_entry_gives_its_size_back() -> None:
    cache = InMemoryTTLCache(max_items=100, max_bytes=100)
    cache.set("a", 1, 60, size_bytes=60)
    cache.set("a", 2, 60, size_bytes=30)
    cache.set("b", 1, 0, size_bytes=30)
    assert cache.get("b") is None
    assert cache.size_bytes == 30


def test_entry_larger_than_the_whole_cache_is_not_kept() -> None:
    cache = InMemoryTTLCache(max_items=100, max_bytes=100)
    cache.set("small", 1, 60, size_bytes=10)
    cache.set("huge", 1, 60, size_bytes=101)
    assert cache.get("huge") is None
    assert cache.get("small") == 1


def test_reader_cannot_change_what_the_next_reader_gets() -> None:
    cache = CacheBackend(get_settings())
    cache.set_json("history:x", {"warnings": []}, 60)
    cache.get_json("history:x")["warnings"].append("mine")
    assert cache.get_json("history:x") == {"warnings": []}


def test_histories_stay_within_the_configured_size(monkeypatch) -> None:
    days = pd.bdate_range(end=pd.Timestamp.now().normalize() - pd.Timedelta(days=1), periods=500)
    closes = 100 * np.exp(np.cumsum(np.random.default_rng(1).normal(0, 0.012, 500)))
    frame = pd.DataFrame(
        {name: closes for name in ("Open", "High", "Low", "Close", "Volume")}, index=days
    )
    monkeypatch.setattr(
        "backend.services.market_data.fetch_daily_bars", lambda *_, **__: DailyBars(frame=frame)
    )
    settings = replace(get_settings(), memory_cache_max_mb=1)
    cache = CacheBackend(settings)
    for number in range(40):
        fetch_close_prices(f"S{number}", "stock", cache, settings)
    assert 5 < cache.memory_size < 40
    assert 500_000 < cache.memory_bytes <= 1_000_000


def test_value_that_is_not_json_is_refused_quietly(caplog) -> None:
    cache = CacheBackend(get_settings())
    cache.set_json("history:x", {"bad": object()}, 60)
    assert cache.get_json("history:x") is None
    assert "history:x" in caplog.text


def test_redis_answer_is_kept_for_the_time_it_has_left() -> None:
    class Redis:
        reads = 0

        def get(self, _key):
            self.reads += 1
            return json.dumps({"value": 1})

        def ttl(self, _key):
            return 30

    cache = CacheBackend(get_settings())
    redis = Redis()
    cache._redis = _Link(redis)
    assert [cache.get_json("history:x") for _ in range(3)] == [{"value": 1}] * 3
    assert redis.reads == 1


class _Link:
    available = True

    def __init__(self, client) -> None:
        self._client = client

    def call(self, command):
        return command(self._client)
