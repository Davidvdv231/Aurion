"""The design tokens: both clients in step, and readable in both themes."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _builder():
    spec = importlib.util.spec_from_file_location(
        "build_tokens", ROOT / "scripts" / "build_tokens.py"
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


COLORS = json.loads((ROOT / "design" / "tokens.json").read_text(encoding="utf-8"))["color"]


def _luminance(color: str) -> float:
    channels = [int(color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]


def _contrast(first: str, second: str) -> float:
    lighter, darker = sorted((_luminance(first), _luminance(second)), reverse=True)
    return (lighter + 0.05) / (darker + 0.05)


def test_generated_files_match_the_source() -> None:
    """When this fails, run: python scripts/build_tokens.py"""
    for path, text in _builder().outputs().items():
        assert path.read_text(encoding="utf-8") == text, path


@pytest.mark.parametrize("scheme", ["light", "dark"])
@pytest.mark.parametrize("surface", ["page", "plate"])
@pytest.mark.parametrize("ink", ["ink", "ink2", "ink3", "miss", "mark"])
def test_every_ink_is_readable_on_every_surface(scheme, surface, ink) -> None:
    assert _contrast(COLORS[ink][scheme], COLORS[surface][scheme]) >= 4.5


@pytest.mark.parametrize("name", ["page", "plate", "ink", "ink2", "ink3", "rule"])
def test_dark_greys_are_the_negative_of_the_light_ones(name) -> None:
    light, dark = (int(COLORS[name][scheme][1:], 16) for scheme in ("light", "dark"))
    assert light ^ 0xFFFFFF == dark
