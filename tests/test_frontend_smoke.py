"""The web app in a real browser: every view, every state, and the ways between them.

Most tests answer the API from the recorded answers in tests/fixtures/api. The tests at the end use
the real API of tests/browser_server.py, which only replaces Yahoo.
"""

from __future__ import annotations

import contextlib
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
from urllib.parse import parse_qs, unquote, urlparse
from urllib.request import urlopen

import pytest
from playwright.sync_api import Browser, BrowserContext, Page, Route, expect, sync_playwright
from playwright.sync_api import Error as PlaywrightError

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "api"
PYTHON_EXE = os.environ.get("PYTHON", sys.executable)
# Optional override for environments whose pre-installed Chromium doesn't match
# the pinned Playwright release (e.g. Claude Code cloud sessions).
CHROMIUM_EXECUTABLE = os.environ.get("AURION_CHROMIUM_EXECUTABLE") or None

# Starting takes a while when several parts of this suite share one machine.
expect.set_options(timeout=15_000)

PHONE = {"width": 375, "height": 812}
SMALL_PHONE = {"width": 360, "height": 800}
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


def _announced(page: Page):
    return page.locator("#announcer")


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
    expect(row).to_contain_text("Ended inside in 92 of 100 tests")
    expect(row).to_contain_text("Built for 80")
    expect(row.locator(".held-in")).to_have_attribute("width", "92")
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
    expect(first).to_contain_text("Ended inside in")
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


def _watch_many(page: Page, api: Api) -> None:
    """A watchlist of 24 shares, whose rows come in two requests."""
    example = _fixture("quotes")
    symbols = [f"S{index:02}" for index in range(24)]

    def answer(route: Route) -> None:
        asked = parse_qs(urlparse(route.request.url).query)["symbols"][0]
        names = [pair.partition(":")[2] for pair in asked.split(",")]
        rows = [
            {**example["quotes"][0], "symbol": name, "requested_symbol": name, "name": name}
            for name in names
        ]
        route.fulfill(json={**example, "quotes": rows, "failures": []})

    api.answers["quotes"] = answer
    _store(page, watchlist=[{"symbol": symbol, "asset_type": "stock"} for symbol in symbols])


def test_rows_that_just_came_are_not_called_saved(page, api) -> None:
    _watch_many(page, api)
    answer = api.answers["quotes"]
    api.answers["quotes"] = lambda route: (
        route.fulfill(status=503, json={}) if "S12" in route.request.url else answer(route)
    )
    _open(page, "")
    failure = page.get_by_test_id("watchlist").get_by_test_id("failure")
    expect(failure).to_be_visible()
    expect(_rows(page, "watchlist")).to_have_count(12)
    expect(failure).not_to_contain_text("saved on")


def test_the_wait_of_a_refusal_counts_from_when_it_came(page, api) -> None:
    # Regression: the list waits for its slower requests, and the countdown started after them.
    _watch_many(page, api)
    answer = api.answers["quotes"]
    waiting: list[Route] = []

    def refuse_the_first(route: Route) -> None:
        if "S00" not in route.request.url:
            waiting.append(route)
            return
        _, body, headers = _error("rate_limited", 429, retryable=True, Retry_After="42")
        route.fulfill(status=429, headers=headers, json=body)

    api.answers["quotes"] = refuse_the_first
    page.clock.install()
    _open(page, "")
    _arrived(page, waiting)
    page.wait_for_timeout(500)
    page.clock.run_for(20_000)
    page.wait_for_timeout(200)
    for route in waiting:
        answer(route)
    clock = page.get_by_test_id("watchlist").get_by_test_id("countdown")
    expect(clock).to_have_text(re.compile(r"in [12]\d seconds"), timeout=3000)


def test_a_new_choice_is_said_once_its_rows_are_there(page, api) -> None:
    _store(page, watchlist=[{"symbol": "XMPL", "asset_type": "stock"}])
    _open(page, "")
    expect(_rows(page, "suggested")).to_have_count(5)
    page.get_by_role("radio", name="Stocks").check(force=True)
    expect(_announced(page)).to_have_text("Stocks: 1 on your watchlist, 4 suggested.")
    page.get_by_role("radio", name="Crypto").check(force=True)
    expect(_announced(page)).to_have_text("Coins: 1 suggested.")


def test_coins_that_cannot_move_are_named_where_coins_are_shown(page, api) -> None:
    _open(page, "")
    note = page.get_by_text("Coins tied to a currency, such as Tether, are left out.")
    expect(note).to_be_visible()
    page.get_by_role("radio", name="Stocks").check(force=True)
    expect(note).to_be_hidden()


def test_a_slow_list_says_so_after_another_choice_too(page, api) -> None:
    api.answers["quotes"] = lambda route: None
    page.clock.install()
    _open(page, "")
    expect(page.locator(".row-ghost").first).to_be_visible()
    page.wait_for_timeout(300)
    page.get_by_role("radio", name="Crypto").check(force=True)
    page.wait_for_timeout(300)
    page.clock.fast_forward(6000)
    expect(page.get_by_test_id("suggested")).to_contain_text("Still collecting prices")


