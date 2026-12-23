import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { fixture } from "./helpers/fixtures.mjs";

/** Storage that refuses writes above `room` characters in total. */
class FakeStorage {
  values = new Map();
  room = Infinity;
  blocked = false;

  getItem(key) {
    if (this.blocked) throw new DOMException("", "SecurityError");
    return this.values.get(key) ?? null;
  }

  setItem(key, value) {
    const used = [...this.values].reduce((sum, [other, text]) => sum + (other === key ? 0 : text.length), 0);
    if (this.blocked || used + value.length > this.room) throw new DOMException("", "QuotaExceededError");
    this.values.set(key, value);
  }
}

const APPLE = { assetType: "stock", symbol: "AAPL", name: "Apple" };
const ROUTE = { view: "asset", assetType: "stock", symbol: "XMPL", days: 30, midpoint: "last", currency: "NATIVE" };

let library;
let visits = 0;

beforeEach(async () => {
  globalThis.localStorage = new FakeStorage();
  // A new address loads the module again, as a new visit does.
  library = await import(`../../frontend/js/library.js?visit=${++visits}`);
});

test("an asset can be added and removed again", () => {
  assert.deepEqual(library.toggleWatched(APPLE), { watched: true, full: false, stored: true });
  assert.deepEqual(library.watchlist(), [APPLE]);
  assert.deepEqual(library.toggleWatched(APPLE), { watched: false, full: false, stored: true });
  assert.deepEqual(library.watchlist(), []);
});

test("a watchlist from an earlier version is still read", () => {
  localStorage.setItem("aurion-watchlist", JSON.stringify([{ symbol: "aapl", asset_type: "stock" }, { symbol: "BTC", asset_type: "crypto" }]));
  assert.deepEqual(library.watchlist().map(({ symbol }) => symbol), ["AAPL", "BTC-USD"]);
});

test("damaged entries are skipped and doubles counted once", () => {
  const entries = [null, 5, { symbol: "<img>", asset_type: "stock" }, { symbol: "AAPL", asset_type: "bond" },
    { symbol: "AAPL", asset_type: "stock" }, { symbol: "aapl", asset_type: "stock" }];
  localStorage.setItem("aurion-watchlist", JSON.stringify(entries));
  assert.deepEqual(library.watchlist().map(({ symbol }) => symbol), ["AAPL"]);
  localStorage.setItem("aurion-watchlist", "{not json");
  assert.deepEqual(library.watchlist(), []);
  localStorage.setItem("aurion-watchlist", JSON.stringify({ an: "object" }));
  assert.deepEqual(library.watchlist(), []);
});

const manyStocks = (number) => Array.from({ length: number }, (_, index) => ({ symbol: `S${index}`, asset_type: "stock" }));

test("a full watchlist refuses one more", () => {
  localStorage.setItem("aurion-watchlist", JSON.stringify(manyStocks(100)));
  assert.equal(library.toggleWatched(APPLE).full, true);
  assert.equal(library.watchlist().length, 100);
});

test("a long watchlist from an earlier version loses only what the reader removes", () => {
  localStorage.setItem("aurion-watchlist", JSON.stringify(manyStocks(60)));
  assert.equal(library.watchlist().length, 60);
  library.toggleWatched({ assetType: "stock", symbol: "S0", name: null });
  assert.equal(JSON.parse(localStorage.getItem("aurion-watchlist")).length, 59);
});

test("the most recent assets come first, each once", () => {
  library.rememberAsset(APPLE);
  library.rememberAsset({ assetType: "crypto", symbol: "BTC-USD", name: "Bitcoin" });
  library.rememberAsset(APPLE);
  assert.deepEqual(library.recentAssets().map(({ symbol }) => symbol), ["AAPL", "BTC-USD"]);
});

test("a saved forecast answers exactly the question it was made for", () => {
  library.saveForecast(ROUTE, fixture("predict-stock"));
  assert.equal(library.savedForecast(ROUTE).symbol, "XMPL");
  assert.equal(library.savedForecast({ ...ROUTE, days: 7 }), null);
  assert.deepEqual(library.savedForecastRoutes().map(({ name }) => name), ["Example Industries"]);
});

test("a damaged saved forecast is not shown", () => {
  library.saveForecast(ROUTE, { ...fixture("predict-stock"), forecast: [] });
  assert.equal(library.savedForecast(ROUTE), null);
});

test("old copies make room when storage is full", () => {
  const forecast = fixture("predict-stock");
  localStorage.room = JSON.stringify(forecast).length * 3;
  for (const days of [7, 14, 30, 45]) library.saveForecast({ ...ROUTE, days }, forecast);
  assert.ok(library.savedForecast({ ...ROUTE, days: 45 }));
  assert.equal(library.savedForecast({ ...ROUTE, days: 7 }), null);
});

test("market rows are kept per asset", () => {
  const { quotes } = fixture("quotes");
  library.saveRows(quotes, "2026-12-21T10:00:00Z");
  library.saveRows(quotes.slice(0, 1), "2026-12-22T10:00:00Z");
  const rows = library.savedRows();
  assert.equal(rows.length, quotes.length);
  assert.equal(rows[0].madeAt, "2026-12-22T10:00:00Z");
});

test("a full watchlist and its suggestions all keep a copy of their row", () => {
  const [quote] = fixture("quotes").quotes;
  library.saveRows(manyStocks(112).map(({ symbol }) => ({ ...quote, symbol, requested_symbol: symbol })), "2026-12-22T10:00:00Z");
  assert.equal(library.savedRows().length, 112);
});

test("without storage everything still works for this visit", async () => {
  localStorage.blocked = true;
  assert.deepEqual(library.toggleWatched(APPLE), { watched: true, full: false, stored: false });
  assert.deepEqual(library.watchlist(), [APPLE]);
});
