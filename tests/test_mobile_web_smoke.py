"""Click through the Expo web export of the mobile app against a mocked API.

Build the export first (CI does this):
    cd mobile && EXPO_PUBLIC_API_BASE_URL=http://api.aurion.test \
        npx expo export --platform web --output-dir ../build/mobile-web
    MOBILE_WEB_EXPORT_DIR=build/mobile-web python -m pytest tests/test_mobile_web_smoke.py

The answers come from tests/fixtures/api, the same files that the other tests of both apps use.
"""

from __future__ import annotations

import json
import os
import re
import threading
from collections.abc import Callable, Iterator
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest
from playwright.sync_api import Browser, Page, Route, expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "api"
# Same override as tests/test_frontend_smoke.py, for a Chromium that doesn't
# match the pinned Playwright release (e.g. Claude Code cloud sessions).
CHROMIUM_EXECUTABLE = os.environ.get("AURION_CHROMIUM_EXECUTABLE") or None
API_BASE = "http://api.aurion.test"
PHONE = {"width": 375, "height": 812}
CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
}
FORECASTS = {
    "XMPL": "predict-stock",
    "XWLD": "predict-fallback",
    "XPNC.L": "predict-converted",
    "XCN-USD": "predict-crypto",
    "XTRD": "predict-ml",
    "XNEW": "predict-untested",
}
# A busy machine can take longer than Playwright's five seconds to draw the first screen.
expect.set_options(timeout=20_000)
INTRODUCED = "localStorage.setItem('aurion-guest-v1', 'true')"


