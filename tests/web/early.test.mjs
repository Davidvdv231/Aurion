import assert from "node:assert/strict";
import { test } from "node:test";

import { askEarly, askOnce, dropEarly } from "../../frontend/js/early.js";

/** A request that can be answered later, and that knows when it was cancelled. */
function request() {
  const sent = [];
  const ask = (signal) => new Promise((resolve, reject) => {
    sent.push({ resolve, reject, signal });
    signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
  });
  return { ask, sent };
}

test("a view gets the answer that was asked for early, once", async () => {
  const { ask, sent } = request();
  askEarly("AAPL", ask);
  const answer = askOnce("AAPL", ask);
  sent[0].resolve("a forecast");
  assert.equal(await answer, "a forecast");
  askOnce("AAPL", ask);
  assert.equal(sent.length, 2);
});

test("another question is a new request", () => {
  const { ask, sent } = request();
  askEarly("AAPL", ask);
  askOnce("MSFT", ask);
  assert.equal(sent.length, 2);
  dropEarly();
});

test("a view that leaves cancels the early request", async () => {
  const { ask, sent } = request();
  const view = new AbortController();
  askEarly("AAPL", ask);
  const answer = askOnce("AAPL", ask, view.signal);
  view.abort();
  await assert.rejects(answer, { name: "AbortError" });
  assert.equal(sent[0].signal.aborted, true);
});

test("a failure reaches the view, and a question nobody needs is cancelled quietly", async () => {
  const { ask, sent } = request();
  askEarly("AAPL", ask);
  sent[0].reject(new Error("no answer"));
  await assert.rejects(askOnce("AAPL", ask), /no answer/);
  askEarly("MSFT", ask);
  dropEarly();
  assert.equal(sent[1].signal.aborted, true);
});
