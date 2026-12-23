import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { ApiError, findMatches } from "../../frontend/js/api.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const COIN = { symbol: "XCN-USD", name: "Example Coin", asset_type: "crypto", exchange: "Crypto", score: 5 };
const limited = () => new Response("{}", { status: 429, headers: { "Retry-After": "20" } });

/** `answers` holds a function per asset type that gives the response. */
function answerWith(answers) {
  globalThis.fetch = async (path) => answers[new URL(path, "http://aurion.test").searchParams.get("asset_type")]();
}

test("a search that failed for stocks and for coins is a failure, not an empty answer", async () => {
  answerWith({ stock: limited, crypto: limited });
  await assert.rejects(findMatches("apple", new AbortController().signal), (error) => error instanceof ApiError && error.code === "rate_limited");
});

test("when one of the two searches fails, the matches of the other remain", async () => {
  answerWith({ stock: limited, crypto: () => Response.json({ tickers: [COIN] }) });
  const matches = await findMatches("example", new AbortController().signal);
  assert.deepEqual(matches.map(({ symbol }) => symbol), ["XCN-USD"]);
});