def fixture(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def _shortened(forecast: dict[str, Any], days: int) -> dict[str, Any]:
    """The same forecast for fewer days, with a summary that belongs to its new last day."""
    points = forecast["forecast"][:days]
    last_close = forecast["stats"]["last_close"]
    low, high = points[-1]["lower"], points[-1]["upper"]
    summary = {
        **forecast["summary"],
        "range_low": low,
        "range_high": high,
        "range_low_pct": round((low / last_close - 1) * 100, 2),
        "range_high_pct": round((high / last_close - 1) * 100, 2),
    }
    similar = forecast["explanation"]["similar"]
    if similar is not None:
        periods = [{**period, "path": period["path"][:days]} for period in similar["periods"]]
        similar = {**similar, "periods": periods}
    return {
        **forecast,
        "horizon_days": days,
        "forecast": points,
        "summary": summary,
        "explanation": {**forecast["explanation"], "similar": similar},
    }


class FakeApi:
    """Answers like the backend. Set `is_down` to stop answering at all."""

    def __init__(self) -> None:
        self.is_down = False
        self.is_damaged = False
        self.has_suggestions = True
        self.failing: set[str] = set()
        self.predictions: list[dict[str, Any]] = []
        self.quoted: list[list[str]] = []
        self.is_limited = False
        # A list here keeps the requests for rows until `release` answers them.
        self.held: list[Route] | None = None
        self.unexpected: list[str] = []

    def handle(self, route: Route) -> None:
        if self.is_down:
            route.abort("connectionrefused")
            return
        if route.request.method == "OPTIONS":
            route.fulfill(status=204, headers=CORS)
            return
        if self.held is not None and "/api/quotes" in route.request.url:
            self.held.append(route)
            return
        self._reply(route)

    def release(self) -> None:
        """Answers the requests for rows that are waiting. New ones wait again."""
        waiting, self.held = self.held or [], []
        for route in waiting:
            self._reply(route)

    def _reply(self, route: Route) -> None:
        status, body = self._answer(route)
        route.fulfill(
            status=status, headers=CORS, content_type="application/json", body=json.dumps(body)
        )

    def _answer(self, route: Route) -> tuple[int, Any]:
        address = urlparse(route.request.url)
        query = {name: values[0] for name, values in parse_qs(address.query).items()}
        if address.path == "/api/predict":
            return self._predict(json.loads(route.request.post_data or "{}"))
        if address.path == "/api/quotes" and self.is_limited:
            self.quoted.append(query["symbols"].split(","))
            return 429, {"error": {"code": "rate_limited", "message": "", "retryable": True}}
        if address.path == "/api/quotes":
            return 200, self._quotes(query["symbols"].split(","))
        if address.path == "/api/top-assets" and not self.has_suggestions:
            error = {"code": "provider_unavailable", "message": "No answer.", "retryable": True}
            return 503, {"error": error}
        if address.path == "/api/top-assets":
            items = self._tickers("", query["asset_type"])
            return 200, {
                "generated_at": "2026-12-22T09:00:00+00:00",
                "asset_type": query["asset_type"],
                "source": "live",
                "items": items,
            }
        if address.path == "/api/tickers":
            found = self._tickers(query["query"], query["asset_type"])
            return 200, {
                "query": query["query"],
                "asset_type": query["asset_type"],
                "tickers": found,
            }
        self.unexpected.append(route.request.url)
        return 404, {}

    def _predict(self, body: dict[str, Any]) -> tuple[int, Any]:
        self.predictions.append(body)
        name = FORECASTS.get(body["symbol"])
        if name is None:
            error = {"code": "not_found", "message": "No price data found.", "retryable": False}
            return 404, {"error": error}
        answer = _shortened(fixture(name), body["horizon"])
        return 200, {**answer, "stats": None} if self.is_damaged else answer

    def _quotes(self, asked: list[str]) -> dict[str, Any]:
        self.quoted.append(asked)
        quotes = fixture("quotes")
        known = {f"{quote['asset_type']}:{quote['symbol']}": quote for quote in quotes["quotes"]}
        first = quotes["quotes"][0]
        pairs = [key.split(":", 1) for key in asked]
        return {
            **quotes,
            "quotes": [
                known.get(f"{kind}:{symbol}")
                or {**first, "symbol": symbol, "requested_symbol": symbol, "name": symbol}
                for kind, symbol in pairs
                if symbol not in self.failing
            ],
            "failures": [
                {
                    "requested_symbol": symbol,
                    "asset_type": kind,
                    "code": "server_error",
                    "message": "Something broke.",
                    "retryable": True,
                }
                for kind, symbol in pairs
                if symbol in self.failing
            ],
        }

    def _tickers(self, text: str, asset_type: str) -> list[dict[str, Any]]:
        return [
            {
                "symbol": quote["symbol"],
                "name": quote["name"],
                "exchange": "New York",
                "region": "US",
                "popularity": 900,
                "asset_type": asset_type,
                "source": "catalog",
            }
            for quote in fixture("quotes")["quotes"]
            if quote["asset_type"] == asset_type
            and text.lower() in f"{quote['symbol']} {quote['name']}".lower()
        ]


class AppHandler(SimpleHTTPRequestHandler):
    """The app has one HTML page: every path that is not a file opens it."""

    def send_head(self):  # type: ignore[no-untyped-def]
        if not Path(self.translate_path(self.path)).is_file():
            self.path = "/index.html"
        return super().send_head()

    def log_message(self, format: str, *args: Any) -> None:
        """Keep the output of the tests readable."""


@pytest.fixture(scope="module")
def mobile_web_url() -> Iterator[str]:
    export_dir = os.environ.get("MOBILE_WEB_EXPORT_DIR")
    if not export_dir:
        if os.environ.get("CI"):
            pytest.fail("MOBILE_WEB_EXPORT_DIR must point at the Expo web export in CI")
        pytest.skip("Set MOBILE_WEB_EXPORT_DIR to an Expo web export (see module docstring)")

    directory = ROOT / export_dir
    if not (directory / "index.html").is_file():
        pytest.fail(f"There is no web export in {directory}")
    # Port 0 takes a free one, so parts of this file can run at the same time.
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(AppHandler, directory=str(directory)))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    server.server_close()
    thread.join(timeout=10)


@pytest.fixture(scope="module")
def browser() -> Iterator[Browser]:
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=CHROMIUM_EXECUTABLE)
        yield chromium
        chromium.close()


@pytest.fixture
def api() -> FakeApi:
    return FakeApi()


OpenApp = Callable[..., Page]


@pytest.fixture
def open_app(mobile_web_url: str, browser: Browser, api: FakeApi) -> Iterator[OpenApp]:
    """Opens a path of the app. No test may leave an error behind on the page."""
    errors: list[str] = []
    contexts = []

    def start(
        path: str = "/",
        *,
        introduced: bool = True,
        text: int = 16,
        saved: str | None = None,
        **options: Any,
    ) -> Page:
        context = browser.new_context(
            **{"viewport": PHONE, "has_touch": True, "locale": "en-US", **options}
        )
        contexts.append(context)
        context.route(f"{API_BASE}/**", api.handle)
        if introduced:
            context.add_init_script(INTRODUCED)
        if saved:
            context.add_init_script(saved)
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        if text != 16:
            sizes = {"standard": text, "fixed": text}
            context.new_cdp_session(page).send("Page.setFontSizes", {"fontSizes": sizes})
        page.goto(f"{mobile_web_url}{path}")
        return page

    yield start
    for context in contexts:
        context.close()
    assert errors == []
    assert api.unexpected == []