def test_a_second_try_at_the_list_keeps_the_keyboard(page, api) -> None:
    down = _error("provider_unavailable", 502, retryable=True)
    api.answers["quotes"] = down
    _open(page, "")
    again = page.get_by_test_id("failure").get_by_role("button", name="Try again")
    again.press("Enter")
    expect(_announced(page)).to_have_text("Yahoo Finance did not answer")
    expect(again).to_be_focused()
    assert len(api.requests("quotes")) == 2

    del api.answers["quotes"]
    again.press("Enter")
    expect(_rows(page, "suggested")).to_have_count(6)
    expect(page.get_by_role("heading", name="Suggested")).to_be_focused()
    expect(_announced(page)).to_have_text("6 assets are shown.")


def test_a_second_try_at_one_row_keeps_the_keyboard(page, api) -> None:
    answer = _fixture("quotes")
    failure = {"requested_symbol": "XMPL", "asset_type": "stock", "code": "provider_unavailable"}
    api.answers["quotes"] = {
        **answer,
        "quotes": [q for q in answer["quotes"] if q["requested_symbol"] != "XMPL"],
        "failures": [*answer["failures"], {**failure, "message": "No answer.", "retryable": True}],
    }
    _open(page, "")
    row = page.get_by_test_id("suggested").locator("li[data-symbol='XMPL']")
    again = row.get_by_role("button", name="Try again")
    again.press("Enter")
    page.wait_for_timeout(300)
    expect(again).to_be_focused()

    del api.answers["quotes"]
    again.press("Enter")
    expect(row.get_by_role("link")).to_be_focused()


@pytest.mark.parametrize("width", [901, 1100, 1200, 1300])
@pytest.mark.parametrize("prices", [(107.12, 124.4, "USD"), (1_010_000, 1_460_000, "KRW")])
def test_every_row_has_its_figure_on_a_small_laptop(new_page, width, prices) -> None:
    page = new_page(viewport={"width": width, "height": 800})
    lower, upper, currency = prices
    answer = _fixture("quotes")
    rows = [
        {**quote, "currency": currency, "range": {**quote["range"], "lower": lower, "upper": upper}}
        for quote in answer["quotes"]
    ]
    Api(page, {"quotes": {**answer, "quotes": rows}})
    _open(page, "")
    row = _rows(page, "suggested").filter(has_text="Example Industries")
    assert row.locator(".cell-mini").bounding_box()["width"] >= 110
    # The words of one column stay out of the next one, and the last one stays in the row.
    ends = row.evaluate("""(row) => [...row.children].map((cell) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return [cell.getBoundingClientRect().left, range.getBoundingClientRect().right];
    })""")
    assert all(end <= start for (_, end), (start, _) in zip(ends, ends[1:], strict=False))
    assert row.evaluate("(row) => row.scrollWidth - row.clientWidth") <= 0


@pytest.mark.parametrize("width", [901, 1200])
def test_the_range_stays_in_its_column_with_a_large_font(new_page, width) -> None:
    page = new_page(viewport={"width": width, "height": 800})
    Api(page)
    _open(page, "")
    row = _rows(page, "suggested").filter(has_text="Example Wild")
    expect(row).to_contain_text("17.5% below to 21.1% above")
    page.evaluate("document.documentElement.style.fontSize = '125%'")
    room = row.evaluate("""(row) => {
      const [words, next] = [".cell-range", ".cell-record"].map((name) => row.querySelector(name));
      const range = document.createRange();
      range.selectNodeContents(words);
      return next.getBoundingClientRect().left - range.getBoundingClientRect().right;
    }""")
    assert room >= 0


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


@pytest.mark.parametrize(
    ("answer", "reason"),
    [
        (_error("rate_limited", 429), "Too many requests in one minute."),
        (_error("server_error", 500), "The search did not answer."),
    ],
    ids=["rate-limit", "broken"],
)
def test_a_search_that_fails_says_so_and_guesses_nothing(page, api, answer, reason) -> None:
    api.answers["tickers"] = answer
    _open(page, "")
    search = _search(page)
    search.press_sequentially("example")
    hint = page.locator("#search-hint")
    expect(hint).to_have_text(f"{reason} You can still open what you typed.")
    expect(_announced(page)).to_have_text(f"{reason} You can still open what you typed.")
    expect(page.get_by_role("option")).to_have_text(
        ["Open EXAMPLE as a stock or fund", "Open EXAMPLE-USD as a coin"]
    )

    # The name of a company is no symbol, so Enter opens nothing by itself.
    asked = len(api.requests("tickers"))
    search.press("Enter")
    page.wait_for_function("() => !document.querySelector('#search').hasAttribute('aria-busy')")
    assert len(api.requests("tickers")) > asked
    expect(hint).to_be_visible()
    expect(search).to_be_focused()
    expect(page).to_have_title("Market - Aurion")

    search.press("Escape")
    expect(hint).to_be_hidden()
    search.fill("XMPL")
    search.press("Enter")
    expect(page).to_have_url(re.compile(r"#/stock/XMPL$"))


