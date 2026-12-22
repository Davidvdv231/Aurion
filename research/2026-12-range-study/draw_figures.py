#!/usr/bin/env python3
"""Draw figures/*.svg from results/summary.json, in the colours and type of design/tokens.json.

python research/2026-12-range-study/draw_figures.py
"""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any, Final

STUDY: Final = Path(__file__).resolve().parent
TOKENS: Final = STUDY.parents[1] / "design" / "tokens.json"
FIGURES: Final = STUDY / "figures"

WIDTH: Final = 760
RIGHT: Final = 700
TOP: Final = 112
ROW: Final = 30
SHADES: Final = ("page", "ink", "ink2", "ink3", "rule")

Scale = Callable[[float], float]


def _style(tokens: dict[str, Any]) -> str:
    def shades(theme: str) -> str:
        return "".join(f"--{name}:{tokens['color'][name][theme]};" for name in SHADES)

    font = tokens["font"]["measured"]
    fine, lead = tokens["text"]["fine"]["size"], tokens["text"]["lead"]["size"]
    return f"""<style>
svg {{ {shades("light")} }}
@media (prefers-color-scheme: dark) {{ svg {{ {shades("dark")} }} }}
text {{ font: {fine}px "{font["family"]}", {font["fallback"]}; fill: var(--ink); }}
.title {{ font-size: {lead}px; font-weight: 600; }}
.quiet {{ fill: var(--ink2); }}
.end {{ text-anchor: end; }}
.mid {{ text-anchor: middle; }}
line {{ stroke: var(--rule); stroke-width: 1; }}
.aim {{ stroke: var(--ink2); stroke-dasharray: 4 4; }}
.span {{ stroke: var(--ink); stroke-width: 2; }}
.gap {{ stroke: var(--ink3); stroke-width: 2; }}
.new {{ fill: var(--ink); stroke: var(--page); stroke-width: 2; }}
.old {{ fill: var(--page); stroke: var(--ink2); stroke-width: 2; }}
.simple {{ stroke: var(--ink2); stroke-width: 3; }}
</style>"""


def _text(x: float, y: float, words: str, kind: str = "") -> str:
    return f'<text x="{x:.1f}" y="{y:.1f}" class="{kind}">{words}</text>'


def _line(x1: float, y1: float, x2: float, y2: float, kind: str = "") -> str:
    return f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" class="{kind}"/>'


def _dot(x: float, y: float, kind: str) -> str:
    return f'<circle cx="{x:.1f}" cy="{y:.1f}" r="6" class="{kind}"/>'


def _scale(low: float, high: float, left: float) -> Scale:
    return lambda value: left + (value - low) / (high - low) * (RIGHT - left)


def _figure(
    tokens: dict[str, Any], height: int, title: str, about: str, marks: Sequence[str]
) -> str:
    return "\n".join(
        [
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {WIDTH} {height}" '
            f'width="{WIDTH}" height="{height}" role="img" aria-label="{title}. {about}">',
            _style(tokens),
            f'<rect width="{WIDTH}" height="{height}" fill="var(--page)"/>',
            _text(24, 36, title, "title"),
            _text(24, 60, about, "quiet"),
            *marks,
            "</svg>\n",
        ]
    )


def held_by_group(summary: dict[str, Any]) -> tuple[list[str], int]:
    """One row per group: the share of days inside the 80% range, with its 95% interval."""
    found = summary["after_2021"]["range"]
    groups = {name: found["held_80_by_group"][name]["new"] for name in found["held_80_by_group"]}
    after = found["held_80_by_what_followed"]["next_30_vs_last_60"]
    sections = [
        [("All forecasts", groups["all"])],
        [(f"{h} days ahead", found["held_80_by_horizon"][str(h)]) for h in (7, 14, 30)],
        [("Stocks and funds", groups["stocks"]), ("Coins", groups["crypto"])],
        [
            ("Made on a calm day", groups["calm"]),
            ("Made on a normal day", groups["normal"]),
            ("Made on a stressed day", groups["stressed"]),
        ],
        [
            ("The next 30 days were calmer", after["calmer"]["held"]),
            ("The next 30 days were about as wild", after["alike"]["held"]),
            ("The next 30 days were wilder", after["wilder"]["held"]),
        ],
    ]
    left = 286
    x = _scale(0.55, 1.0, left)
    marks, y = [], float(TOP)
    for section in sections:
        for label, (value, low, high) in section:
            marks += [
                _text(left - 24, y + 5, label, "end"),
                _line(x(low), y, x(high), y, "span"),
                _dot(x(value), y, "new"),
                _text(WIDTH - 24, y + 5, f"{value:.0%}", "end"),
            ]
            y += ROW
        y += ROW / 2
    bottom = y - ROW
    axis = [_line(x(tick), TOP - 16, x(tick), bottom) for tick in (0.6, 0.7, 0.9, 1.0)]
    axis += [_text(x(t), bottom + 22, f"{t:.0%}", "quiet mid") for t in (0.6, 0.7, 0.8, 0.9, 1.0)]
    aim = [_line(x(0.8), TOP - 16, x(0.8), bottom, "aim"), _text(x(0.8), TOP - 24, "Aim", "mid")]
    return [*axis, *aim, *marks], int(bottom + 44)


def score_by_year(summary: dict[str, Any]) -> tuple[list[str], int]:
    """One row per year: the interval score of the shipped range next to what it is judged by."""
    years = summary["after_2021"]["range"]["score_by_year"]
    x = _scale(3.0, 4.2, left=130)
    row = ROW + 10
    marks = []
    for index, (year, score) in enumerate(years.items()):
        y = TOP + 24 + index * row
        new, old, simple = x(score["new"]), x(score["old_default"]), x(score["simple"])
        marks += [
            _text(24, y + 5, year),
            _line(new, y, old, y, "gap"),
            _dot(old, y, "old"),
            _line(simple, y - 8, simple, y + 8, "simple"),
            _dot(new, y, "new"),
            _text(new - 14, y + 5, f"{score['new']:.2f}", "end"),
            _text(old + 14, y + 5, f"{score['old_default']:.2f}"),
        ]
    bottom = TOP + 24 + len(years) * row - row / 2
    ticks = (3.0, 3.3, 3.6, 3.9, 4.2)
    axis = [_line(x(tick), TOP, x(tick), bottom) for tick in ticks]
    axis += [_text(x(tick), bottom + 22, f"{tick:.1f}", "quiet mid") for tick in ticks]
    key = [
        _dot(30, 87, "new"),
        _text(44, 92, "Range Aurion ships"),
        _dot(204, 87, "old"),
        _text(218, 92, "Engines it replaced"),
        _line(376, 79, 376, 95, "simple"),
        _text(388, 92, "Last price and 60-day volatility"),
    ]
    return [*axis, *key, *marks], int(bottom + 44)


def main() -> None:
    summary = json.loads((STUDY / "results" / "summary.json").read_text(encoding="utf-8"))
    tokens = json.loads(TOKENS.read_text(encoding="utf-8"))
    figures = {
        "held-by-group": (
            "Days that ended inside the 80% range",
            "Forecasts made from 2022 to 2026. Lines are 95% intervals.",
            held_by_group(summary),
        ),
        "score-by-year": (
            "Interval score by year, lower is better",
            "Width of the 80% range plus ten times any miss, in each asset's usual moves.",
            score_by_year(summary),
        ),
    }
    FIGURES.mkdir(exist_ok=True)
    for name, (title, about, (marks, height)) in figures.items():
        drawing = _figure(tokens, height, title, about, marks)
        (FIGURES / f"{name}.svg").write_text(drawing, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
