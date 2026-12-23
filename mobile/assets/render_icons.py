"""Draw the app icon, adaptive icon, splash images and favicon from the Aurion symbol.

Usage, from the repo root: python mobile/assets/render_icons.py

Needs Playwright with Chromium, like the smoke tests. Run it again after a change to the symbol in
mobile/src/components/Brand.tsx or to the colours in design/tokens.json.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import NamedTuple

from playwright.sync_api import sync_playwright

ASSETS = Path(__file__).resolve().parent
ROOT = ASSETS.parents[1]
SYMBOL_SIZE = 26


class Drawing(NamedTuple):
    file: str
    pixels: int
    # Width of the symbol as a part of the image.
    share: float
    ink: str
    # None leaves the background see-through.
    background: str | None


def symbol_path() -> str:
    source = (ASSETS.parent / "src" / "components" / "Brand.tsx").read_text(encoding="utf-8")
    match = re.search(r'SYMBOL_PATH =\s*"([^"]+)"', source)
    if match is None:
        raise ValueError("SYMBOL_PATH was not found in Brand.tsx.")
    return match.group(1)


def drawings() -> list[Drawing]:
    colors = json.loads((ROOT / "design" / "tokens.json").read_text(encoding="utf-8"))["color"]
    ink, page = colors["ink"], colors["page"]
    return [
        Drawing("icon.png", 1024, 0.6, ink["light"], page["light"]),
        Drawing("icon-dark.png", 1024, 0.6, ink["dark"], page["dark"]),
        # iOS colours this one itself and wants it in greys.
        Drawing("icon-tinted.png", 1024, 0.6, "#ffffff", "#000000"),
        # Android cuts a circle or another shape out of the middle two thirds.
        Drawing("adaptive-foreground.png", 1024, 0.4, ink["light"], None),
        Drawing("adaptive-monochrome.png", 1024, 0.4, "#000000", None),
        Drawing("splash-light.png", 768, 0.9, ink["light"], None),
        Drawing("splash-dark.png", 768, 0.9, ink["dark"], None),
        Drawing("favicon.png", 64, 0.82, ink["light"], page["light"]),
    ]


def page_html(drawing: Drawing, path: str) -> str:
    size = drawing.pixels * drawing.share
    # The line on the left is lighter than the tall bars on the right, so the middle of the symbol
    # looks right when it sits a little to the left of the middle of the image.
    left = (drawing.pixels - size) / 2 - size * 0.02
    top = (drawing.pixels - size) / 2
    return (
        f"<style>html,body{{margin:0;background:{drawing.background or 'transparent'}}}"
        f"svg{{position:absolute;left:{left}px;top:{top}px;width:{size}px;height:{size}px}}</style>"
        f'<svg viewBox="0 0 {SYMBOL_SIZE} {SYMBOL_SIZE}"><path fill="{drawing.ink}" d="{path}"/></svg>'
    )


def main() -> None:
    path = symbol_path()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for drawing in drawings():
            page = browser.new_page(viewport={"width": drawing.pixels, "height": drawing.pixels})
            page.set_content(page_html(drawing, path))
            page.screenshot(path=ASSETS / drawing.file, omit_background=drawing.background is None)
            page.close()
        browser.close()


if __name__ == "__main__":
    main()