def test_a_search_that_failed_once_does_not_describe_the_field_for_ever(page, api) -> None:
    api.answers["tickers"] = _error("server_error", 500)
    _open(page, "")
    search = _search(page)
    search.press_sequentially("exam")
    expect(page.locator("#search-hint")).to_contain_text("The search did not answer.")
    del api.answers["tickers"]
    search.press_sequentially("ple")
    expect(page.get_by_role("option")).to_contain_text(["Example Industries"])
    # Hidden text still counts for the description of the field.
    expect(search).to_have_accessible_description(re.compile("^Type a symbol such as AAPL"))


def test_a_search_that_fails_late_leaves_the_reader_where_they_are(page, api) -> None:
    waiting: list[Route] = []
    api.answers["tickers"] = waiting.append
    _open(page, "")
    _search(page).fill("example")
    _search(page).press("Enter")
    page.wait_for_function("() => document.querySelector('#search').hasAttribute('aria-busy')")
    page.get_by_role("link", name="How it works").first.click()
    title = page.get_by_role("heading", level=1)
    expect(title).to_be_focused()
    _arrived(page, waiting)
    for route in waiting:
        with contextlib.suppress(PlaywrightError):
            route.fulfill(status=500, json=_error("server_error", 500)[1])
    page.wait_for_function("() => !document.querySelector('#search').hasAttribute('aria-busy')")
    expect(title).to_be_focused()
    expect(page.locator("#search-hint")).to_be_hidden()


def test_no_match_still_tells_what_can_be_opened(page, api) -> None:
    _open(page, "")
    _search(page).press_sequentially("zzqx")
    expect(_announced(page)).to_have_text("No matches. 2 ways to open what you typed.")
    _search(page).fill("which one")
    expect(_announced(page)).to_have_text("No matches.")


def test_searching_for_the_asset_on_screen_leaves_its_options_and_goes_to_the_title(
    page, api
) -> None:
    _open(page, "#/stock/XMPL?days=14")
    expect(_statement(page)).to_contain_text("Between")
    search = _search(page)
    search.fill("XMPL")
    search.press("Enter")
    expect(page).to_have_url(re.compile(r"#/stock/XMPL$"))
    expect(page.get_by_role("heading", level=1)).to_be_focused()


def test_the_chosen_option_shows_in_forced_colors(new_page) -> None:
    page = new_page(forced_colors="active")
    Api(page)
    _open(page, "")
    search = _search(page)
    search.press_sequentially("exam")
    expect(page.get_by_role("option").first).to_be_visible()
    search.press("ArrowDown")
    outline = "(option) => getComputedStyle(option).outlineStyle"
    assert page.get_by_role("option").first.evaluate(outline) == "solid"
    assert page.get_by_role("option").nth(1).evaluate(outline) == "none"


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
        "Built to hold 8 times in 10. It runs from 7.2% below to 7.7% above the last close."
    )
    record = page.get_by_test_id("record")
    ended = "In tests, the price ended inside 92 times in 100"
    expect(record.get_by_role("heading")).to_have_text(ended)
    expect(record.locator(".tally-mark[data-day='held']")).to_have_count(92)
    expect(record).to_contain_text("the price was inside on 88 of 100")
    expect(record).to_contain_text("only 12 fit side by side")
    expect(page.get_by_test_id("sources")).to_contain_text("Yahoo Finance, daily closes")
    # The day in the headline is what is said and described, not a promise about every day.
    expect(page.locator("#announcer")).to_contain_text(f"on 4 February. {ended}.")
    expect(page.get_by_test_id("plate").locator("p.visually-hidden")).to_contain_text(
        f"Between $101 and $117 on 4 February. {ended}."
    )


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


def _arrived(page: Page, waiting: list[Route], number: int = 1) -> Route:
    """The request with this number, once it is there: the page can be ahead of it."""
    for _ in range(100):
        if len(waiting) >= number:
            return waiting[number - 1]
        page.wait_for_timeout(100)
    raise AssertionError(f"request {number} did not come within ten seconds")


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

    _answer(_arrived(page, waiting))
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
    # The checks that were passed are in the full list only.
    expect(notice.locator("li")).to_have_count(1)
    notice.get_by_role("button", name="See all checks").click()
    full = page.get_by_role("region", name="Last price or similar periods: which was closer")
    expect(full.get_by_role("heading", level=2)).to_be_focused()
    expect(full.locator("li[data-passed='true']")).to_have_count(2)
    expect(page.get_by_test_id("settings-help")).to_contain_text("could not be used here")
    # Before the headline, in reading order and on the screen.
    assert notice.bounding_box()["y"] < _statement(page).bounding_box()["y"]


def test_a_fallback_without_past_tests_offers_no_list_that_is_not_there(page, api) -> None:
    # Regression: with too little history the button did nothing, for the list was not on the page.
    api.answers["predict"] = {**_fixture("predict-fallback"), "comparison": []}
    _open(page, "#/stock/XWLD?midpoint=similar")
    expect(page.get_by_test_id("fallback")).to_contain_text("Size of the miss: failed.")
    expect(page.get_by_role("button", name="See all checks")).to_have_count(0)


