#!/usr/bin/env python3
"""Write the design tokens for both clients from design/tokens.json.

Usage: python scripts/build_tokens.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "design" / "tokens.json"
CSS = ROOT / "frontend" / "css" / "tokens.css"
TYPESCRIPT = ROOT / "mobile" / "src" / "theme" / "tokens.ts"
NOTICE = "Generated from design/tokens.json by scripts/build_tokens.py. Do not edit."


def _css_variables(tokens: dict[str, Any]) -> list[str]:
    motion = tokens["motion"]
    return [
        *(f"--{k}: light-dark({v['light']}, {v['dark']});" for k, v in tokens["color"].items()),
        *(f'--font-{k}: "{v["family"]}", {v["fallback"]};' for k, v in tokens["font"].items()),
        *(
            f"--text-{k}: {v['size'] / 16:g}rem/{v['line'] / v['size']:.4g};"
            for k, v in tokens["text"].items()
        ),
        *(f"--space-{k}: {v}px;" for k, v in tokens["space"].items()),
        *(f"--{k}: {v}px;" for k, v in tokens["size"].items()),
        *(f"--time-{k}: {v}ms;" for k, v in motion["duration"].items()),
        *(
            f"--ease-{k}: cubic-bezier({', '.join(f'{n:g}' for n in v)});"
            for k, v in motion["easing"].items()
        ),
    ]


def css(tokens: dict[str, Any]) -> str:
    lines = "\n".join(f"  {line}" for line in _css_variables(tokens))
    return (
        f"/* {NOTICE} */\n"
        f":root {{\n  color-scheme: light dark;\n{lines}\n}}\n\n"
        ':root[data-theme="light"] {\n  color-scheme: light;\n}\n\n'
        ':root[data-theme="dark"] {\n  color-scheme: dark;\n}\n'
    )


def typescript(tokens: dict[str, Any]) -> str:
    color = tokens["color"]
    data = {
        "color": {
            scheme: {name: value[scheme] for name, value in color.items()}
            for scheme in ("light", "dark")
        },
        "font": {name: value["family"] for name, value in tokens["font"].items()},
        "text": tokens["text"],
        "space": tokens["space"],
        "size": tokens["size"],
        "motion": tokens["motion"],
    }
    return f"// {NOTICE}\nexport const tokens = {json.dumps(data, indent=2)} as const;\n"


def outputs() -> dict[Path, str]:
    tokens = json.loads(SOURCE.read_text(encoding="utf-8"))
    return {CSS: css(tokens), TYPESCRIPT: typescript(tokens)}


if __name__ == "__main__":
    for path, text in outputs().items():
        path.write_text(text, encoding="utf-8", newline="\n")
        sys.stdout.write(f"{path.relative_to(ROOT).as_posix()}\n")
