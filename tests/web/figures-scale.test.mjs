import assert from "node:assert/strict";
import { test } from "node:test";

import { dashes, lengthOf, logScale, monthStarts, priceTicks, thinMonths, tickLabels } from "../../frontend/js/figures/scale.js";

const HEIGHT = 340;
const GAP = 40;
const PRICES = [0.00001, 0.00000312, 0.0477, 0.98, 1.05, 37.2, 342.01, 3440, 44984.32, 100000];
const SPANS = [1.01, 1.08, 1.3, 2, 6, 40];
const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "SEK", "HKD", "INR"];

test("equal percentages are equally high", () => {
  const { y } = logScale(50, 200, 0, 100);
  assert.ok(Math.abs(y(200)) < 1e-9 && Math.abs(y(50) - 100) < 1e-9);
  assert.ok(Math.abs((y(100) - y(110)) - (y(60) - y(66))) < 1e-9);
});

test("ticks are round, in view, and far enough apart at any price and spread", () => {
  for (const middle of PRICES) for (const spread of SPANS) {
    const [low, high] = [middle / Math.sqrt(spread), middle * Math.sqrt(spread)];
    const ticks = priceTicks(low, high, HEIGHT, GAP);
    const { y } = logScale(low, high, 0, HEIGHT);
    assert.ok(ticks.length >= 2 && ticks.length <= 9, `${ticks.length} ticks around ${middle} at ${spread}`);
    ticks.forEach((tick, index) => {
      assert.ok(tick >= low * (1 - 1e-9) && tick <= high * (1 + 1e-9), `${tick} lies outside ${low} to ${high}`);
      if (index) assert.ok(y(ticks[index - 1]) - y(tick) >= GAP - 1e-6);
      assert.equal(Number(tick.toPrecision(4)), tick, `${tick} is not round`);
    });
  }
});

test("a price that never moved has no ticks to space out", () => {
  assert.deepEqual(priceTicks(5, 5, HEIGHT, GAP), []);
  assert.deepEqual(priceTicks(0, 5, HEIGHT, GAP), []);
});

test("tick labels differ from each other in every currency", () => {
  for (const currency of CURRENCIES) for (const middle of PRICES) {
    const ticks = priceTicks(middle * 0.9, middle * 1.12, HEIGHT, GAP);
    const labels = tickLabels(ticks, currency);
    assert.equal(new Set(labels).size, ticks.length, labels.join(", "));
  }
});

test("tick labels claim no more digits than the step has", () => {
  assert.deepEqual(tickLabels([300, 350, 400], "USD"), ["$300", "$350", "$400"]);
  assert.deepEqual(tickLabels([0.045, 0.05], "USD"), ["$0.045", "$0.050"]);
  assert.deepEqual(tickLabels([1.5, 2], "GBP"), ["£1.50", "£2.00"]);
  assert.deepEqual(tickLabels([3000, 3500], "JPY"), ["¥3,000", "¥3,500"]);
  assert.deepEqual(tickLabels([120], "HKD"), ["HK$120"]);
});

test("dashes cover exactly the share of the line that the range held", () => {
  for (const share of [0, 0.4251, 0.6719, 0.7772, 0.8751, 1]) for (const length of [3, 141.7, 338.2, 1201]) {
    const { drawn, open, offset, count } = dashes(length, share, 17);
    assert.ok(Math.abs(count * (drawn + open) - length) < 1e-9, "a whole number of dashes fits");
    assert.ok(Math.abs((count * drawn) / length - share) < 1e-9);
    assert.equal(offset, drawn / 2);
  }
});

test("the length of a line adds up its pieces", () => {
  assert.equal(lengthOf([[0, 0], [3, 4], [3, 10]]), 11);
  assert.equal(lengthOf([[2, 2]]), 0);
});

test("months start where the calendar turns, and are thinned evenly", () => {
  const dates = ["2026-10-30", "2026-11-02", "2026-11-03", "2026-12-01", "2027-01-04", "2027-02-01"];
  const months = monthStarts(dates);
  assert.deepEqual(months.map(({ index }) => index), [1, 3, 4, 5]);
  const few = thinMonths(months, (some) => some.length <= 2);
  assert.deepEqual(few.map(({ date }) => date), ["2026-11-02", "2027-01-04"]);
});