def test_a_forecast_around_similar_periods_says_so(page, api) -> None:
    _open(page, "#/stock/XTRD?days=14&midpoint=similar")
    expect(_statement(page)).to_contain_text("Between $305 and $320")
    expect(page.get_by_test_id("fallback")).to_have_count(0)
    expect(page.get_by_test_id("record")).to_contain_text("Across all days it was too narrow")
    expect(page.get_by_test_id("settings-help")).to_contain_text("The middle is $312 (+2.8%)")


def test_old_prices_get_a_note_and_a_missing_day_only_a_line(new_page) -> None:
    page = new_page(viewport=PHONE)
    api = Api(page)
    _open(page, "#/stock/XPNC.L")
    notes = page.get_by_test_id("data-note")
    expect(notes).to_have_count(1)
    expect(notes).to_contain_text("These prices are old. The last one is from 21 Dec 2026")
    expect(page.get_by_test_id("sources")).to_contain_text("The exchange quotes this share in")

    forecast = _fixture("predict-stock")
    missing = (
        "Yahoo has no closing price for 22 December yet, so the range starts from 21 December."
    )
    source = {**forecast["source"], "data_quality": "patched", "data_warnings": [missing]}
    api.answers["predict"] = {**forecast, "source": source}
    _open(page, "#/stock/XMPL")
    expect(page.locator(".close-line")).to_contain_text(f"on 21 Dec 2026. New York. {missing}")
    expect(notes).to_have_count(0)
    expect(page.get_by_test_id("sources")).to_contain_text("Last close used")


def test_an_untested_edge_looks_the_same_in_the_legend(page, api) -> None:
    _open(page, "#/stock/XNEW")
    expect(page.locator(".legend")).to_contain_text("thin because it has not been tested")
    _open(page, "#/stock/XMPL")
    expect(page.locator(".legend li").last).to_have_text("Edge of the range")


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
    record = page.get_by_test_id("record")
    expect(record.get_by_role("heading")).to_have_text("This range has not been tested")
    expect(record.locator(".tally")).to_have_count(0)
    # Nothing describes tests that were never made, and no room is kept for them.
    section = page.get_by_role("region", name="Every past test")
    expect(section).to_contain_text("There is too little price history to try this range")
    expect(section.get_by_text("The same range was drawn from every past day")).to_be_hidden()
    assert section.bounding_box()["height"] < 200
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


def _past_tests(page: Page) -> None:
    _open(page, "#/stock/XMPL")
    page.get_by_test_id("past-tests").scroll_into_view_if_needed()
    expect(page.locator(".past-tests-figure")).to_have_attribute("data-state", "ready")


def test_the_keyboard_reads_one_day_of_a_past_test(page, api) -> None:
    _past_tests(page)
    slider = page.get_by_role("slider", name="Forecast, by the day it was made")
    page.keyboard.press("Tab")
    slider.focus()
    day = page.locator(".past-tests-day")
    expect(day).to_have_text("Press up or down to read one day of this forecast.")
    place = slider.input_value()
    slider.press("ArrowDown")
    slider.press("ArrowDown")
    expect(day).to_have_text(re.compile(r"^Day 2: "))
    assert slider.get_attribute("aria-valuetext").startswith(day.inner_text())
    assert slider.input_value() == place
    slider.press("ArrowLeft")
    assert slider.input_value() == str(int(place) - 1)
    expect(day).to_have_text(re.compile(r"^Day 2: "))
    slider.press("ArrowUp")
    slider.press("ArrowUp")
    expect(day).to_have_text("Press up or down to read one day of this forecast.")
    assert slider.get_attribute("aria-valuetext").startswith("Forecast made on")


def test_the_relief_turns_with_buttons_and_can_be_asked_for_again(new_page) -> None:
    page = new_page(viewport=PHONE, reduced_motion="reduce")
    Api(page)
    _past_tests(page)
    show = page.get_by_role("button", name="Show as a relief")
    show.click()
    expect(page.locator(".past-tests-relief")).to_be_visible()
    before = page.locator(".past-tests-axes").evaluate("(canvas) => canvas.toDataURL()")
    for name in ("Turn left", "Turn right", "View lower", "View higher", "Reset view"):
        expect(page.get_by_role("button", name=name)).to_be_visible()
    page.get_by_role("button", name="View higher").click()
    page.wait_for_timeout(200)
    assert page.locator(".past-tests-axes").evaluate("(canvas) => canvas.toDataURL()") != before

    # A phone takes a context back when another app needs the memory. The next one works again.
    page.get_by_role("button", name="Turn left").focus()
    page.locator(".past-tests-relief").evaluate(
        "(c) => c.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()"
    )
    expect(show).to_be_visible()
    expect(page.locator(".past-tests-map")).to_be_visible()
    expect(page.locator(".past-tests-status")).to_have_text(
        "The browser stopped the relief. You can show it again."
    )
    expect(show).to_be_focused()
    show.click()
    expect(page.locator(".past-tests-relief")).to_be_visible()
    expect(page.locator(".past-tests-status")).to_be_empty()

    # Someone who is back at the map has no use for the news.
    page.get_by_role("button", name="Back to the flat map").click()
    page.locator(".past-tests-relief").evaluate(
        "(c) => c.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()"
    )
    page.wait_for_timeout(200)
    expect(page.locator(".past-tests-status")).to_be_empty()


