import assert from "node:assert/strict";
import { test } from "node:test";

import {
  adjustmentWords, assetName, checkList, conditionWords, dataNotes, directionWords, distance, fallback, midpointWords, missingClose, odds,
  rangeEnds, record, shortRecord, similarWords, spoken, statement,
} from "../../frontend/js/words.js";
import { fixture } from "./helpers/fixtures.mjs";

test("the headline names both ends and the day it is about", () => {
  assert.equal(statement(fixture("predict-stock")).text, "Between $101 and $117 on 4 February");
  assert.equal(statement(fixture("predict-converted")).text, "Between €26.20 and €30.30 on 4 February");
});

test("a range too narrow for three digits is written in full", () => {
  assert.deepEqual(rangeEnds(342.1, 342.4, "EUR"), ["€342.10", "€342.40"]);
});

test("a range on one side of the last price says so once", () => {
  assert.equal(distance(-7.18, 7.73), "7.2% below to 7.7% above");
  assert.equal(distance(0.25, 5.41), "0.3% to 5.4% above");
});

test("the line under the headline gives the odds before the distance", () => {
  assert.equal(odds(fixture("predict-stock")), "Built to hold 8 times in 10. It runs from 7.2% below to 7.7% above the last close.");
});

const BITCOIN = {
  range_level: 0.8, range_held: 0.7529, range_held_last_day: 0.6351, range_verdict: "as_intended",
  validation_windows: 370, independent_windows: 13,
};

test("the record is about the day in the headline and names the share of all days as such", () => {
  assert.deepEqual(record(BITCOIN), {
    title: "In tests, the price ended inside 64 times in 100",
    held: 64,
    target: 80,
    detail: "The range is built for 80. Counting every day on the way there, the price was inside on 75 of 100. The difference from 80 can be luck.",
    basis: "370 past forecasts, but they overlap: only 13 fit side by side.",
  });
});

const lastSentence = (more) => record({ ...BITCOIN, ...more }).detail.split(/(?<=\.) /).slice(2).join(" ");

test("the record ends with what the tests can tell", () => {
  assert.equal(lastSentence({}), "The difference from 80 can be luck.");
  // The sentence follows on the share of all days, so that has to be close too.
  assert.equal(lastSentence({ range_held_last_day: 0.8, range_held: 0.69 }), "The difference from 80 can be luck.");
  assert.equal(lastSentence({ range_held_last_day: 0.8, range_held: 0.8 }), "That is as good as 80.");
  assert.equal(lastSentence({ range_held_last_day: 0.78, range_held: 0.82 }), "That is as good as 80.");
  assert.equal(lastSentence({ range_held_last_day: 0.78, range_held: 0.83 }), "The difference from 80 can be luck.");
  assert.equal(lastSentence({ range_verdict: "too_narrow" }), "Across all days it was too narrow. Expect larger moves than it shows.");
  assert.equal(lastSentence({ range_verdict: "too_wide" }), "Across all days it was wider than it had to be. Real moves were often smaller.");
});

test("fewer than five separate tests judge nothing, whatever they counted", () => {
  const few = "Too few separate tests to judge this range.";
  for (const range_verdict of ["as_intended", "too_narrow", "too_wide"]) {
    assert.equal(lastSentence({ range_verdict, independent_windows: 4 }), few);
  }
  assert.notEqual(lastSentence({ independent_windows: 5 }), few);
});

test("the basis of the record reads well for small numbers", () => {
  const basis = (validation_windows, independent_windows) => record({ ...BITCOIN, validation_windows, independent_windows }).basis;
  assert.equal(basis(1, 1), "1 past forecast.");
  assert.equal(basis(12, 1), "12 past forecasts, but they overlap: no two fit side by side.");
  assert.equal(basis(3, 3), "3 past forecasts.");
  assert.equal(basis(1331, 47), "1,331 past forecasts, but they overlap: only 47 fit side by side.");
});

test("an untested range gets no number", () => {
  const words = record(fixture("predict-untested").evaluation);
  assert.equal(words.title, "This range has not been tested");
  assert.equal(words.held, null);
  assert.equal(words.basis, null);
});

test("a market row counts on the day it names", () => {
  const row = (more) => shortRecord({ held_last_day: 0.6351, independent_windows: 13, verdict: "as_intended", ...more });
  assert.deepEqual(row({}), { held: "Ended inside in 64 of 100 tests", verdict: "Built for 80" });
  assert.equal(row({ verdict: "too_narrow" }).verdict, "Too narrow in tests");
  assert.equal(row({ verdict: "too_wide" }).verdict, "Wider than needed");
  assert.equal(row({ verdict: "too_narrow", independent_windows: 4 }).verdict, "Too few tests to judge");
  assert.deepEqual(row({ held_last_day: null, independent_windows: 0, verdict: "untested" }), { held: null, verdict: "Not tested yet" });
});

test("a fallback names what failed, its number and its limit", () => {
  const words = fallback(fixture("predict-fallback"));
  assert.equal(words.reason, "Similar periods failed a check on this asset's own past.");
  assert.equal(words.checks.length, 1);
  assert.equal(words.checks[0].text, "6.61% on average. The last price missed by 6.40%. It may not miss by more.");
});

test("a fallback shows the failed checks only, in the words of the full list", () => {
  const answer = fixture("predict-fallback");
  assert.equal(checkList(answer).length, 3);
  assert.deepEqual(fallback(answer).checks, checkList(answer).filter(({ passed }) => !passed));
});

