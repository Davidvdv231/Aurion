import assert from "node:assert/strict";
import { test } from "node:test";

import { ApiError, isCancelled, secondsToWait } from "../../frontend/js/api.js";
import { describeFailure, mayUseSavedCopy } from "../../frontend/js/failures.js";

const STOCK = { assetType: "stock", symbol: "ZZZZ" };
const CODES = [
  "offline", "timeout", "unreadable", "rate_limited", "provider_unavailable", "quote_unavailable", "market_data_timeout",
  "forecast_timeout", "top_assets_timeout", "invalid_market_data", "not_found", "insufficient_history", "no_recent_prices",
  "wrong_asset_type", "invalid_request", "internal_error", "rate_limit_backend_unavailable",
];

for (const code of CODES) {
  test(`${code} says what happened and what to do`, () => {
    const { title, text } = describeFailure(new ApiError(code, { message: "The last price is from 3 March 2021." }), STOCK);
    assert.ok(title.length > 10 && text.length > 10);
    assert.doesNotMatch(`${title} ${text}`, /sorry|oops|error|—|undefined|null/i);
  });
}

test("an asset that is not found gets examples of its own kind", () => {
  const error = new ApiError("not_found");
  assert.match(describeFailure(error, STOCK).text, /INGA\.AS/);
  assert.match(describeFailure(error, { assetType: "crypto", symbol: "ZZZ-USD" }).text, /BTC/);
});

test("a coin asked for as a stock is called a coin, and the other way round", () => {
  const error = new ApiError("wrong_asset_type");
  assert.equal(describeFailure(error, { assetType: "stock", symbol: "BTC-USD" }).title, "BTC-USD is a coin, not a stock");
  assert.equal(describeFailure(error, { assetType: "crypto", symbol: "MSFT" }).title, "MSFT is a stock or fund, not a coin");
});

test("an unexpected failure can be reported", () => {
  assert.match(describeFailure(new ApiError("internal_error", { reference: "ab12" })).text, /mention ab12/);
});

test("a saved copy stands in only when the question was fine", () => {
  const may = (code, retryable) => mayUseSavedCopy(new ApiError(code, { retryable }));
  assert.ok(may("offline", true));
  assert.ok(may("rate_limited", true));
  assert.ok(!may("not_found", false));
  assert.ok(!may("unreadable", true));
});

test("the wait after too many requests is read from the header", () => {
  const now = Date.parse("2026-12-22T10:00:00Z");
  assert.equal(secondsToWait("42", now), 42);
  assert.equal(secondsToWait("Tue, 22 Dec 2026 10:00:30 GMT", now), 30);
  assert.equal(secondsToWait("Tue, 22 Dec 2026 09:00:00 GMT", now), 1);
  assert.equal(secondsToWait(null, now), 60);
  assert.equal(secondsToWait("soon", now), 60);
  assert.equal(secondsToWait("999999", now), 600);
});

test("a cancelled request is not a failure", () => {
  assert.ok(isCancelled(new DOMException("", "AbortError")));
  assert.ok(!isCancelled(new ApiError("offline")));
});