@pytest.mark.parametrize(
    ("answer", "words"),
    [
        (lambda route: route.abort("internetdisconnected"), "The relief did not load. Reload"),
        (
            lambda route: route.fulfill(
                content_type="text/javascript", body="export const createRelief = () => null;"
            ),
            "This browser cannot draw the relief.",
        ),
    ],
    ids=["file does not come", "browser cannot draw"],
)
def test_without_a_relief_the_page_says_why_and_keeps_the_focus(new_page, answer, words) -> None:
    page = new_page(reduced_motion="reduce")
    Api(page)
    page.route("**/past-tests/relief.js", answer)
    _past_tests(page)
    show = page.get_by_role("button", name="Show as a relief")
    show.focus()
    show.press("Enter")
    expect(page.locator(".past-tests-status")).to_contain_text(words)
    expect(show).to_be_hidden()
    expect(page.locator(".past-tests").get_by_role("slider")).to_be_focused()


def test_the_link_can_be_copied(new_page) -> None:
    page = new_page(permissions=["clipboard-read", "clipboard-write"])
    Api(page)
    _open(page, "#/stock/XMPL?days=7")
    expect(_statement(page)).to_contain_text("$")
    page.get_by_role("button", name="Copy link").click()
    expect(page.get_by_role("button", name="Link copied")).to_be_visible()
    copied = page.evaluate("() => navigator.clipboard.readText()")
    assert copied.endswith("/#/stock/XMPL?days=7")


def _go_back_before_the_answer(page: Page, api: Api) -> Route:
    """30 days are shown, 14 were asked for, and the reader is back at 30 before the answer."""
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("on 4 February")
    waiting: list[Route] = []
    api.answers["predict"] = waiting.append
    page.get_by_role("radio", name="14").check(force=True)
    expect(page.get_by_test_id("statement-note")).to_contain_text("Working out 14 trading days")
    page.get_by_role("radio", name="30").check(force=True)
    expect(page.get_by_test_id("statement-note")).to_contain_text("the last close")
    return _arrived(page, waiting)


@pytest.mark.parametrize("outcome", ["answer", "failure"])
def test_a_late_answer_to_an_earlier_choice_changes_nothing(page, api, outcome) -> None:
    late = _go_back_before_the_answer(page, api)
    if outcome == "answer":
        _answer(late)
    else:
        status, body, _ = _error("provider_unavailable", 502, retryable=True)
        late.fulfill(status=status, content_type="application/json", body=json.dumps(body))
    page.wait_for_timeout(500)
    expect(page.get_by_role("radio", name="30")).to_be_checked()
    expect(_statement(page)).to_contain_text("on 4 February")
    expect(page.get_by_test_id("failure")).to_have_count(0)
    expect(page).to_have_url(re.compile(r"#/stock/XMPL$"))
    expect(page.locator("main")).not_to_have_attribute("aria-busy", "true")


def test_a_remembered_forecast_is_said_as_well(page, api) -> None:
    _open(page, "#/stock/XMPL")
    said = page.locator("#announcer")
    expect(said).to_contain_text("on 4 February")
    page.get_by_role("radio", name="14").check(force=True)
    expect(said).to_contain_text("on 12 January")
    page.get_by_role("radio", name="30").check(force=True)
    expect(said).to_contain_text("30 trading days ahead: Between $101 and $117 on 4 February")


def test_the_watch_button_keeps_focus_when_the_forecast_arrives(page, api) -> None:
    waiting: list[Route] = []
    api.answers["predict"] = waiting.append
    _store(page, recent=[{"symbol": "XMPL", "asset_type": "stock"}])
    _open(page, "#/stock/XMPL")
    watch = page.get_by_role("button", name="Add to watchlist")
    watch.focus()
    _answer(_arrived(page, waiting))
    expect(_statement(page)).to_contain_text("$117")
    expect(watch).to_be_focused()
    # The button knows the name that came with the forecast.
    watch.press("Enter")
    expect(page.locator("#announcer")).to_contain_text("Example Industries (XMPL) added")
    page.get_by_role("button", name="Refresh").click()
    page.get_by_role("button", name="Remove from watchlist").focus()
    _answer(_arrived(page, waiting, 2))
    expect(page.locator("main")).not_to_have_attribute("aria-busy", "true")
    expect(page.get_by_role("button", name="Remove from watchlist")).to_be_focused()


def test_a_phone_shows_the_main_range_of_every_day_without_scrolling(new_page) -> None:
    page = new_page(viewport=PHONE)
    Api(page)
    _open(page, "#/stock/XMPL")
    table = page.get_by_test_id("table")
    table.locator("summary").click()
    expect(table).to_contain_text("The middle is the last price, $108.54, on every day.")
    heads = table.locator("thead th")
    expect(heads).to_have_text(["Day", "80% range", "50% range", "95% range"])
    main = heads.nth(1).bounding_box()
    assert main["x"] + main["width"] <= PHONE["width"]
    page.set_viewport_size(DESKTOP)
    expect(heads).to_have_text(["Day", "50% range", "80% range", "95% range"])


