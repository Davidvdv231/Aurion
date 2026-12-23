"""The web app in a real browser: every view, every state, and the ways between them.

Most tests answer the API from the recorded answers in tests/fixtures/api. The tests at the end use
the real API of tests/browser_server.py, which only replaces Yahoo.
"""

from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from urllib.request import urlopen

import pytest
from playwright.sync_api import Browser, BrowserContext, Page, Route, expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "api"
PYTHON_EXE = os.environ.get("PYTHON", sys.executable)
# Optional override for environments whose pre-installed Chromium doesn't match
# the pinned Playwright release (e.g. Claude Code cloud sessions).
CHROMIUM_EXECUTABLE = os.environ.get("AURION_CHROMIUM_EXECUTABLE") or None

# Starting takes a while when several parts of this suite share one machine.
expect.set_options(timeout=15_000)

PHONE = {"width": 375, "height": 812}
DESKTOP = {"width": 1440, "height": 900}
FORECASTS = {
    "XCN-USD": "predict-crypto",
    "XTRD": "predict-ml",
    "XWLD": "predict-fallback",
    "XPNC.L": "predict-converted",
    "XNEW": "predict-untested",
}
# A failed request always leaves this line in the console. Everything else there is a bug.
EXPECTED_CONSOLE = re.compile(
    r"^Failed to load resource|^Service Worker registration blocked by Playwright"
)


