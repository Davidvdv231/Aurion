import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { fixture } from "./helpers/fixtures.mjs";

const realFetch = globalThis.fetch;
const assets = Array.from({ length: 24 }, (_, index) => ({ assetType: "stock", symbol: `X${index}`, name: null }));
const noStorage = { getItem: () => null, setItem() {} };

let market;
let visits = 0;

beforeEach(async () => {
  globalThis.localStorage = noStorage;
  market = await import(`../../frontend/js/market-data.js?visit=${++visits}`);
});
afterEach(() => { globalThis.fetch = realFetch; });

const askedIn = (path) => new URL(path, "http://aurion.test").searchParams.get("symbols").split(",").map((pair) => pair.split(":")[1]);

/** Answers with one row per asset after `wait`, but requests that hold a symbol in `broken` fail at once. */
function answerQuotes(broken, wait = Promise.resolve()) {
  const requests = [];
  const example = fixture("quotes");
  globalThis.fetch = async (path, { signal }) => {
    const symbols = askedIn(path);
    requests.push(symbols);
    if (symbols.some((symbol) => broken.has(symbol))) return new Response("{}", { status: 503 });
    await wait;
    signal.throwIfAborted();
    const quotes = symbols.map((symbol) => ({ ...example.quotes[0], asset_type: "stock", symbol, requested_symbol: symbol }));
    return Response.json({ ...example, quotes, failures: [] });
  };
  return requests;
}

test("after one failed request only its assets are asked for again", async () => {
  const broken = new Set(["X0"]);
  const requests = answerQuotes(broken);
  await assert.rejects(market.loadResults(assets, new AbortController().signal));
  assert.equal(requests.length, 2);

  broken.clear();
  const results = await market.loadResults(assets, new AbortController().signal);
  assert.deepEqual(requests.slice(2), [assets.slice(0, 12).map(({ symbol }) => symbol)]);
  assert.ok(results.every(({ quote }) => quote));
});

test("a request that fails at once waits for what the others bring", async () => {
  // Regression: the list stops its requests on a failure, so the slower rows were lost.
  let release;
  answerQuotes(new Set(["X0"]), new Promise((resolve) => { release = resolve; }));
  const stop = new AbortController();
  const loading = market.loadResults(assets, stop.signal);
  setTimeout(release, 20);
  await assert.rejects(loading);
  stop.abort();
  assert.ok(market.resultsInMemory(assets.slice(12)));
});

test("leaving the page counts as leaving, also when a request had failed before", async () => {
  let release;
  answerQuotes(new Set(["X0"]), new Promise((resolve) => { release = resolve; }));
  const stop = new AbortController();
  const loading = market.loadResults(assets, stop.signal);
  await new Promise((resolve) => { setImmediate(resolve); });
  stop.abort();
  release();
  await assert.rejects(loading, { name: "AbortError" });
});