def statement(page: Page) -> Any:
    return page.get_by_test_id("statement")


def choose(page: Page, group: str, option: str) -> None:
    page.get_by_role("radiogroup", name=group).get_by_role("radio", name=option).click()


def watched(*symbols: str) -> str:
    """A saved watchlist, for a page that has not opened yet."""
    items = [
        {"symbol": s, "name": s, "assetType": "stock", "addedAt": "2026-12-01T09:00:00Z"}
        for s in symbols
    ]
    return f"localStorage.setItem('watchlist-v1', {json.dumps(json.dumps(items))})"


def wait_until(page: Page, is_true: Callable[[], bool]) -> None:
    """Waits for something that shows in the fake API and not on the page."""
    for _ in range(100):
        if is_true():
            return
        page.wait_for_timeout(100)
    raise AssertionError("it did not happen within ten seconds")


def answer_until(page: Page, api: FakeApi, row: Any, text: str) -> None:
    """Answers one request after the other until `row` shows `text`."""

    def is_shown() -> bool:
        api.release()
        return text in (row.text_content() or "")

    wait_until(page, is_shown)


def scroll_to_row(page: Page, symbol: str) -> Any:
    """Scrolls the list down, as a reader does, until the row is on the screen."""
    row = page.get_by_test_id(f"row-{symbol}")
    page.mouse.move(180, 500)
    for _ in range(60):
        if row.count() and (box := row.bounding_box()) and box["y"] < 500:
            break
        page.mouse.wheel(0, 400)
        page.wait_for_timeout(40)
    return row


# A browser has no pull to refresh, so its handler is found in React and called from there.
PULLS = """() => {
    const root = document.getElementById("root");
    const key = Object.keys(root).find((name) => name.startsWith("__reactContainer$"));
    const visit = (fiber) => !fiber ? [] : [
        ...(typeof fiber.memoizedProps?.onRefresh === "function" ? [fiber.memoizedProps] : []),
        ...visit(fiber.child), ...visit(fiber.sibling),
    ];
    return visit(root[key].stateNode.current).filter((props) => "refreshing" in props);
}"""

# Moves the clock of the page ahead, and leaves its timers alone.
LATER = "(ms) => { const now = Date.now; Date.now = () => now() + ms; }"

# What a browser reports when its reader goes to another tab ("hidden") or comes back ("visible").
SHOWN = """(state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
}"""


def overflow(page: Page) -> int:
    return page.evaluate(
        "document.documentElement.scrollWidth - document.documentElement.clientWidth"
    )


def test_introduction_shows_the_idea_and_only_once(open_app: OpenApp) -> None:
    page = open_app(introduced=False)
    expect(page.get_by_role("heading", level=1)).to_have_text(
        "A range can be wrong. Aurion shows how often."
    )
    expect(page.get_by_role("img", name="falls out of the range")).to_be_visible()
    words = page.locator("body").inner_text().lower()
    assert not re.search(r"account|guest|sign|password", words)

    page.get_by_role("button", name="See the markets").click()
    expect(page.get_by_role("heading", name="Markets")).to_be_visible()
    page.reload()
    expect(page.get_by_test_id("row-XMPL")).to_be_visible()
    expect(page.get_by_text("A range can be wrong")).to_have_count(0)


def test_tabs_show_ranges_from_one_request(open_app: OpenApp, api: FakeApi) -> None:
    page = open_app()
    row = page.get_by_test_id("row-XMPL")
    expect(row).to_contain_text("$101 to $117")
    expect(row).to_contain_text("$108.54")
    expect(row).to_contain_text("Ended inside in 92 of 100 tests")
    assert len(api.quoted) == 1
    assert len(api.quoted[0]) <= 12

    choose(page, "Suggested", "Crypto")
    expect(page.get_by_test_id("row-XCN-USD")).to_contain_text("$2,240 to $3,690")

    page.get_by_role("tab", name="Watchlist").click()
    expect(page.get_by_role("heading", name="Your watchlist")).to_be_visible()
    expect(page).to_have_url(re.compile(r"/watchlist$"))
    page.get_by_role("tab", name="About").click()
    expect(page.get_by_role("heading", name="How Aurion works")).to_be_visible()
    expect(page).to_have_url(re.compile(r"/about$"))


