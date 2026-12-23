import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ContractError, normalizePredictResponse, normalizeQuotesResponse, normalizeRangeHistory, normalizeTickers,
} from "../../frontend/js/contract.js";
import { fixture } from "./helpers/fixtures.mjs";

const FORECASTS = ["predict-stock", "predict-crypto", "predict-ml", "predict-fallback", "predict-converted", "predict-untested"];

for (const name of FORECASTS) {
  test(`${name} passes unchanged`, () => {
    assert.deepEqual(normalizePredictResponse(fixture(name)), fixture(name));
  });
}

const DAMAGE = {
  "a missing price": (answer) => { answer.forecast[3].upper = null; },
  "a price that is text": (answer) => { answer.forecast[0].predicted = "108"; },
  "a price of zero": (answer) => { answer.stats.last_close = 0; },
  "fewer days than asked for": (answer) => { answer.forecast.pop(); },
  "days out of order": (answer) => { answer.forecast.reverse(); },
  "a lower edge above the upper one": (answer) => { answer.forecast[2].lower = answer.forecast[2].upper + 1; },
  "a 95% range inside the 80% range": (answer) => { answer.forecast[2].upper_95 = answer.forecast[2].predicted; },
  "history out of order": (answer) => { answer.history.reverse(); },
  "an unknown engine": (answer) => { answer.engine_used = "magic"; },
  "a fallback without its reason": (answer) => { answer.engine_used = "stat_fallback"; },
  "a tested range without its hold rate": (answer) => { answer.evaluation.range_held = null; },
  "a tested range without its hold rate on the last day": (answer) => { answer.evaluation.range_held_last_day = null; },
  "a headline that is not the last day of the forecast": (answer) => { answer.summary.range_low = answer.forecast[0].lower; },
  "a day that does not exist": (answer) => { answer.source.as_of = "2026-13-45"; },
  "the 30th of February": (answer) => { answer.source.as_of = "2026-02-30"; },
  "no days ahead": (answer) => { Object.assign(answer, { horizon_days: 0, forecast: [] }); },
  "a hold rate above 100%": (answer) => { answer.evaluation.range_held = 87.5; },
  "no source": (answer) => { delete answer.source; },
  "a damaged similar period": (answer) => { answer.explanation.similar.periods[0].path = [1, null]; },
};

for (const [what, damage] of Object.entries(DAMAGE)) {
  test(`${what} is refused`, () => {
    const answer = fixture("predict-stock");
    damage(answer);
    assert.throws(() => normalizePredictResponse(answer), ContractError);
  });
}

test("answers that are not a forecast at all are refused", () => {
  for (const answer of [null, undefined, [], "text", 5, {}]) {
    assert.throws(() => normalizePredictResponse(answer), ContractError);
  }
});

test("one unreadable quote costs one row", () => {
  const answer = fixture("quotes");
  answer.quotes[1].range.lower = null;
  const { quotes, failures } = normalizeQuotesResponse(answer);
  assert.equal(quotes.length, fixture("quotes").quotes.length - 1);
  assert.deepEqual(failures.map(({ code }) => code), ["not_found", "unreadable"]);
  assert.equal(failures[1].requested_symbol, fixture("quotes").quotes[1].requested_symbol);
});

test("a market row that was tested needs the share of the day it names", () => {
  const answer = fixture("quotes");
  delete answer.quotes[0].range.held_last_day;
  const { quotes, failures } = normalizeQuotesResponse(answer);
  assert.ok(quotes.every(({ symbol }) => symbol !== answer.quotes[0].symbol));
  assert.equal(failures.at(-1).requested_symbol, answer.quotes[0].requested_symbol);
  assert.equal(quotes.filter(({ range }) => range.verdict === "untested").length, 1);
});

test("past tests must be complete", () => {
  assert.deepEqual(normalizeRangeHistory(fixture("range-history")), fixture("range-history"));
  const short = fixture("range-history");
  short.moves[5].pop();
  assert.throws(() => normalizeRangeHistory(short), ContractError);
  const empty = { ...fixture("range-history"), origins: [], moves: [] };
  assert.throws(() => normalizeRangeHistory(empty), ContractError);
});

test("a broken search match is left out", () => {
  const good = { symbol: "AAPL", name: "Apple", asset_type: "stock" };
  assert.deepEqual(normalizeTickers([good, { symbol: "X" }, null]), [good]);
  assert.throws(() => normalizeTickers({ items: [] }), ContractError);
});
