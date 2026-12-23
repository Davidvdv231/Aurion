import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assetName, checkList, conditionWords, dataNotes, distance, fallback, midpointWords, rangeEnds, record, shortRecord, spoken, statement,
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

test("the record counts days in a hundred and admits how rough it is", () => {
  const words = record(fixture("predict-stock").evaluation);
  assert.equal(words.held, 88);
  assert.equal(words.target, 80);
  assert.match(words.detail, /331 past forecasts.*only 12 fit side by side, so this is a rough figure/);
});

test("a range that was too narrow comes with a warning", () => {
  const words = record(fixture("predict-ml").evaluation);
  assert.match(words.title, /too narrow/);
  assert.match(words.detail, /^Expect larger moves/);
});

test("an untested range gets no number", () => {
  const { evaluation } = fixture("predict-untested");
  assert.equal(record(evaluation).held, null);
  assert.deepEqual(shortRecord({ held: null, verdict: "untested" }), { held: null, verdict: "Not tested yet" });
});

test("a fallback names what failed, its number and its limit", () => {
  const words = fallback(fixture("predict-fallback"));
  assert.equal(words.reason, "Similar periods failed a check on this asset's own past.");
  const failed = words.checks.filter((check) => !check.passed);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].text, "6.61% on average. The last price missed by 6.40%. It may not miss by more.");
});

test("checks read the same wherever they are shown, and unknown ones are left out", () => {
  const answer = fixture("predict-fallback");
  assert.deepEqual(checkList(answer), fallback(answer).checks);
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

test("old and repaired prices each get a note", () => {
  const notes = dataNotes(fixture("predict-converted"), "EUR");
  assert.deepEqual(notes.map(({ title }) => title), [
    "These prices are old. The last one is from 21 Dec 2026.",
    "Some of the price data was repaired",
  ]);
  assert.equal(notes[1].text, "Dropped 3 days without a closing price.");
});

test("a currency that could not be used is mentioned", () => {
  const [note] = dataNotes(fixture("predict-stock"), "EUR");
  assert.equal(note.title, "Shown in US dollars, not euros");
  assert.deepEqual(dataNotes(fixture("predict-stock"), "NATIVE"), []);
});

test("the midpoint in use is explained", () => {
  assert.match(midpointWords(fixture("predict-stock")), /^The middle is the last price/);
  assert.match(midpointWords(fixture("predict-ml")), /^The middle is \$312 \(\+2\.8%\)/);
});

test("a screen reader hears the range, the record and a fallback", () => {
  assert.equal(
    spoken(fixture("predict-fallback")),
    "Example Wild Holdings, 30 trading days ahead: Between $96 and $141 on 4 February. The range held on 81 of 100 test days."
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