def test_search_opens_a_match_and_any_other_symbol(open_app: OpenApp, api: FakeApi) -> None:
    page = open_app()
    field = page.get_by_role("textbox", name="Search for a stock, fund or coin")
    field.fill("trend")
    expect(page.get_by_test_id("search-results")).to_contain_text("Nothing in the list")

    field.fill("industries")
    page.get_by_test_id("search-results").get_by_role("link", name="Example Industries").click()
    expect(statement(page)).to_contain_text("Between $101 and $117")
    expect(page).to_have_url(re.compile(r"/forecast/stock/XMPL$"))

    page.go_back()
    field.fill("xtrd")
    page.get_by_role("link", name="Open XTRD as a stock or fund").click()
    page.wait_for_url(re.compile(r"/forecast/stock/XTRD$"))
    expect(page.get_by_role("heading", level=1)).to_contain_text("XTRD")
    assert api.predictions[-1]["symbol"] == "XTRD"


def test_forecast_leads_with_the_range_and_its_record(open_app: OpenApp, api: FakeApi) -> None:
    page = open_app("/forecast/stock/XMPL")
    expect(statement(page)).to_contain_text("Between $101 and $117")
    expect(statement(page)).to_contain_text("4 February")
    expect(page.get_by_test_id("statement-note")).to_contain_text("Built to hold 8 times in 10.")
    record = page.get_by_test_id("record")
    expect(record.get_by_role("heading")).to_have_text(
        "In tests, the price ended inside 92 times in 100"
    )
    expect(record).to_contain_text("the price was inside on 88 of 100")
    expect(page.get_by_test_id("tally")).to_be_visible()
    assert api.quoted == [], "the markets under a linked forecast have to wait"
    assert api.predictions == [
        {
            "symbol": "XMPL",
            "asset_type": "stock",
            "horizon": 30,
            "engine": "stat",
            "display_currency": "NATIVE",
        }
    ]
    for part in ("drivers", "similar", "comparison", "table", "sources"):
        expect(page.get_by_test_id(part)).to_have_count(1)

    choose(page, "Trading days ahead", "7 trading days ahead")
    expect(page).to_have_url(re.compile(r"\?days=7$"))
    expect(statement(page)).to_contain_text("31 December")
    assert api.predictions[-1]["horizon"] == 7


def test_chart_reads_one_day_by_drag_tap_and_keys(open_app: OpenApp) -> None:
    page = open_app("/forecast/stock/XMPL")
    reader = page.get_by_role("slider", name="Price chart, one day at a time")
    expect(reader).to_be_attached()
    reader.scroll_into_view_if_needed()
    readout = page.get_by_test_id("readout")
    expect(readout).to_contain_text("Drag across the chart")

    before = reader.bounding_box()
    reader.focus()
    page.keyboard.press("End")
    expect(readout).to_contain_text("30 trading days ahead")
    assert reader.bounding_box() == before, "the chart stays put while someone reads it"
    expect(readout).to_contain_text("Range $101 to $117")
    page.keyboard.press("ArrowLeft")
    expect(readout).to_contain_text("29 trading days ahead")
    assert reader.get_attribute("aria-valuenow") == "29"

    box = reader.bounding_box()
    assert box is not None
    y = box["y"] + box["height"] / 2
    page.mouse.move(box["x"] + box["width"] * 0.6, y)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] * 0.3, y, steps=8)
    page.mouse.up()
    expect(readout).to_contain_text("Closed at $")
    assert int(reader.get_attribute("aria-valuenow") or "1") < 0


@pytest.mark.parametrize("width", [320, 360, 375, 430, 820])
@pytest.mark.parametrize("asset", ["stock/XPNC.L", "crypto/XCN-USD?days=7", "stock/XNEW"])
def test_statement_never_breaks_inside_a_price_or_a_word(
    open_app: OpenApp, asset: str, width: int
) -> None:
    page = open_app(f"/forecast/{asset}", viewport={"width": width, "height": 800})
    expect(statement(page)).to_be_visible()
    lines = statement(page).evaluate(
        """(heading) => {
            const letters = document.createRange();
            const text = heading.firstChild;
            const tops = new Map();
            [...text.data].forEach((letter, index) => {
                letters.setStart(text, index);
                letters.setEnd(text, index + 1);
                const top = Math.round(letters.getBoundingClientRect().top);
                tops.set(top, (tops.get(top) ?? "") + letter);
            });
            return [...tops.values()].map((line) => line.replaceAll("\\u00a0", " ").trim());
        }"""
    )
    assert all(re.match(r"(Between|and|on) ", line) for line in lines), lines
    assert overflow(page) == 0


