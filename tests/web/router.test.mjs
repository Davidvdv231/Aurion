import assert from "node:assert/strict";
import { test } from "node:test";

import { assetLink, canonicalSymbol, formatRoute, isSameAsset, isSymbol, parseRoute, shownSymbol } from "../../frontend/js/router.js";

const DEFAULTS = { days: 30, midpoint: "last", currency: "NATIVE" };

test("an empty address is the market", () => {
  for (const hash of ["", "#", "#/", "#//"]) assert.deepEqual(parseRoute(hash), { view: "market" });
});

test("an address holds everything a shared link needs", () => {
  const route = { view: "asset", assetType: "stock", symbol: "AAPL", days: 14, midpoint: "similar", currency: "EUR" };
  const hash = "#/stock/AAPL?days=14&midpoint=similar&currency=EUR";
  assert.deepEqual(parseRoute(hash), route);
  assert.equal(formatRoute(route), hash);
});

test("settings at their default stay out of the address", () => {
  assert.equal(formatRoute({ view: "asset", assetType: "stock", symbol: "AAPL", ...DEFAULTS }), "#/stock/AAPL");
  assert.equal(assetLink("crypto", "BTC-USD"), "#/crypto/BTC-USD");
});

test("unknown settings fall back to the defaults", () => {
  const route = parseRoute("#/stock/AAPL?days=31&midpoint=guess&currency=XXX");
  assert.deepEqual(route, { view: "asset", assetType: "stock", symbol: "AAPL", ...DEFAULTS });
});

test("symbols with special characters survive the round trip", () => {
  for (const symbol of ["^GSPC", "BRK-B", "EURUSD=X", "INGA.AS"]) {
    assert.equal(parseRoute(assetLink("stock", symbol)).symbol, symbol);
  }
});

test("a coin goes by its dollar pair, however it was typed", () => {
  assert.equal(parseRoute("#/crypto/btc").symbol, "BTC-USD");
  assert.equal(canonicalSymbol("crypto", " eth "), "ETH-USD");
  assert.equal(canonicalSymbol("stock", "aapl"), "AAPL");
});

test("addresses that lead nowhere are recognised", () => {
  for (const hash of ["#/bond/X", "#/stock", "#/stock/%E0%A4%A", "#/stock/<script>", "#/stock/AAPL/more", "#/nope"]) {
    assert.deepEqual(parseRoute(hash), { view: "missing" });
  }
});

test("a symbol has a limited length and character set", () => {
  assert.ok(isSymbol("AAPL"));
  assert.ok(!isSymbol("A".repeat(21)));
  assert.ok(!isSymbol("A B"));
  assert.ok(!isSymbol(""));
});

test("other settings do not make it another asset", () => {
  assert.ok(isSameAsset(parseRoute("#/stock/AAPL"), parseRoute("#/stock/AAPL?days=7")));
  assert.ok(!isSameAsset(parseRoute("#/stock/AAPL"), parseRoute("#/crypto/AAPL")));
  assert.ok(!isSameAsset(null, parseRoute("#/stock/AAPL")));
});

test("the number that Yahoo adds to some coins is not shown, and nothing else is left out", () => {
  assert.equal(shownSymbol("HYPE32196-USD"), "HYPE-USD");
  for (const symbol of ["BTC-USD", "C98-USD", "1INCH-USD", "0700.HK", "^GSPC", "AAPL"]) assert.equal(shownSymbol(symbol), symbol);
});
