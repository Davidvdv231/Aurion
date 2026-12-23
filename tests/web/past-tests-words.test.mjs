import assert from "node:assert/strict";
import { test } from "node:test";

import { aside, dayTicks, monthTicks, withoutOverlap } from "../../frontend/js/past-tests/axes.js";
import { endedOutside, storyOf } from "../../frontend/js/past-tests/measures.js";
import { distance, finding, groupName, heldText, howToRead, howToTurn, overlap, quarterName, tell } from "../../frontend/js/past-tests/words.js";
import { fixture } from "./helpers/fixtures.mjs";

const ORIGINS = ["2026-03-30", "2026-03-31", "2026-04-01", "2026-04-02"];
const sentence = (ends, more = {}) => {
  const moves = ends.map((end) => [0, end]);
  return finding(endedOutside(moves), { origins: ORIGINS, horizon_days: 2, asset_type: "stock", ...more });
};

test("the sentence says how the misses came together", () => {
  assert.equal(sentence([120, 120, 10, 120]), "3 of 4 tests ended outside the range after 2 trading days. "
    + "They came in 2 stretches. The longest was 2 in a row, made from 30 March to 31 March 2026. All of those ended above the range.");
  assert.match(sentence([-120, 120, 10, 10]), /one after the other, made from 30 March to 31 March 2026\.$/);
  assert.match(sentence([120, 10, 120, 10]), /No two of them came in a row\.$/);
  assert.match(sentence([10, 120, 10, 10]), /^1 of 4 .* It was made on 31 March 2026\.$/);
  assert.match(sentence([10, 10, 10, 10], { asset_type: "crypto" }), /^None of the 4 tests .* after 2 days\.$/);
});

test("the sentence about a recorded answer holds only numbers from that answer", () => {
  const history = fixture("range-history");
  const ended = endedOutside(history.moves);
  const text = finding(ended, history);
  assert.ok(text.startsWith(`${ended.missed} of ${history.moves.length} tests`), text);
  assert.ok(overlap(history).includes(`only ${history.independent_windows} of these ${history.moves.length}`));
  assert.ok(howToRead(history).includes(`to ${history.horizon_days} at the bottom`));
});

test("only a reader who can use them is told about keys", () => {
  assert.match(howToTurn(true), /arrow keys.*\+ and - /);
  assert.match(howToTurn(false), /pinch/);
  assert.doesNotMatch(howToTurn(false), /keys|\+/);
});

test("a distance names the edge it was close to", () => {
  assert.equal(distance(78), "78% of the way to the top edge");
  assert.equal(distance(-100), "100% of the way to the bottom edge");
  assert.equal(distance(-101), "1.01 times as far from the last price as the bottom edge");
  assert.equal(distance(-140), "1.4 times as far from the last price as the bottom edge");
  assert.equal(distance(0), "at the last price");
});

test("a story tells of the first miss, or how close the price came", () => {
  assert.equal(tell(storyOf([40, -120, 60])), "The price first closed below the range on day 2 and was outside on 1 of 3 days. "
    + "It ended 60% of the way to the top edge.");
  assert.equal(tell(storyOf([40, -90])), "The price stayed inside the range on all 2 days. It came closest to an edge on day 2, "
    + "90% of the way to the bottom edge.");
});

test("names in the table are plain", () => {
  assert.equal(quarterName("2026-2"), "Apr to Jun 2026");
  assert.deepEqual([{ from: 1, to: 1 }, { from: 6, to: 10 }].map(groupName), ["Day 1", "Days 6 to 10"]);
  assert.equal(heldText(0.784), "78%");
});

test("months start at their first test and the first one has its year", () => {
  const ticks = monthTicks(["2026-04-29", "2026-04-30", "2026-05-01", "2026-05-04", "2026-06-01"]);
  assert.deepEqual(ticks.map(({ index }) => index), [2, 4]);
  assert.match(ticks[0].text, /2026$/);
});

test("the first and the last day ahead always have a label", () => {
  for (const horizon of [2, 7, 14, 30, 60]) {
    const days = dayTicks(horizon);
    assert.equal(days[0], 1);
    assert.equal(days.at(-1), horizon);
    assert.deepEqual(days, [...new Set(days)].sort((first, second) => first - second));
  }
});

test("labels that would touch are left out, the first ones stay", () => {
  const label = (left, y = 0) => ({ left, right: left + 40, y });
  assert.deepEqual(withoutOverlap([label(0), label(45), label(60), label(45, 30)]), [label(0), label(60), label(45, 30)]);
});

test("a label moves aside only when the edge above it is steep", () => {
  assert.equal(aside(60, 0), 0);
  assert.ok(Math.abs(aside(60, 0.1)) === 0);
  assert.ok(aside(60, 0.8) < 0 && aside(60, -0.8) > 0);
});