def test_similar_periods_that_fail_their_check_are_explained(
    open_app: OpenApp, api: FakeApi
) -> None:
    page = open_app("/forecast/stock/XWLD")
    page.get_by_test_id("open-settings").click()
    choice = page.get_by_test_id("sheet").get_by_role("radio", name=re.compile("similar", re.I))
    choice.first.click()
    # The sheet listens to Escape once it has faded in, and only then calls itself a dialog.
    expect(page.get_by_role("dialog")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("sheet")).to_have_count(0)

    expect(page).to_have_url(re.compile(r"\?midpoint=similar$"))
    assert api.predictions[-1]["engine"] == "ml"
    note = page.get_by_test_id("fallback")
    expect(note).to_be_visible()
    assert re.search(r"\d", note.inner_text()), "the explanation has to name its numbers"


def test_similar_period_can_be_laid_over_the_chart(open_app: OpenApp) -> None:
    page = open_app("/forecast/stock/XMPL")
    page.get_by_test_id("similar").get_by_role("radio").first.click()
    expect(page.get_by_test_id("plate")).to_contain_text("The period that ended on")


def test_saved_forecast_shows_when_the_server_is_gone(open_app: OpenApp, api: FakeApi) -> None:
    page = open_app("/forecast/stock/XMPL")
    expect(statement(page)).to_contain_text("Between $101 and $117")

    api.is_down = True
    page.reload()
    expect(statement(page)).to_contain_text("Between $101 and $117")
    failure = page.get_by_test_id("failure")
    expect(failure).to_contain_text("Aurion cannot be reached")
    expect(failure).to_contain_text("Below is the forecast that was made on 22 December 2026")

    api.is_down = False
    failure.get_by_role("button", name="Try again").click()
    expect(failure).to_have_count(0)


def test_without_a_saved_copy_nothing_is_invented(open_app: OpenApp, api: FakeApi) -> None:
    api.is_down = True
    page = open_app("/forecast/stock/XWLD")
    expect(page.get_by_test_id("failure")).to_contain_text("Aurion cannot be reached")
    expect(statement(page)).to_have_count(0)
    assert "$" not in page.get_by_test_id("forecast").inner_text()

    api.is_down = False
    page.get_by_test_id("failure").get_by_role("button", name="Try again").click()
    expect(statement(page)).to_contain_text("Between $96 and $141")


def test_a_damaged_answer_is_refused(open_app: OpenApp, api: FakeApi) -> None:
    api.is_damaged = True
    page = open_app("/forecast/stock/XMPL")
    expect(page.get_by_test_id("failure")).to_contain_text("The answer could not be read")
    expect(statement(page)).to_have_count(0)


def test_offline_markets_keep_their_saved_rows(open_app: OpenApp, api: FakeApi) -> None:
    page = open_app()
    expect(page.get_by_test_id("row-XMPL")).to_contain_text("$101 to $117")
    api.is_down = True
    page.reload()
    expect(page.get_by_test_id("row-XMPL")).to_contain_text("$101 to $117")
    expect(page.get_by_test_id("failure")).to_contain_text("These rows were saved on")


def test_watchlist_survives_a_reload_and_undo(open_app: OpenApp) -> None:
    page = open_app()
    page.get_by_role("button", name="Add Example Industries to your watchlist").click()
    page.get_by_role("tab", name="Watchlist").click()
    watchlist = page.get_by_test_id("watchlist")
    expect(watchlist.get_by_test_id("row-XMPL")).to_be_visible()
    page.reload()
    expect(watchlist.get_by_test_id("row-XMPL")).to_contain_text("$101 to $117")

    watchlist.get_by_role("button", name="Remove Example Industries").click()
    expect(watchlist.get_by_test_id("row-XMPL")).to_have_count(0)
    page.get_by_role("button", name="Undo").click()
    expect(watchlist.get_by_test_id("row-XMPL")).to_be_visible()


def test_a_watchlist_of_the_previous_version_is_kept(open_app: OpenApp) -> None:
    page = open_app()
    old = [{"symbol": "XMPL", "name": "Example", "assetType": "stock", "addedAt": "2026-09-08"}]
    page.evaluate("items => localStorage.setItem('watchlist-v1', items)", json.dumps(old))
    page.goto(page.url.rstrip("/") + "/watchlist")
    expect(page.get_by_test_id("watchlist").get_by_test_id("row-XMPL")).to_be_visible()