def test_escape_closes_the_numbers_under_the_mouse(page, api) -> None:
    _open(page, "#/stock/XMPL")
    expect(page.locator(".figure.plate")).to_have_attribute("data-state", "ready")
    page.locator(".plate-stage").hover()
    readout = page.locator(".plate-readout")
    expect(readout).to_be_visible()
    page.keyboard.press("Escape")
    expect(readout).to_be_hidden()


def test_similar_periods_come_with_their_limit_and_their_keys(page, api) -> None:
    _open(page, "#/stock/XTRD?days=14&midpoint=similar")
    section = page.get_by_role("region", name="Similar periods", exact=True)
    expect(section).to_contain_text("the arrow keys move between them")
    toolbar = section.get_by_role("toolbar", name="Similar periods and what followed")
    expect(toolbar.get_by_role("list")).to_be_visible()
    text = section.inner_text()
    limit = text.index("no better than periods picked at random")
    assert limit < text.index("ended higher")


def test_the_name_and_the_symbol_are_two_words(page, api) -> None:
    _open(page, "#/stock/XMPL")
    name = page.get_by_role("heading", level=1)
    expect(name).to_have_accessible_name("Example Industries XMPL")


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


def test_an_unknown_symbol_is_explained_when_the_search_fails_too(page, api) -> None:
    api.answers |= {"predict": _error("not_found", 404), "tickers": _error("internal", 500)}
    _open(page, "#/stock/XMP")
    expect(page.get_by_test_id("failure")).to_contain_text("No prices found for XMP")
    expect(page.get_by_test_id("suggestions")).to_have_count(0)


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


def test_a_second_try_does_not_lose_the_keyboard(page, api) -> None:
    down = _error("provider_unavailable", 502, retryable=True)
    api.answers["predict"] = down
    _open(page, "#/stock/XMPL")
    again = page.get_by_test_id("failure").get_by_role("button", name="Try again")
    again.press("Enter")
    page.wait_for_function("() => document.querySelector('#main:not([aria-busy])')")
    expect(again).to_be_focused()
    assert len(api.requests("predict")) == 2
    del api.answers["predict"]
    again.press("Enter")
    expect(_statement(page)).to_contain_text("$117")
    expect(page.get_by_role("heading", level=1)).to_be_focused()


def test_past_tests_that_fail_are_said_and_keep_the_keyboard(page, api) -> None:
    api.answers["range-history"] = _error("provider_unavailable", 502, retryable=True)
    _open(page, "#/stock/XWLD")
    expect(_statement(page)).to_contain_text("$141")
    place = page.get_by_test_id("past-tests")
    place.scroll_into_view_if_needed()
    again = place.get_by_role("button", name="Try again")
    expect(page.locator("#announcer")).to_contain_text("Yahoo Finance did not answer")
    again.press("Enter")
    page.wait_for_function("() => !document.querySelector('[data-testid=past-tests][aria-busy]')")
    expect(again).to_be_focused()
    assert len(api.requests("range-history")) == 2
    del api.answers["range-history"]
    again.press("Enter")
    expect(page.locator(".past-tests-figure")).to_have_attribute("data-state", "ready")
    expect(page.get_by_role("heading", name="Every past test")).to_be_focused()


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


def test_a_link_in_the_currency_of_the_asset_can_be_read_offline(page, api) -> None:
    _open(page, "#/stock/XMPL?currency=USD")
    expect(_statement(page)).to_contain_text("$117")
    expect(page).to_have_url(re.compile(r"#/stock/XMPL$"))
    api.answers["predict"] = lambda route: route.abort("internetdisconnected")
    page.reload()
    expect(page.get_by_test_id("failure")).to_contain_text("Below is the forecast that was made on")
    expect(_statement(page)).to_contain_text("$117")


def test_the_same_link_opens_its_saved_forecast_offline(page, api) -> None:
    # Regression: the copy is kept as "as traded", and the link asks for dollars.
    _open(page, "#/stock/XMPL?currency=USD")
    expect(_statement(page)).to_contain_text("$117")
    api.answers["predict"] = lambda route: route.abort("internetdisconnected")
    _open(page, "")
    page.reload()
    _open(page, "#/stock/XMPL?currency=USD")
    expect(page.get_by_test_id("failure")).to_contain_text("Below is the forecast that was made on")
    expect(_statement(page)).to_contain_text("$117")
    _open(page, "#/stock/XMPL?currency=EUR")
    expect(page.get_by_test_id("failure")).not_to_contain_text("Below is the forecast")