test("checks that Aurion does not know are left out", () => {
  assert.deepEqual(checkList({ checks: [{ code: "something_new", passed: true }], comparison: [] }), []);
  assert.deepEqual(checkList({ comparison: [] }), []);
});

test("a fallback without checks gives the reason of the server", () => {
  const answer = { ...fixture("predict-fallback"), checks: [], degradation_message: "Similar periods took too long." };
  assert.equal(fallback(answer).reason, "Similar periods took too long.");
});

test("nothing fell back, nothing to say", () => {
  assert.equal(fallback(fixture("predict-stock")), null);
  assert.equal(fallback(fixture("predict-ml")), null);
});

const withSource = (more) => {
  const forecast = fixture("predict-stock");
  return { ...forecast, source: { ...forecast.source, ...more } };
};
const DROPPED = "Dropped 3 days without a closing price.";
const NO_CLOSE = "Yahoo has no closing price for 22 December yet, so the range starts from 21 December.";

test("old prices get a note, a day without a closing price does not", () => {
  assert.deepEqual(dataNotes(fixture("predict-converted"), "EUR").map(({ title }) => title),
    ["These prices are old. The last one is from 21 Dec 2026."]);
  assert.deepEqual(dataNotes(withSource({ data_quality: "patched", data_warnings: [DROPPED, NO_CLOSE] }), "NATIVE"), []);
});

test("prices with problems get a note, without what the price line already says", () => {
  const [note, ...others] = dataNotes(withSource({ data_quality: "degraded", data_warnings: [NO_CLOSE, DROPPED] }), "NATIVE");
  assert.deepEqual(note, { title: "The price data has problems", text: DROPPED });
  assert.deepEqual(others, []);
});

test("a last session without a closing price is found by its first words", () => {
  assert.equal(missingClose(withSource({ data_warnings: [DROPPED, NO_CLOSE] })), NO_CLOSE);
  assert.equal(missingClose(withSource({ data_warnings: [DROPPED] })), null);
});

test("a currency that could not be used is mentioned", () => {
  const [note] = dataNotes(fixture("predict-stock"), "EUR");
  assert.equal(note.title, "Shown in US dollars, not euros");
  assert.deepEqual(dataNotes(fixture("predict-stock"), "NATIVE"), []);
});

test("the midpoint in use is explained", () => {
  assert.match(midpointWords(fixture("predict-stock")), /^The middle is the last price/);
  assert.match(midpointWords(fixture("predict-ml")), /^The middle is \$312 \(\+2\.8%\)/);
  assert.match(midpointWords(fixture("predict-ml")), /missed by slightly more than the last price, also where the checks passed\.$/);
});

test("a screen reader hears the range, the record and a fallback", () => {
  assert.equal(
    spoken(fixture("predict-fallback")),
    "Example Wild Holdings, 30 trading days ahead: Between $96 and $141 on 4 February. In tests, the price ended inside 80 times in 100."
      + " Similar periods could not be used, so the middle is the last price.",
  );
});

test("a coin goes by its own name", () => {
  assert.equal(assetName({ name: "Bitcoin USD", symbol: "BTC-USD", asset_type: "crypto" }), "Bitcoin");
  assert.equal(assetName({ name: null, symbol: "XYZ", asset_type: "stock" }), "XYZ");
});

test("typical conditions are not worth a word", () => {
  assert.equal(conditionWords({ state: "typical" }), null);
  assert.equal(conditionWords(null), null);
  assert.equal(conditionWords({ state: "turbulent" }), "Wilder lately");
});

test("the pass mark for direction does not look like a skill", () => {
  const text = (value, threshold) =>
    checkList({ checks: [{ code: "directional_accuracy", value, threshold, passed: true }], comparison: [] })[0].text;
  assert.equal(text(0.6111, 0.45), "Right on 61.1% of test days, counting days without a call as half. "
    + "It only has to be not much worse than a coin toss: 45.0% or more.");
  assert.match(text(0.6111, 0.55), /as half\. It needs 55\.0%\.$/);
});

const called = (directional_accuracy, separate) => directionWords({
  comparison: [{ method: "similar_periods", mape: 5, directional_accuracy }],
  checks: [{ code: "validation_windows", value: separate, threshold: 5, passed: true }],
});

test("a hit rate comes with how little it proves", () => {
  assert.equal(called(0.6111, 10), "Similar periods were right on 61% of test days, counting days without a call as half. "
    + "With 10 separate periods that can be luck: across 48 assets it was about half. The last price makes no call.");
  assert.match(called(0.75, 57), /as half\. Across 48 assets it was about half\. The last price/);
  assert.match(called(null, 10), /^The direction of similar periods was not tested on this asset\./);
});

test("similar periods are introduced with their limit", () => {
  assert.deepEqual(similarWords(fixture("predict-stock")), {
    limit: "In tests, similar periods did no better than periods picked at random.",
    role: "They play no part in this range.",
  });
  assert.equal(similarWords(fixture("predict-ml")).role, "You asked for them, so they set the middle of this range.");
});

test("a small recent fall is no reason for the width", () => {
  assert.equal(adjustmentWords(0.5, "stock").value, "No change");
  assert.equal(adjustmentWords(-1.9, "stock").value, "No change");
  assert.deepEqual(adjustmentWords(6.94, "stock"), {
    value: "6.9% wider", text: "The price has fallen lately, and shares move more after a fall.",
  });
  assert.equal(adjustmentWords(-20.1, "stock").value, "20.1% narrower");
  assert.match(adjustmentWords(-20.1, "crypto").text, /^Shares move more after a fall, so their range is widened\. Coins/);
});