def test_deep_link_reload_and_back(open_app: OpenApp, api: FakeApi) -> None:
    page = open_app("/forecast/stock/xmpl?days=14&currency=EUR", introduced=False)
    expect(statement(page)).to_be_visible()
    assert api.predictions[-1] == {
        "symbol": "XMPL",
        "asset_type": "stock",
        "horizon": 14,
        "engine": "stat",
        "display_currency": "EUR",
    }
    page.reload()
    expect(statement(page)).to_be_visible()
    page.get_by_role("link", name=re.compile("back", re.I)).click()
    expect(page.get_by_role("heading", name="Markets")).to_be_visible()


@pytest.mark.parametrize("path", ["/forecast/bond/XMPL", "/forecast/stock/%3Cb%3E", "/nowhere"])
def test_a_link_that_makes_no_sense_opens_the_markets(
    open_app: OpenApp, api: FakeApi, path: str
) -> None:
    page = open_app(path)
    expect(page.get_by_role("heading", name="Markets")).to_be_visible()
    assert api.predictions == []


def test_unknown_symbol_is_explained(open_app: OpenApp) -> None:
    page = open_app("/forecast/stock/NOPE")
    expect(page.get_by_test_id("failure")).to_contain_text("No prices found for NOPE")


def test_dark_theme_follows_the_phone_and_the_setting(open_app: OpenApp) -> None:
    page = open_app("/about", color_scheme="dark")
    background = "() => getComputedStyle(document.querySelector('[data-testid=about]'))"
    background += ".backgroundColor"
    page.wait_for_selector("[data-testid=about]")
    assert page.evaluate(background) == "rgb(25, 20, 23)"
    choose(page, "Appearance", "Light")
    page.wait_for_function(f"({background})() === 'rgb(230, 235, 232)'")
    page.reload()
    page.wait_for_function(
        f"document.querySelector('[data-testid=about]') && ({background})() === 'rgb(230, 235, 232)'"
    )


@pytest.mark.parametrize("path", ["/", "/about", "/forecast/stock/XMPL"])
def test_large_text_stays_on_the_screen(open_app: OpenApp, path: str) -> None:
    page = open_app(path, text=32)
    heading = page.get_by_role("heading", level=1).first
    expect(heading).to_be_visible()
    page.wait_for_load_state("networkidle")
    size = page.get_by_role("tab", name="Markets") if path != "/forecast/stock/XMPL" else heading
    assert size.count() == 1
    paragraph = "() => Math.max(...[...document.querySelectorAll('[dir=auto]')].map((element) =>"
    paragraph += " parseFloat(getComputedStyle(element).fontSize)))"
    assert page.evaluate(paragraph) >= 40
    assert overflow(page) <= 0


@pytest.mark.parametrize("width", [320, 375, 820])
def test_nothing_sticks_out_sideways(open_app: OpenApp, width: int) -> None:
    page = open_app("/forecast/stock/XMPL", viewport={"width": width, "height": 800})
    expect(statement(page)).to_be_visible()
    assert overflow(page) <= 0


def test_a_long_watchlist_fills_in_the_rows_that_are_looked_at(
    open_app: OpenApp, api: FakeApi
) -> None:
    page = open_app("/watchlist", saved=watched(*(f"S{index:02}" for index in range(60))))
    expect(page.get_by_test_id("row-S00")).to_contain_text("$101 to $117")
    page.wait_for_timeout(500)
    assert [len(asked) for asked in api.quoted] == [12], "rows further down can wait"

    for symbol in ("S20", "S40", "S59"):
        expect(scroll_to_row(page, symbol)).to_contain_text("$101 to $117")
    assert max(len(asked) for asked in api.quoted) == 12


def test_scrolling_a_watchlist_does_not_throw_a_running_request_away(
    open_app: OpenApp, api: FakeApi
) -> None:
    # Regression: each dozen rows that came into view cancelled the request for the first ones.
    api.held = []
    page = open_app("/watchlist", saved=watched(*(f"S{index:02}" for index in range(60))))
    cancelled: list[str] = []
    page.on("requestfailed", lambda request: cancelled.append(request.url))
    expect(page.get_by_test_id("row-S00")).to_be_visible()
    row = scroll_to_row(page, "S59")
    page.wait_for_timeout(400)
    assert len(api.held) == 1

    # Then the rows on the screen, before those that were only passed on the way.
    api.release()
    wait_until(page, lambda: len(api.held or []) == 1)
    api.release()
    expect(row).to_contain_text("$101 to $117")
    for _ in range(4):
        page.wait_for_timeout(200)
        api.release()
    asked = [symbol for symbols in api.quoted for symbol in symbols]
    assert len(asked) == len(set(asked))
    assert cancelled == []