@pytest.mark.parametrize("figure", ["plate", "tally", "mini", "table"])
def test_a_figure_that_fails_never_takes_the_numbers_down(page, api, figure) -> None:
    page.route(f"**/js/figures/{figure}.js", lambda route: route.abort())
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    expect(page.get_by_test_id("record")).to_contain_text("ended inside 92 times in 100")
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
    expect(_rows(page, "suggested")).to_have_count(6)
    # An empty watchlist takes no room from the assets.
    expect(page.get_by_test_id("watchlist")).to_be_hidden()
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
    expect(page.get_by_role("heading", name="Suggested")).to_be_focused()


def test_rows_that_are_still_coming_survive_the_failure_of_others(page, api) -> None:
    # Regression: the first request that failed cancelled the slower ones, and their rows with them.
    known = _fixture("quotes")["quotes"][0]
    saved = [f"W{index}" for index in range(24)]
    waiting: list[Route] = []

    def quotes(route: Route) -> None:
        if "stock:W0," in unquote(route.request.url):
            route.fulfill(status=503, json=_error("provider_unavailable", 503, retryable=True)[1])
        else:
            waiting.append(route)

    api.answers["quotes"] = quotes
    _store(page, watchlist=[{"symbol": s, "asset_type": "stock"} for s in saved])
    _open(page, "#/stock/XMPL")
    expect(_statement(page)).to_contain_text("$117")
    page.evaluate("() => { location.hash = '#/'; }")
    page.wait_for_function("() => document.querySelectorAll('.row').length >= 24")
    _arrived(page, waiting)
    page.wait_for_timeout(300)
    for route in waiting:
        rows = [{**known, "requested_symbol": s, "symbol": s} for s in saved[12:]]
        route.fulfill(json={**_fixture("quotes"), "quotes": rows, "failures": []})
    list_ = page.get_by_test_id("watchlist")
    expect(list_.get_by_test_id("failure")).to_be_visible()
    expect(_rows(page, "watchlist")).to_have_count(12)

    asked = len(api.requests("quotes"))
    list_.get_by_role("button", name="Try again").click()
    expect(list_.get_by_test_id("failure")).to_be_visible()
    again = [one["symbols"] for one in api.requests("quotes")[asked:]]
    assert again == [",".join(f"stock:{s}" for s in saved[:12])]


def test_a_long_watchlist_is_asked_for_only_once(page, api) -> None:
    """Quotes are charged per asset, 240 a minute. 100 saved ones and 12 suggestions fit in once."""
    known = _fixture("quotes")["quotes"][0]

    def quotes(route: Route) -> None:
        asked = parse_qs(urlparse(route.request.url).query)["symbols"][0].split(",")
        answers = [
            {**known, "requested_symbol": s, "symbol": s, "asset_type": kind}
            for kind, _, s in (item.partition(":") for item in asked)
        ]
        body = {**_fixture("quotes"), "quotes": answers, "failures": []}
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    def suggestions(route: Route) -> None:
        kind = parse_qs(urlparse(route.request.url).query)["asset_type"][0]
        ending = "-USD" if kind == "crypto" else ""
        symbols = [f"N{index}{ending}" for index in range(12)]
        items = [{"symbol": s, "name": s, "asset_type": kind} for s in symbols]
        route.fulfill(json={"items": items})

    api.answers = {"quotes": quotes, "top-assets": suggestions}
    saved = [f"W{index}" for index in range(100)]
    _store(page, watchlist=[{"symbol": s, "asset_type": "stock"} for s in saved])
    _open(page, "")
    expect(_rows(page, "watchlist")).to_have_count(100)
    expect(_rows(page, "suggested")).to_have_count(12)

    page.get_by_role("radio", name="Stocks").check(force=True)
    expect(_announced(page)).to_contain_text("100 on your watchlist")
    page.get_by_role("radio", name="All").check(force=True)
    _rows(page, "watchlist").first.get_by_role("button").click()
    expect(_rows(page, "watchlist")).to_have_count(99)
    asked = [symbol for one in api.requests("quotes") for symbol in one["symbols"].split(",")]
    assert len(asked) == len(set(asked))
    assert len(asked) <= 118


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


# A laptop of 1280 by 1024 at 400% zoom.
ZOOMED_IN = {"width": 320, "height": 256}


@pytest.mark.parametrize(
    ("address", "options"),
    [
        ("#/stock/XMPL", {}),
        ("", {"reduced_motion": "reduce"}),
        ("", {"viewport": ZOOMED_IN}),
    ],
    ids=["deep-link", "reduced-motion", "zoomed-in"],
)
def test_the_opening_stays_away(new_page, address, options) -> None:
    page = new_page(first_visit=True, **options)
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


def test_the_opening_is_only_words_where_the_figure_has_no_room(new_page) -> None:
    page = new_page(viewport=ZOOMED_IN)
    Api(page)
    _open(page, "#/how")
    page.get_by_role("button", name="Play the opening").click()
    dialog = page.get_by_role("dialog")
    expect(dialog.get_by_role("button", name="See today's ranges")).to_be_focused()
    expect(dialog.get_by_text("Until 19 February 2020 this range had held")).to_be_visible()
    expect(dialog.locator("canvas")).to_be_hidden()
    expect(dialog.get_by_role("button", name="Play again")).to_be_hidden()
    # Turned, or zoomed out: then there is room, and the film starts.
    page.set_viewport_size(DESKTOP)
    expect(dialog.get_by_role("button", name="Skip")).to_be_focused()