def _fixture(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def _forecast_for(asked: dict) -> dict:
    """The recorded forecast for this symbol, cut to the days and in the currency asked for."""
    forecast = _fixture(FORECASTS.get(asked["symbol"], "predict-stock"))
    points = forecast["forecast"][: asked["horizon"]]
    wanted = asked["display_currency"]
    fell_back = asked["engine"] == "ml" and forecast["engine_used"] != "ml"
    return {
        **forecast,
        # Any other symbol gets the prices of XMPL under its own name.
        "symbol": asked["symbol"],
        "asset_type": asked["asset_type"],
        "forecast": points,
        "horizon_days": len(points),
        "display_currency": forecast["display_currency"] if wanted == "NATIVE" else wanted,
        "engine_requested": asked["engine"],
        "engine_used": "stat_fallback" if fell_back else asked["engine"],
        "degraded": fell_back,
        "degradation_code": "model_baseline_underperforming" if fell_back else None,
        "summary": {
            **forecast["summary"],
            "range_low": points[-1]["lower"],
            "range_high": points[-1]["upper"],
        },
    }


@dataclass
class Api:
    """Answers the API requests of one page and remembers what was asked.

    `answers` replaces the answer of one endpoint, by the last part of its path: a payload, a
    (status, payload, headers) tuple, or a function that handles the route itself.
    """

    page: Page
    answers: dict[str, object] = field(default_factory=dict)
    asked: list[tuple[str, dict]] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.page.route("**/api/**", self._handle)

    def _handle(self, route: Route) -> None:
        url = urlparse(route.request.url)
        name = url.path.rpartition("/")[2]
        query = {key: values[0] for key, values in parse_qs(url.query).items()}
        asked = json.loads(route.request.post_data) if route.request.post_data else query
        self.asked.append((name, asked))
        answer = self.answers.get(name, getattr(self, f"_{name.replace('-', '_')}", None))
        if callable(answer) and name in self.answers:
            answer(route)
            return
        payload = answer(asked) if callable(answer) else answer
        status, body, headers = payload if isinstance(payload, tuple) else (200, payload, {})
        route.fulfill(
            status=status,
            content_type="application/json",
            headers=headers,
            body=body if isinstance(body, str) else json.dumps(body),
        )

    def _predict(self, asked: dict) -> dict:
        return _forecast_for(asked)

    def _quotes(self, asked: dict) -> dict:
        answer = _fixture("quotes")
        wanted = asked["symbols"].split(",")

        def is_wanted(item: dict) -> bool:
            return f"{item['asset_type']}:{item['requested_symbol']}" in wanted

        return {**answer, **{k: [*filter(is_wanted, answer[k])] for k in ("quotes", "failures")}}

    def _range_history(self, _: dict) -> dict:
        return _fixture("range-history")

    def _top_assets(self, asked: dict) -> dict:
        answer = _fixture("quotes")
        items = [
            {"symbol": item["requested_symbol"], "name": item.get("name", "Nope")}
            for item in [*answer["quotes"], *answer["failures"]]
            if item["asset_type"] == asked["asset_type"]
        ]
        return {"items": [{**item, "asset_type": asked["asset_type"]} for item in items]}

    def _tickers(self, asked: dict) -> dict:
        known = [
            {"symbol": "XMPL", "name": "Example Industries", "asset_type": "stock", "score": 90},
            {"symbol": "XWLD", "name": "Example Wild", "asset_type": "stock", "score": 80},
            {"symbol": "XCN-USD", "name": "Example Coin", "asset_type": "crypto", "score": 85},
        ]
        text = asked["query"].lower()
        found = [
            {**item, "exchange": "New York", "region": "US"}
            for item in known
            if item["asset_type"] == asked["asset_type"]
            and (text in item["name"].lower() or text in item["symbol"].lower())
        ]
        return {"tickers": found}

    def requests(self, name: str) -> list[dict]:
        return [asked for asked_name, asked in self.asked if asked_name == name]


def _error(
    code: str, status: int, message: str = "", *, retryable: bool = False, **headers: str
) -> tuple[int, dict, dict]:
    error = {"code": code, "message": message, "retryable": retryable}
    return status, {"error": error}, {k.replace("_", "-"): v for k, v in headers.items()}


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@pytest.fixture(scope="session")
def live_server() -> Iterator[str]:
    # A free port per session lets parts of this suite run side by side.
    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    command = [PYTHON_EXE, "-m", "uvicorn", "browser_server:app", "--app-dir", str(ROOT / "tests")]
    process = subprocess.Popen(
        [*command, "--host", "127.0.0.1", "--port", str(port)],
        cwd=ROOT,
        env={**os.environ, "REDIS_URL": "", "APP_ENV": "development"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        # Importing pandas and yfinance alone can take 25 seconds on a busy machine.
        deadline = time.time() + 120
        while time.time() < deadline:
            try:
                with urlopen(f"{base_url}/api/health", timeout=2):
                    break
            except OSError:
                time.sleep(0.5)
        else:
            raise RuntimeError("live test server did not start")
        yield base_url
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()


# One browser for the session; every test still gets its own isolated context.
@pytest.fixture(scope="session")
def browser() -> Iterator[Browser]:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, executable_path=CHROMIUM_EXECUTABLE)
        try:
            yield browser
        finally:
            browser.close()


@pytest.fixture
def new_page(browser: Browser, live_server: str) -> Iterator[Callable[..., Page]]:
    """Opens pages. Afterwards none of them may have logged an error or broken the policy."""
    contexts: list[BrowserContext] = []
    problems: list[str] = []

    def create(*, first_visit: bool = False, **options: object) -> Page:
        settings = {"viewport": DESKTOP, "service_workers": "block", **options}
        context = browser.new_context(base_url=live_server, **settings)
        contexts.append(context)
        if not first_visit:
            context.add_init_script("localStorage.setItem('aurion-opening-seen', 'true')")
        page = context.new_page()
        page.set_default_timeout(15_000)
        page.on("pageerror", lambda error: problems.append(f"uncaught: {error}"))
        page.on("console", lambda message: _note_console(message, problems))
        return page

    yield create
    for context in contexts:
        context.close()
    assert problems == []


def _note_console(message, problems: list[str]) -> None:
    if message.type == "error" and not EXPECTED_CONSOLE.search(message.text):
        problems.append(f"console: {message.text}")


@pytest.fixture
def page(new_page: Callable[..., Page]) -> Page:
    return new_page()


@pytest.fixture
def api(page: Page) -> Api:
    return Api(page)


def _open(page: Page, address: str) -> None:
    page.goto(f"/{address}", wait_until="domcontentloaded")


def _statement(page: Page):
    return page.get_by_test_id("statement")


def _search(page: Page):
    return page.get_by_role("combobox", name="Search a stock, fund or coin")


def _rows(page: Page, section: str):
    return page.get_by_test_id(section).locator("li.row:not(.row-ghost)")


def _store(page: Page, **values: object) -> None:
    """Puts values in storage before the app starts, on the first load only."""
    entries = {f"aurion-{key}": json.dumps(value) for key, value in values.items()}
    page.add_init_script(
        "if (!sessionStorage.started) { sessionStorage.started = 1;"
        f" for (const [key, text] of Object.entries({json.dumps(entries)}))"
        " localStorage.setItem(key, text); }"
    )


# The market


def test_market_shows_what_each_asset_costs_and_how_far_it_could_move(page, api) -> None:
    _open(page, "")
    rows = _rows(page, "suggested")
    expect(rows).to_have_count(6)
    expect(page).to_have_title("Market - Aurion")

    row = rows.filter(has_text="Example Industries")
    expect(row).to_contain_text("$108.54")
    expect(row).to_contain_text("21 Dec 2026")
    expect(row).to_contain_text("$101 to $117")
    expect(row).to_contain_text("on 4 February, 7.2% below to 7.7% above")
    expect(row).to_contain_text("Held on 88 of 100 test days")
    expect(rows.filter(has_text="Example Pence")).to_contain_text("Old: 21 Dec 2026")
    expect(rows.filter(has_text="Example Newcomer")).to_contain_text("Not tested yet")


def test_market_is_sorted_by_movement_with_failures_last(page, api) -> None:
    _open(page, "")
    rows = _rows(page, "suggested")
    expect(rows).to_have_count(6)
    order = [row.get_attribute("data-symbol") for row in rows.all()]
    assert order == ["XCN-USD", "XWLD", "XNEW", "XMPL", "XPNC.L", "NOPE"]
    expect(rows.last).to_contain_text("No prices found for NOPE")
    expect(page.locator("main")).to_contain_text("Nothing is sorted by gain")


@pytest.mark.parametrize("viewport", [PHONE, DESKTOP], ids=["phone", "desktop"])
def test_the_first_row_is_on_the_first_screen(new_page, viewport) -> None:
    page = new_page(viewport=viewport)
    Api(page)
    _open(page, "")
    first = _rows(page, "suggested").first
    expect(first).to_contain_text("Held on")
    box = first.bounding_box()
    assert box["y"] + box["height"] <= viewport["height"]


def test_choosing_a_kind_limits_the_list(page, api) -> None:
    _open(page, "")
    expect(_rows(page, "suggested")).to_have_count(6)
    page.get_by_role("radio", name="Crypto").check(force=True)
    expect(_rows(page, "suggested")).to_have_count(1)
    expect(_rows(page, "suggested")).to_contain_text("Example Coin")


def test_a_row_opens_its_asset(page, api) -> None:
    _open(page, "")
    _rows(page, "suggested").filter(has_text="Example Wild").click()
    expect(page).to_have_url(re.compile(r"#/stock/XWLD$"))
    expect(_statement(page)).to_contain_text("Between $96 and $141")


def test_market_offers_saved_rows_when_the_provider_is_down(page, api) -> None:
    _open(page, "")
    expect(_rows(page, "suggested")).to_have_count(6)
    api.answers["quotes"] = _error("provider_unavailable", 502, retryable=True)
    page.reload()
    failure = page.get_by_test_id("failure")
    expect(failure).to_contain_text("Yahoo Finance did not answer")
    expect(failure).to_contain_text("These rows were saved on 22 December 2026")
    expect(_rows(page, "suggested")).to_have_count(5)

    del api.answers["quotes"]
    failure.get_by_role("button", name="Try again").click()
    expect(_rows(page, "suggested")).to_have_count(6)
    expect(page.get_by_test_id("failure")).to_have_count(0)


# Search


def test_search_works_with_the_keyboard_alone(page, api) -> None:
    _open(page, "")
    search = _search(page)
    search.press_sequentially("exam")
    options = page.get_by_role("option")
    expect(options.first).to_contain_text("XMPL")
    expect(search).to_have_attribute("aria-expanded", "true")

    search.press("ArrowDown")
    search.press("ArrowDown")
    expect(options.nth(1)).to_have_attribute("aria-selected", "true")
    expect(search).to_have_attribute(
        "aria-activedescendant", options.nth(1).get_attribute("id") or ""
    )
    search.press("Escape")
    expect(search).to_have_attribute("aria-expanded", "false")

    search.press("ArrowDown")
    expect(options.first).to_be_visible()
    search.press("ArrowDown")
    search.press("Enter")
    expect(page).to_have_url(re.compile(r"#/stock/XMPL$"))
    expect(page.get_by_role("heading", level=1)).to_be_focused()


def test_suggestions_stay_closed_after_a_quick_submit(page, api) -> None:
    waiting: list[Route] = []
    api.answers["tickers"] = waiting.append
    _open(page, "")
    search = _search(page)
    search.fill("XMPL")
    search.press("Enter")
    page.wait_for_timeout(300)
    for route in waiting:
        route.fulfill(status=200, content_type="application/json", body='{"tickers": []}')
    expect(page).to_have_url(re.compile(r"#/stock/XMPL$"))
    expect(_statement(page)).to_contain_text("Between")
    page.wait_for_timeout(300)
    expect(page.locator("#search-list")).to_be_hidden()
    expect(search).to_have_value("")


def test_any_symbol_can_be_opened(page, api) -> None:
    _open(page, "")
    search = _search(page)
    search.fill("qqqx.l")
    expect(page.get_by_role("option")).to_have_text(
        ["Open QQQX.L as a stock or fund", "Open QQQX.L-USD as a coin"]
    )
    search.press("Enter")
    expect(page).to_have_url(re.compile(r"#/stock/QQQX\.L$"))


def test_searching_for_the_asset_on_screen_goes_back_to_its_title(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    search = _search(page)
    search.fill("XMPL")
    search.press("Enter")
    expect(page.get_by_role("heading", level=1)).to_be_focused()
    assert len(api.requests("predict")) == 1


def test_text_that_is_no_symbol_gets_a_hint(page, api) -> None:
    _open(page, "")
    search = _search(page)
    search.fill("which one is best")
    search.press("Enter")
    expect(page.locator("#search-hint")).to_contain_text("Type a symbol such as AAPL")
    expect(search).to_be_focused()


# One asset


def test_a_link_opens_exactly_the_forecast_it_was_shared_for(page, api) -> None:
    _open(page, "#/stock/XPNC.L?days=14&midpoint=similar&currency=EUR")
    expect(_statement(page)).to_contain_text("Between €")
    expect(page).to_have_title("Example Pence plc (XPNC.L) - Aurion")
    assert api.requests("predict") == [
        {
            "symbol": "XPNC.L",
            "asset_type": "stock",
            "horizon": 14,
            "engine": "ml",
            "display_currency": "EUR",
        }
    ]
    expect(page.get_by_role("radio", name="14")).to_be_checked()
    expect(page.get_by_role("radio", name="Similar periods")).to_be_checked()
    expect(page.get_by_label("Prices in")).to_have_value("EUR")
    expect(page.get_by_test_id("settings-help")).to_contain_text("not the exchange rate")


def test_the_forecast_comes_with_its_record(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_have_text(re.compile(r"Between \$101 and \$117 on 4 February"))
    expect(page.get_by_test_id("statement-note")).to_have_text(
        "7.2% below to 7.7% above the last close."
    )
    expect(page.get_by_test_id("verdict")).to_contain_text("about as often as intended")
    expect(page.get_by_test_id("held")).to_have_text(
        "It held on 88 of 100 test days. It is built to hold on 80."
    )
    expect(page.locator("main")).to_contain_text("only 12 fit side by side")
    expect(page.get_by_test_id("sources")).to_contain_text("Yahoo Finance, daily closes")
    expect(page.locator("#announcer")).to_contain_text("The range held on 88 of 100 test days")


def test_settings_change_the_question_and_the_address(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("on 4 February")

    page.get_by_role("radio", name="7", exact=True).check(force=True)
    expect(_statement(page)).to_contain_text("on 31 December")
    expect(page).to_have_url(re.compile(r"#/stock/XMPL\?days=7$"))

    page.get_by_label("Prices in").select_option("EUR")
    expect(_statement(page)).to_contain_text("€")
    expect(page).to_have_url(re.compile(r"\?days=7&currency=EUR$"))

    page.get_by_role("radio", name="Similar periods").check(force=True)
    expect(page.get_by_test_id("fallback")).to_be_visible()
    expect(page).to_have_url(re.compile(r"\?days=7&midpoint=similar&currency=EUR$"))
    assert api.requests("predict")[-1]["engine"] == "ml"

    # The answer is known already, so going back to it asks nothing new.
    asked = len(api.requests("predict"))
    page.get_by_role("radio", name="Last price").check(force=True)
    expect(page.get_by_test_id("fallback")).to_have_count(0)
    assert len(api.requests("predict")) == asked


def test_the_old_forecast_stays_readable_while_a_new_one_is_made(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("on 4 February")
    waiting: list[Route] = []
    api.answers["predict"] = waiting.append
    page.get_by_role("radio", name="14").check(force=True)
    expect(page.get_by_test_id("statement-note")).to_contain_text(
        "Working out 14 trading days ahead. This is still the range for 30."
    )
    expect(_statement(page)).to_contain_text("on 4 February")
    expect(page.locator("main")).to_have_attribute("aria-busy", "true")

    answer = _forecast_for(json.loads(waiting[0].request.post_data))
    waiting[0].fulfill(status=200, content_type="application/json", body=json.dumps(answer))
    expect(_statement(page)).to_contain_text("on 12 January")
    expect(page.locator("main")).not_to_have_attribute("aria-busy", "true")


def test_opening_another_asset_cancels_the_forecast_that_was_pending(page, api) -> None:
    waiting: list[Route] = []
    api.answers["predict"] = lambda route: (
        waiting.append(route) if "XWLD" in route.request.post_data else _answer(route)
    )
    _open(page, "#/stock/XWLD")
    expect(page.get_by_test_id("statement-note")).to_contain_text("Collecting prices")
    with page.expect_event("requestfailed"):
        page.evaluate("() => { location.hash = '#/stock/XMPL'; }")
    expect(page.get_by_role("heading", level=1)).to_contain_text("Example Industries")
    expect(_statement(page)).to_contain_text("$117")
    expect(page.get_by_test_id("failure")).to_have_count(0)


def _answer(route: Route) -> None:
    body = json.dumps(_forecast_for(json.loads(route.request.post_data)))
    route.fulfill(status=200, content_type="application/json", body=body)


def test_a_failure_clears_numbers_that_answer_another_question(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    api.answers["predict"] = _error("insufficient_history", 400)
    page.get_by_role("radio", name="45").check(force=True)
    expect(page.get_by_test_id("failure")).to_contain_text("Too little price history for XMPL")
    expect(page.get_by_role("link", name="Back to the market")).to_be_visible()
    expect(_statement(page)).to_be_hidden()
    expect(page.get_by_test_id("plate")).to_have_count(0)


def test_a_failed_refresh_keeps_the_same_forecast_and_says_so(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    api.answers["predict"] = _error("provider_unavailable", 502, retryable=True)
    page.get_by_role("button", name="Refresh").click()
    failure = page.get_by_test_id("failure")
    expect(failure).to_contain_text("Yahoo Finance did not answer")
    expect(failure).to_contain_text("Below is the forecast that was made on 22 December 2026")
    expect(_statement(page)).to_contain_text("$117")


def test_a_fallback_cannot_be_missed(page, api) -> None:
    _open(page, "#/stock/XWLD?midpoint=similar")
    notice = page.get_by_test_id("fallback")
    expect(notice).to_contain_text("This forecast uses the last price instead")
    expect(notice).to_contain_text("Size of the miss: failed. 6.61% on average")
    expect(notice).to_contain_text("The last price missed by 6.40%")
    expect(notice.locator("li[data-passed='true']")).to_have_count(2)
    expect(page.get_by_test_id("settings-help")).to_contain_text("could not be used here")
    # Before the headline, in reading order and on the screen.
    assert notice.bounding_box()["y"] < _statement(page).bounding_box()["y"]


def test_a_forecast_around_similar_periods_says_so(page, api) -> None:
    _open(page, "#/stock/XTRD?days=14&midpoint=similar")
    expect(_statement(page)).to_contain_text("Between $305 and $320")
    expect(page.get_by_test_id("fallback")).to_have_count(0)
    expect(page.get_by_test_id("verdict")).to_contain_text("too narrow")
    expect(page.get_by_test_id("settings-help")).to_contain_text("The middle is $312 (+2.8%)")


def test_old_and_repaired_prices_are_mentioned_on_a_phone(new_page) -> None:
    page = new_page(viewport=PHONE)
    Api(page)
    _open(page, "#/stock/XPNC.L")
    notes = page.get_by_test_id("data-note")
    expect(notes).to_have_count(2)
    expect(notes.first).to_contain_text("These prices are old. The last one is from 21 Dec 2026")
    expect(notes.last).to_contain_text("Dropped 3 days without a closing price")
    expect(page.get_by_test_id("sources")).to_contain_text("The exchange quotes this share in")


def test_an_untested_edge_looks_the_same_in_the_legend(page, api) -> None:
    _open(page, "#/stock/XNEW")
    expect(page.locator(".legend")).to_contain_text("thin because it has not been tested")
    _open(page, "#/stock/XMPL")
    expect(page.locator(".legend")).to_contain_text("of its length: the share of test days")


def test_the_first_question_is_asked_once(page, api) -> None:
    _open(page, "#/stock/XMPL?days=14")
    expect(_statement(page)).to_contain_text("$")
    assert len(api.requests("predict")) == 1
    page.goto("/#/")
    expect(_rows(page, "suggested")).to_have_count(6)
    page.reload()
    expect(_rows(page, "suggested")).to_have_count(6)
    # One for stocks and one for coins, on each of the two visits to the market.
    assert len(api.requests("top-assets")) == 4


def test_a_similar_period_goes_to_the_chart_and_so_does_the_keyboard(page, api) -> None:
    _open(page, "#/stock/XTRD?days=14&midpoint=similar")
    page.locator(".similar-pick").first.click()
    show = page.get_by_role("button", name="Show the chart")
    show.focus()
    page.keyboard.press("Enter")
    expect(page.get_by_test_id("plate").get_by_role("slider")).to_be_focused()
    expect(page.get_by_test_id("plate").locator(".plate-end-pick")).to_be_visible()


def test_an_untested_range_shows_no_hold_rate(page, api) -> None:
    _open(page, "#/stock/XNEW")
    expect(page.get_by_test_id("verdict")).to_have_text("This range has not been tested")
    expect(page.get_by_test_id("held")).to_be_hidden()
    expect(page.get_by_test_id("past-tests")).to_contain_text("too little price history")
    assert api.requests("range-history") == []


def test_past_tests_load_when_the_reader_comes_near(new_page) -> None:
    page = new_page(viewport=PHONE)
    api = Api(page)
    _open(page, "#/stock/XWLD")
    expect(_statement(page)).to_contain_text("$141")
    page.wait_for_timeout(300)
    assert api.requests("range-history") == []
    page.get_by_test_id("past-tests").scroll_into_view_if_needed()
    expect(page.locator(".past-tests-figure")).to_have_attribute("data-state", "ready")
    assert api.requests("range-history") == [
        {"symbol": "XWLD", "asset_type": "stock", "horizon": "30"}
    ]


def test_the_link_can_be_copied(new_page) -> None:
    page = new_page(permissions=["clipboard-read", "clipboard-write"])
    Api(page)
    _open(page, "#/stock/XMPL?days=7")
    expect(_statement(page)).to_contain_text("$")
    page.get_by_role("button", name="Copy link").click()
    expect(page.get_by_role("button", name="Link copied")).to_be_visible()
    copied = page.evaluate("() => navigator.clipboard.readText()")
    assert copied.endswith("/#/stock/XMPL?days=7")


# Waiting and failing


def test_the_page_has_its_shape_before_the_forecast_arrives(page, api) -> None:
    api.answers["predict"] = lambda route: None
    _open(page, "#/stock/XMPL")
    expect(page.get_by_test_id("statement-note")).to_have_text(
        "Collecting prices and testing the range."
    )
    expect(page.get_by_role("heading", level=1)).to_have_text("XMPL")
    expect(page.locator(".surface")).to_be_visible()
    assert page.locator(".statement .ghost").count() == 2


def test_a_slow_answer_is_explained(page, api) -> None:
    api.answers["predict"] = lambda route: None
    page.clock.install()
    _open(page, "#/stock/XMPL")
    expect(page.get_by_test_id("statement-note")).to_contain_text("Collecting prices")
    page.clock.fast_forward(5_500)
    expect(page.get_by_test_id("statement-note")).to_contain_text("Still working")


@pytest.mark.parametrize(
    ("answer", "title", "help_text"),
    [
        (_error("not_found", 404), "No prices found for ZZZZ", "INGA.AS for Amsterdam"),
        (_error("insufficient_history", 400), "Too little price history", "at least 60"),
        (
            _error("no_recent_prices", 400, "The last price for ZZZZ is from 2021-03-03."),
            "no longer has new prices",
            "2021-03-03",
        ),
        (
            _error("provider_unavailable", 502, retryable=True),
            "Yahoo Finance did not answer",
            "within a few minutes",
        ),
        (_error("forecast_timeout", 504, retryable=True), "took too long", "second try"),
        ((500, "<html>Bad gateway</html>", {}), "Something went wrong", "Try again"),
    ],
    ids=["not-found", "short-history", "delisted", "provider-down", "timeout", "not-json"],
)
def test_a_failure_says_what_happened_and_what_to_do(page, api, answer, title, help_text) -> None:
    api.answers["predict"] = answer
    _open(page, "#/stock/ZZZZ")
    failure = page.get_by_test_id("failure")
    expect(failure).to_contain_text(title)
    expect(failure).to_contain_text(help_text)
    expect(_statement(page)).to_be_hidden()


def test_a_coin_asked_for_as_a_stock_is_one_step_away(page, api) -> None:
    api.answers["predict"] = _error("wrong_asset_type", 400)
    _open(page, "#/stock/BTC-USD")
    expect(page.get_by_test_id("failure")).to_contain_text("BTC-USD is a coin, not a stock")
    page.get_by_role("link", name="Open the coin BTC").click()
    expect(page).to_have_url(re.compile(r"#/crypto/BTC-USD"))


def test_an_unknown_stock_may_be_a_coin(page, api) -> None:
    api.answers["predict"] = _error("not_found", 404)
    _open(page, "#/stock/PEPE")
    page.get_by_role("link", name="Look for a coin called PEPE").click()
    expect(page).to_have_url(re.compile(r"#/crypto/PEPE-USD$"))


def test_an_unknown_symbol_comes_with_what_looks_like_it(page, api) -> None:
    api.answers["predict"] = _error("not_found", 404)
    _open(page, "#/stock/XMP")
    suggestions = page.get_by_test_id("failure").get_by_test_id("suggestions")
    expect(suggestions.get_by_role("link")).to_have_text(["Example Industries (XMPL)"])
    del api.answers["predict"]
    suggestions.get_by_role("link").click()
    expect(page).to_have_url(re.compile(r"#/stock/XMPL$"))
    expect(_statement(page)).to_contain_text("$117")
    expect(page.get_by_role("heading", level=1)).to_be_focused()


def test_a_view_that_does_not_load_says_so(page, api) -> None:
    page.route("**/js/views/how.js", lambda route: route.abort())
    _open(page, "")
    expect(_rows(page, "suggested")).to_have_count(6)
    page.get_by_role("link", name="How it works").click()
    expect(page.get_by_test_id("failure")).to_contain_text("Aurion cannot be reached")
    page.unroute("**/js/views/how.js")
    page.get_by_role("button", name="Try again").click()
    expect(page.get_by_role("heading", level=1)).to_have_text("How Aurion works")


def _damaged(**changes: object) -> dict:
    return {**_fixture("predict-stock"), **changes}


@pytest.mark.parametrize(
    "answer",
    [
        {},
        [],
        "not json",
        _damaged(forecast=[]),
        _damaged(forecast=[{"date": "2026-12-22", "predicted": None}] * 30),
        _damaged(summary=None),
        _damaged(engine_used="stat_fallback", degradation_code=None),
    ],
    ids=["empty", "list", "text", "no-days", "no-prices", "no-summary", "no-reason"],
)
def test_an_unreadable_answer_is_reported_and_never_drawn(page, api, answer) -> None:
    api.answers["predict"] = answer
    _open(page, "#/stock/XMPL")
    expect(page.get_by_test_id("failure")).to_contain_text("The answer could not be read")
    expect(_statement(page)).to_be_hidden()
    expect(page.locator("main")).not_to_contain_text("NaN")
    expect(page.locator("main")).not_to_contain_text("undefined")


def test_a_rate_limit_counts_down_and_retries_when_asked_to(page, api) -> None:
    api.answers["predict"] = _error("rate_limited", 429, retryable=True, Retry_After="42")
    page.clock.install()
    _open(page, "#/stock/XMPL")
    failure = page.get_by_test_id("failure")
    clock = page.get_by_test_id("countdown")
    expect(clock).to_have_text("You can ask again in 42 seconds.")
    expect(failure.get_by_role("button", name="Try again")).to_be_disabled()
    page.clock.run_for(40_000)
    expect(clock).to_have_text(re.compile(r"in [12] seconds?\."))

    failure.get_by_role("checkbox", name="Try again by itself when the time is up").check()
    del api.answers["predict"]
    page.clock.run_for(3_000)
    expect(_statement(page)).to_contain_text("$117")
    expect(failure).to_have_count(0)


def test_offline_shows_the_saved_forecast_with_its_date(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    api.answers["predict"] = lambda route: route.abort("internetdisconnected")
    page.reload()
    failure = page.get_by_test_id("failure")
    expect(failure).to_contain_text("Aurion cannot be reached")
    expect(failure).to_contain_text("Below is the forecast that was made on 22 December 2026")
    expect(_statement(page)).to_contain_text("$117")


def test_offline_without_a_copy_lists_what_is_saved(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    api.answers["predict"] = lambda route: route.abort("internetdisconnected")
    _open(page, "#/crypto/ETH-USD")
    page.reload()
    expect(page.get_by_test_id("failure")).to_contain_text("Aurion cannot be reached")
    expect(_statement(page)).to_be_hidden()
    page.get_by_role("link", name="Example Industries, 30 trading days").click()
    expect(_statement(page)).to_contain_text("$117")


@pytest.mark.parametrize("figure", ["plate", "tally", "mini", "table"])
def test_a_figure_that_fails_never_takes_the_numbers_down(page, api, figure) -> None:
    page.route(f"**/js/figures/{figure}.js", lambda route: route.abort())
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    expect(page.get_by_test_id("held")).to_contain_text("88 of 100")
    if figure == "plate":
        expect(page.get_by_test_id("figure-failure")).to_contain_text("could not be drawn")
        expect(page.get_by_test_id("table")).to_have_attribute("open", "")
    page.goto("/#/")
    expect(_rows(page, "suggested")).to_have_count(6)


def test_a_forecast_without_history_is_still_a_forecast(page, api) -> None:
    api.answers["predict"] = {**_fixture("predict-stock"), "history": []}
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    expect(page.get_by_test_id("figure-failure")).to_contain_text("no price history to draw")


# What the browser remembers


def test_the_watchlist_survives_a_reload(page, api) -> None:
    _open(page, "")
    expect(page.get_by_test_id("watchlist")).to_contain_text("Nothing saved yet")
    page.get_by_role("button", name="Add Example Wild Holdings (XWLD) to watchlist").click()
    expect(_rows(page, "watchlist")).to_have_count(1)
    page.reload()
    expect(_rows(page, "watchlist")).to_have_count(1)
    expect(_rows(page, "watchlist")).to_contain_text("Example Wild Holdings")
    # A saved asset is not suggested as well.
    expect(_rows(page, "suggested")).to_have_count(5)


def test_the_watchlist_can_be_changed_with_the_keyboard(page, api) -> None:
    items = [{"symbol": s, "asset_type": "stock"} for s in ("XMPL", "XWLD")]
    _store(page, watchlist=items)
    _open(page, "")
    rows = _rows(page, "watchlist")
    expect(rows).to_have_count(2)
    first = rows.first.get_by_role("button", name="Remove Example Wild Holdings")
    first.focus()
    first.press("Enter")
    expect(rows).to_have_count(1)
    last = rows.get_by_role("button", name="Remove Example Industries")
    expect(last).to_be_focused()
    last.press("Space")
    expect(rows).to_have_count(0)
    expect(page.get_by_role("heading", name="Your watchlist")).to_be_focused()


@pytest.mark.parametrize("stored", ["{broken", "null", '{"a": 1}', '[null, {"symbol": 5}, "x"]'])
def test_damaged_storage_does_not_break_the_app(page, api, stored) -> None:
    keys = ["watchlist", "recent", "forecasts", "rows", "theme"]
    page.add_init_script(
        f"for (const key of {json.dumps(keys)})"
        f" localStorage.setItem('aurion-' + key, {json.dumps(stored)});"
    )
    _open(page, "")
    expect(_rows(page, "suggested")).to_have_count(6)
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")


def test_blocked_storage_costs_only_the_memory(page, api) -> None:
    page.add_init_script(
        "Object.defineProperty(window, 'localStorage',"
        " { get() { throw new DOMException('Blocked', 'SecurityError'); } });"
    )
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    page.get_by_role("button", name="Add to watchlist").click()
    expect(page.get_by_test_id("message")).to_contain_text("does not let Aurion store anything")
    page.get_by_role("link", name="Market", exact=True).click()
    expect(_rows(page, "watchlist")).to_contain_text("Example Industries")


def test_the_theme_follows_the_reader(new_page) -> None:
    page = new_page(color_scheme="dark")
    Api(page)
    _open(page, "#/how")
    background = "() => getComputedStyle(document.body).backgroundColor"
    dark = page.evaluate(background)
    page.evaluate(
        "() => window.addEventListener('aurion:theme', (e) => { window.seen = e.detail; })"
    )
    page.get_by_role("button", name="Use the light theme").click()
    assert page.evaluate(background) != dark
    assert page.evaluate("() => window.seen") == "light"
    page.reload()
    expect(page.get_by_role("button", name="Use the dark theme")).to_be_visible()
    assert page.evaluate(background) != dark


# Moving around


def test_going_back_returns_to_the_same_place(new_page) -> None:
    page = new_page(viewport=PHONE)
    Api(page)
    _open(page, "")
    row = _rows(page, "suggested").filter(has_text="Example Pence")
    row.scroll_into_view_if_needed()
    page.wait_for_timeout(100)
    place = page.evaluate("() => window.scrollY")
    assert place > 300
    row.get_by_role("link").click()
    expect(_statement(page)).to_contain_text("Between")
    assert page.evaluate("() => window.scrollY") == 0
    expect(page.get_by_role("heading", level=1)).to_be_focused()
    page.go_back()
    expect(row).to_be_visible()
    page.wait_for_function(f"() => Math.abs(window.scrollY - {place}) < 3")


def test_every_view_can_be_reached_and_named(page, api) -> None:
    _open(page, "")
    page.get_by_role("link", name="How it works").click()
    expect(page).to_have_title("How Aurion works - Aurion")
    expect(page.get_by_role("heading", level=1)).to_be_focused()
    expect(page.get_by_role("link", name="How it works")).to_have_attribute("aria-current", "page")
    expect(page.locator("main")).to_contain_text("2,831")
    _open(page, "#/nowhere")
    expect(page.get_by_role("heading", level=1)).to_have_text("There is nothing at this address")
    page.get_by_role("link", name="Go to the market").click()
    expect(page).to_have_title("Market - Aurion")


def test_the_skip_link_comes_first(page, api) -> None:
    _open(page, "#/how")
    page.keyboard.press("Tab")
    skip = page.get_by_role("link", name="Skip to the content")
    expect(skip).to_be_focused()
    skip.press("Enter")
    expect(page.locator("main")).to_be_focused()
    expect(page).to_have_title("How Aurion works - Aurion")


STAND_IN_OPENING = """
export function playOpening({ onClose }) {
  window.played = (window.played ?? 0) + 1;
  onClose();
  return { close() {} };
}
"""


def _count_openings(page: Page) -> None:
    page.route(
        "**/js/opening/opening.js",
        lambda route: route.fulfill(content_type="text/javascript", body=STAND_IN_OPENING),
    )


def test_the_opening_plays_once(new_page) -> None:
    page = new_page(first_visit=True)
    Api(page)
    _count_openings(page)
    _open(page, "")
    page.wait_for_function("() => window.played === 1")
    page.reload()
    expect(_rows(page, "suggested")).to_have_count(6)
    assert page.evaluate("() => window.played") is None

    page.get_by_role("link", name="How it works").click()
    page.get_by_role("button", name="Play the opening").click()
    page.wait_for_function("() => window.played === 1")


@pytest.mark.parametrize(
    ("address", "motion"),
    [("#/stock/XMPL", "no-preference"), ("", "reduce")],
    ids=["deep-link", "reduced-motion"],
)
def test_the_opening_stays_away(new_page, address, motion) -> None:
    page = new_page(first_visit=True, reduced_motion=motion)
    Api(page)
    _count_openings(page)
    _open(page, address)
    expect(page.get_by_role("heading", level=1)).to_be_visible()
    page.wait_for_timeout(500)
    assert page.evaluate("() => window.played") is None


def test_the_real_opening_can_be_skipped(new_page) -> None:
    page = new_page(first_visit=True)
    Api(page)
    _open(page, "")
    page.get_by_role("button", name="Skip").click()
    expect(page.get_by_role("button", name="Skip")).to_have_count(0)
    expect(page.get_by_role("heading", level=1)).to_be_focused()
    expect(_rows(page, "suggested")).to_have_count(6)


def test_how_it_works_shows_what_it_says(page, api) -> None:
    _open(page, "#/how")
    marks = page.locator(".tally-mark[data-day='held']")
    expect(marks).to_have_count(80)
    wrong = page.locator(".past-tests-story")
    page.get_by_role("button", name="Play the opening").scroll_into_view_if_needed()
    expect(wrong).to_contain_text("first closed below the range on day 2")
    expect(wrong).to_contain_text("outside on 29 of 30 days")


# The page as a whole

VIEWS = {
    "market": "",
    "asset": "#/stock/XMPL",
    "fallback": "#/stock/XWLD?midpoint=similar",
    "notes": "#/stock/XPNC.L",
    "how": "#/how",
    "missing": "#/nowhere",
}


def _visit(page: Page, view: str) -> None:
    """Opens a view and waits until all its figures are there."""
    _open(page, VIEWS[view])
    if view == "market":
        expect(_rows(page, "suggested")).to_have_count(6)
    elif view in ("asset", "fallback", "notes"):
        expect(_statement(page)).to_contain_text("Between")
        page.get_by_test_id("past-tests").scroll_into_view_if_needed()
        page.get_by_test_id("table").locator("summary").click()
    expect(page.locator(".figure[data-state='loading']")).to_have_count(0)


# Both sides of every width at which the layout changes, and common screens in between.
WIDTHS = [
    320,
    360,
    375,
    480,
    640,
    641,
    768,
    900,
    901,
    1024,
    1100,
    1101,
    1200,
    1201,
    1280,
    1360,
    1361,
    1920,
]


@pytest.mark.parametrize("width", [920, 1024, 1101, 1280])
def test_the_chart_choice_keeps_its_words_apart(new_page, width) -> None:
    page = new_page(viewport={"width": width, "height": 800})
    Api(page)
    _open(page, "#/stock/XMPL")
    choice = page.get_by_role("group", name="History shown")
    name = choice.locator("legend").bounding_box()
    first = choice.locator("label").first.bounding_box()
    assert name["x"] + name["width"] <= first["x"]


@pytest.mark.parametrize("width", [320, 375])
def test_every_hold_rate_fits_on_a_phone(new_page, width) -> None:
    page = new_page(viewport={"width": width, "height": 740})
    Api(page)
    _open(page, "#/stock/XMPL")
    page.get_by_role("heading", name="Every past test").scroll_into_view_if_needed()
    table = page.get_by_role("group", name="Table of past tests")
    table.scroll_into_view_if_needed()
    assert table.evaluate("e => e.scrollWidth - e.clientWidth") == 0


@pytest.mark.parametrize("view", VIEWS)
def test_nothing_sticks_out_sideways(page, api, view) -> None:
    _visit(page, view)
    too_wide = {}
    for width in WIDTHS:
        page.set_viewport_size({"width": width, "height": 800})
        page.wait_for_timeout(150)
        extra = page.evaluate("() => document.documentElement.scrollWidth - innerWidth")
        if extra > 0:
            too_wide[width] = extra
    assert too_wide == {}


AUDIT = (ROOT / "tests" / "web" / "helpers" / "audit.js").read_text(encoding="utf-8")


@pytest.mark.parametrize("theme", ["light", "dark"])
@pytest.mark.parametrize("view", VIEWS)
def test_names_landmarks_contrast_and_targets(new_page, view, theme) -> None:
    page = new_page(viewport=PHONE, color_scheme=theme)
    Api(page)
    _visit(page, view)
    assert page.evaluate(AUDIT) == []


@pytest.mark.parametrize("viewport", [PHONE, DESKTOP], ids=["phone", "desktop"])
@pytest.mark.parametrize("view", ["market", "asset"])
def test_nothing_moves_when_the_data_arrives(new_page, view, viewport) -> None:
    page = new_page(viewport=viewport)
    api = Api(page)
    waiting: list[Route] = []
    held_back = "quotes" if view == "market" else "predict"
    api.answers[held_back] = waiting.append
    page.add_init_script("""
        window.shift = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shift += entry.value;
        }).observe({ type: "layout-shift", buffered: true });
    """)
    _open(page, VIEWS[view])
    page.evaluate("() => document.fonts.ready.then(() => true)")
    page.wait_for_timeout(600)
    asked = api.requests(held_back)[-1]
    answer = api._quotes(asked) if view == "market" else _forecast_for(asked)
    waiting[-1].fulfill(status=200, content_type="application/json", body=json.dumps(answer))
    expect(page.locator(".figure[data-state='ready']").first).to_be_visible()
    page.wait_for_timeout(600)
    assert page.evaluate("() => window.shift") < 0.05


def test_paper_gets_the_forecast_without_the_controls(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    page.emulate_media(media="print")
    expect(_statement(page)).to_be_visible()
    expect(page.locator(".settings")).to_be_hidden()
    expect(page.locator("#search")).to_be_hidden()


def test_a_fallback_is_readable_on_paper(page, api) -> None:
    _open(page, "#/stock/XWLD?midpoint=similar")
    expect(page.get_by_test_id("fallback")).to_be_visible()
    page.emulate_media(media="print")
    problems = page.evaluate(AUDIT)
    assert [problem for problem in problems if problem.startswith("contrast")] == []


# The service worker, with the real API


@pytest.fixture
def installed_page(new_page) -> Page:
    page = new_page(service_workers="allow")
    page.goto("/#/how", wait_until="load")
    page.evaluate("() => navigator.serviceWorker.ready.then(() => true)")
    page.wait_for_function("() => navigator.serviceWorker.controller !== null")
    return page


def test_the_app_starts_without_a_connection(installed_page) -> None:
    page = installed_page
    _open(page, "#/stock/AAPL")
    expect(_statement(page)).to_contain_text("Between")
    page.context.set_offline(True)
    page.reload()
    expect(page.get_by_test_id("failure")).to_contain_text("You are offline")
    expect(_statement(page)).to_contain_text("Between")
    expect(page.locator(".plate")).to_have_attribute("data-state", "ready")
    page.get_by_role("link", name="How it works").click()
    expect(page.get_by_role("heading", level=1)).to_have_text("How Aurion works")


def test_the_service_worker_leaves_other_caches_alone(installed_page) -> None:
    page = installed_page
    page.evaluate("""async () => {
        await caches.open('another-app-v1');
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((registration) => registration.unregister()));
        await navigator.serviceWorker.register('/sw.js?again');
        await navigator.serviceWorker.ready;
    }""")
    assert page.evaluate("() => caches.has('another-app-v1')")


# A first visit (no controller at load) that later finds a waiting update. A fake
# service-worker container lets the test fire controllerchange on demand.
FAKE_FIRST_VISIT_WITH_WAITING_UPDATE = """
(() => {
  const listeners = [];
  const worker = { postMessage: (message) => { window.messages.push(message.type); } };
  window.messages = [];
  window.takeOver = () => listeners.forEach((listener) => listener());
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      controller: null,
      register: () => Promise.resolve({ waiting: worker, installing: null, addEventListener() {} }),
      addEventListener: (type, listener) => { if (type === "controllerchange") listeners.push(listener); },
    },
  });
})();
"""


def test_an_update_waits_until_the_reader_reloads(page, api) -> None:
    page.add_init_script(FAKE_FIRST_VISIT_WITH_WAITING_UPDATE)
    page.goto("/#/how", wait_until="load")
    expect(page.get_by_test_id("update")).to_contain_text("A new version of Aurion is ready")

    # The first install claiming the page is expected and must not reload it.
    page.evaluate("() => { window.stayed = true; window.takeOver(); }")
    page.wait_for_timeout(300)
    assert page.evaluate("() => window.stayed === true")

    page.get_by_role("button", name="Reload").click()
    assert page.evaluate("() => window.messages") == ["SKIP_WAITING"]
    with page.expect_navigation():
        page.evaluate("() => { window.takeOver(); }")


# The real API


def test_real_market(page) -> None:
    _open(page, "")
    rows = _rows(page, "suggested")
    expect(rows).to_have_count(12, timeout=45_000)
    expect(rows.locator(".row-range")).to_have_count(12)


@pytest.mark.parametrize(
    "address", ["#/stock/AAPL?days=7", "#/crypto/BTC?days=14&midpoint=similar"]
)
def test_real_forecast(page, address) -> None:
    _open(page, address)
    expect(_statement(page)).to_contain_text("Between", timeout=45_000)
    expect(page.get_by_test_id("held")).to_contain_text("of 100 test days")
    page.get_by_test_id("past-tests").scroll_into_view_if_needed()
    expect(page.locator(".past-tests-figure")).to_have_attribute("data-state", "ready")
    expect(page.get_by_test_id("failure")).to_have_count(0)


def test_real_failures(page) -> None:
    _open(page, "#/stock/ZZTOP")
    expect(page.get_by_test_id("failure")).to_contain_text("No prices found for ZZTOP")
    _open(page, "#/stock/NEWCO")
    expect(page.get_by_test_id("failure")).to_contain_text("Too little price history for NEWCO")


def test_real_search(page) -> None:
    _open(page, "#/how")
    _search(page).fill("bitcoin")
    page.get_by_role("option").filter(has_text="BTC-USD").click()
    expect(page).to_have_url(re.compile(r"#/crypto/BTC-USD$"))
    expect(_statement(page)).to_contain_text("Between", timeout=45_000)