def test_scrolling_does_not_ask_again_while_the_server_refuses(
    open_app: OpenApp, api: FakeApi
) -> None:
    api.is_limited = True
    page = open_app("/watchlist", saved=watched(*(f"S{index:02}" for index in range(60))))
    failure = page.get_by_test_id("failure")
    expect(failure).to_contain_text("You can ask again in")
    scroll_to_row(page, "S30")
    page.wait_for_timeout(400)
    assert len(api.quoted) == 1

    # Once the server has had its minute, scrolling is reason enough again.
    api.is_limited = False
    page.evaluate(LATER, 61_000)
    expect(scroll_to_row(page, "S50")).to_contain_text("$101 to $117")
    expect(failure).to_have_count(0)


def test_a_pull_ends_the_wait_for_all_rows(open_app: OpenApp, api: FakeApi) -> None:
    # Regression: what came into view while the pull ran was never asked for.
    api.is_limited = True
    page = open_app("/watchlist", saved=watched(*(f"S{index:02}" for index in range(60))))
    failure = page.get_by_test_id("failure")
    expect(failure).to_contain_text("You can ask again in")
    api.is_limited = False
    api.held = []
    page.evaluate(f"() => {{ ({PULLS})().at(-1).onRefresh(); }}")
    wait_until(page, lambda: len(api.held or []) == 1)
    row = scroll_to_row(page, "S20")
    page.wait_for_timeout(400)
    answer_until(page, api, row, "$101 to $117")
    expect(failure).to_have_count(0)


def test_a_countdown_goes_on_while_another_failure_is_shown(
    open_app: OpenApp, api: FakeApi
) -> None:
    api.is_limited = True
    page = open_app()
    clock = page.get_by_test_id("countdown")
    expect(clock).to_contain_text("You can ask again in")
    page.evaluate(LATER, 40_000)
    api.has_suggestions = False
    choose(page, "Suggested", "Crypto")
    expect(page.get_by_test_id("failure")).to_contain_text("Yahoo Finance did not answer")
    choose(page, "Suggested", "Stocks")
    expect(clock).to_have_text(re.compile(r"in 1?\d seconds?\."), timeout=3000)


def test_one_failed_request_does_not_stop_a_watchlist(open_app: OpenApp, api: FakeApi) -> None:
    # Regression: after any failure the rows further down stayed grey, with the reason far above.
    page = open_app("/watchlist", saved=watched(*(f"S{index:02}" for index in range(60))))
    expect(page.get_by_test_id("row-S00")).to_contain_text("$101 to $117")
    api.is_down = True
    row = scroll_to_row(page, "S14")
    expect(row).to_contain_text("no price yet")
    api.is_down = False
    expect(scroll_to_row(page, "S40")).to_contain_text("$101 to $117")
    expect(page.get_by_test_id("failure")).to_have_count(0)


def test_a_price_from_the_markets_survives_a_failed_refresh(
    open_app: OpenApp, api: FakeApi
) -> None:
    # Regression: the watchlist only knew the rows it had asked for itself.
    page = open_app("/watchlist")
    page.get_by_role("tab", name="Markets").click()
    page.get_by_role("button", name="Add Example Industries to your watchlist").click()
    page.get_by_role("tab", name="Watchlist").click()
    row = page.get_by_test_id("watchlist").get_by_test_id("row-XMPL")
    expect(row).to_contain_text("$101 to $117")
    api.is_down = True
    page.evaluate(f"() => {{ ({PULLS})().at(-1).onRefresh(); }}")
    expect(page.get_by_test_id("watchlist").get_by_test_id("failure")).to_be_visible()
    expect(row).to_contain_text("$101 to $117")


def test_only_old_rows_are_called_saved(open_app: OpenApp, api: FakeApi) -> None:
    symbols = [f"S{index:02}" for index in range(30)]
    quote = fixture("quotes")["quotes"][0]
    copies = [
        {
            "quote": {**quote, "symbol": s, "requested_symbol": s, "last_close": 99.5},
            "madeAt": "2026-12-01T09:00:00Z",
        }
        for s in symbols
    ]
    saved = f"localStorage.setItem('aurion-rows-v1', {json.dumps(json.dumps(copies))});"
    page = open_app("/watchlist", saved=saved + watched(*symbols))
    expect(page.get_by_test_id("row-S00")).to_contain_text("$108.54")
    assert api.quoted == [[f"stock:{s}" for s in symbols[:12]]]
    api.is_down = True
    page.evaluate(f"() => {{ ({PULLS})().at(-1).onRefresh(); }}")
    failure = page.get_by_test_id("failure")
    expect(failure).to_contain_text("Aurion cannot be reached")
    expect(failure).not_to_contain_text("saved on")

    scroll_to_row(page, "S14")
    expect(failure).to_contain_text("Some of these rows were saved on 1 December 2026")