INKS_ON_CANVAS = """(canvas) => {
  const { width, height } = canvas;
  const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
  const pixels = new Uint32Array(data.buffer);
  return new Set(pixels.filter((_, index) => index % 7 === 0)).size;
}"""


def test_the_opening_and_the_past_tests_keep_their_inks_in_forced_colors(new_page) -> None:
    page = new_page(forced_colors="active")
    Api(page)
    _open(page, "#/stock/XMPL")
    page.get_by_test_id("past-tests").scroll_into_view_if_needed()
    expect(page.locator(".past-tests-figure")).to_have_attribute("data-state", "ready")
    assert page.locator(".past-tests-map").evaluate(INKS_ON_CANVAS) > 5
    _open(page, "#/how")
    page.get_by_role("button", name="Play the opening").click()
    dialog = page.get_by_role("dialog")
    expect(dialog.locator("canvas")).to_be_visible()
    page.wait_for_timeout(1500)
    assert dialog.locator("canvas").evaluate(INKS_ON_CANVAS) > 5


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
    # And how many tests a rate rests on, in a column or in the heading of the row.
    assert all(re.search(r"\d+ tests?|\t\d+\t", row) for row in table.inner_text().split("\n\n"))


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


LABELS_IN_THE_WAY = """() => {
  const plate = document.querySelector(".plate-svg").getBoundingClientRect();
  const labels = [...document.querySelectorAll(".plate-labels text")].filter((text) => text.textContent);
  const boxes = labels.map((text) => ({ text: text.textContent, box: text.getBoundingClientRect() }));
  const cut = boxes.filter(({ box }) => box.left < plate.left - 1 || box.right > plate.right + 1);
  // Lines of text may share the empty edges of their boxes.
  const meet = (a, b) => a.left < b.right && b.left < a.right
    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.3 * Math.min(a.height, b.height);
  const pairs = boxes.flatMap((one, index) => boxes.slice(index + 1)
    .filter((other) => meet(one.box, other.box)).map((other) => `${one.text} on ${other.text}`));
  return [...cut.map(({ text }) => `cut: ${text}`), ...pairs];
}"""


@pytest.mark.parametrize("size", [16, 24, 32])
@pytest.mark.parametrize("width", [390, 1280])
def test_labels_on_the_chart_stay_apart_in_large_text(new_page, width, size) -> None:
    page = new_page(viewport={"width": width, "height": 900})
    Api(page)
    _open(page, "#/stock/XMPL")
    page.evaluate(f"() => {{ document.documentElement.style.fontSize = '{size}px'; }}")
    expect(page.locator(".figure.plate")).to_have_attribute("data-state", "ready")
    page.wait_for_timeout(400)
    assert page.evaluate(LABELS_IN_THE_WAY) == []
    assert page.evaluate("() => document.documentElement.scrollWidth - innerWidth") <= 0
    label = page.locator(".plate-labels text").first
    drawn = label.evaluate("e => e.getScreenCTM().a * parseFloat(getComputedStyle(e).fontSize)")
    room = page.locator(".plate-stage").evaluate("e => e.clientWidth") / 280
    assert drawn == pytest.approx(14 * min(size / 16, room), rel=0.01)


AUDIT = (ROOT / "tests" / "web" / "helpers" / "audit.js").read_text(encoding="utf-8")


@pytest.mark.parametrize("theme", ["light", "dark"])
@pytest.mark.parametrize("view", VIEWS)
def test_names_landmarks_contrast_and_targets(new_page, view, theme) -> None:
    page = new_page(viewport=PHONE, color_scheme=theme)
    Api(page)
    _visit(page, view)
    assert page.evaluate(AUDIT) == []


@pytest.mark.parametrize(
    "viewport", [SMALL_PHONE, PHONE, DESKTOP], ids=["small-phone", "phone", "desktop"]
)
@pytest.mark.parametrize("view", ["market", "asset", "#/crypto/XCN-USD", "#/stock/XTRD"])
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
    _open(page, VIEWS.get(view, view))
    page.evaluate("() => document.fonts.ready.then(() => true)")
    page.wait_for_timeout(600)
    _arrived(page, waiting)
    asked = api.requests(held_back)[-1]
    answer = api._quotes(asked) if view == "market" else _forecast_for(asked)
    at_start = page.evaluate("() => window.shift")
    waiting[-1].fulfill(status=200, content_type="application/json", body=json.dumps(answer))
    expect(page.locator(".figure[data-state='ready']").first).to_be_visible()
    page.wait_for_timeout(600)
    in_all = page.evaluate("() => window.shift")
    assert in_all < 0.05
    # On a phone, one line of text too many already moves the page by more than this.
    assert in_all - at_start < 0.02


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
    expect(_announced(page)).to_contain_text("A new version of Aurion is ready")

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
    expect(page.get_by_test_id("record")).to_contain_text("In tests, the price ended inside")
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