def test_coming_back_after_a_while_replaces_the_request_that_ran(
    open_app: OpenApp, api: FakeApi
) -> None:
    # A phone drops the connections of an app in the background, and the old request never ends well.
    api.held = []
    page = open_app("/watchlist", saved=watched("S00", "S01"))
    wait_until(page, lambda: len(api.held or []) == 1)
    page.evaluate(SHOWN, "hidden")
    page.evaluate(SHOWN, "visible")
    page.wait_for_timeout(300)
    assert len(api.held) == 1, "a glance at another app changes nothing"

    page.evaluate(SHOWN, "hidden")
    page.evaluate(LATER, 60_000)
    page.evaluate(SHOWN, "visible")
    wait_until(page, lambda: len(api.held or []) == 2)
    api.held.pop(0)
    api.release()
    expect(page.get_by_test_id("row-S00")).to_contain_text("$101 to $117")
    expect(page.get_by_test_id("failure")).to_have_count(0)


def test_a_numbered_coin_goes_by_its_own_code_everywhere(open_app: OpenApp, api: FakeApi) -> None:
    # Regression: the header kept Yahoo's number, above a heading without it.
    api.is_down = True
    page = open_app("/forecast/crypto/UNI7083-USD")
    expect(page.get_by_test_id("failure")).to_be_visible()
    expect(page).to_have_title(re.compile("^UNI-USD"))
    page.get_by_role("button", name="Add UNI-USD to your watchlist").click()
    expect(page.get_by_text("UNI-USD added to your watchlist.").first).to_be_visible()
    expect(page.get_by_text("UNI7083")).to_have_count(0)


@pytest.mark.parametrize("problem", ["empty watchlist", "no suggestions", "no server", "none"])
def test_a_pull_ends_when_the_refresh_does(open_app: OpenApp, api: FakeApi, problem: str) -> None:
    api.has_suggestions = problem != "no suggestions"
    api.is_down = problem == "no server"
    page = open_app("/watchlist" if problem == "empty watchlist" else "/")
    expect(page.get_by_role("heading", level=1).first).to_be_visible()
    page.wait_for_load_state("networkidle")
    page.evaluate(f"() => {{ ({PULLS})().at(-1).onRefresh(); }}")
    page.wait_for_timeout(1000)
    assert not any(page.evaluate(f"() => ({PULLS})().map((props) => props.refreshing)"))


def test_a_row_says_aloud_what_it_shows(open_app: OpenApp, api: FakeApi) -> None:
    api.failing = {"XWLD"}
    page = open_app()

    def spoken(symbol: str) -> str:
        row = page.get_by_test_id(f"row-{symbol}")
        return row.get_by_role("link").get_attribute("aria-label") or ""

    expect(page.get_by_test_id("row-XWLD")).to_contain_text("Something went wrong at our end")
    assert spoken("XWLD") == "Example Wild Holdings. Something went wrong at our end"
    assert "This price is old" in spoken("XPNC.L")
    assert "This price is old" not in spoken("XMPL")
    assert spoken("XNEW").endswith("Calmer lately")


def test_an_asset_that_does_not_exist_cannot_be_saved(open_app: OpenApp) -> None:
    page = open_app("/forecast/stock/NOPE")
    expect(page.get_by_test_id("failure")).to_contain_text("No prices found for NOPE")
    expect(page.get_by_test_id("watch-NOPE")).to_have_count(0)

    kept = open_app("/forecast/stock/NOPE", saved=watched("NOPE"))
    expect(kept.get_by_test_id("failure")).to_contain_text("No prices found for NOPE")
    expect(kept.get_by_role("button", name="Remove NOPE from your watchlist")).to_be_visible()


def test_a_missing_close_is_told_by_the_price_and_not_as_an_alarm(open_app: OpenApp) -> None:
    page = open_app("/forecast/stock/XWLD")
    expect(page.get_by_test_id("missing-close")).to_have_text(
        "Yahoo has no closing price for 22 December yet, so the range starts from 21 December."
    )
    expect(page.get_by_test_id("data-note")).to_have_count(0)
    expect(page.get_by_test_id("sources")).to_contain_text("Last close used")
