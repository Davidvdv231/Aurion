import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { marksFromZero } from "../../frontend/js/figures/compare.js";
import { layoutMini, SHOWN } from "../../frontend/js/figures/mini.js";
import { orderPeriods, outcomeOf, sharedScale } from "../../frontend/js/figures/similar.js";
import { placeMarks } from "../../frontend/js/figures/tally.js";

const { quotes } = JSON.parse(readFileSync(new URL("../fixtures/api/quotes.json", import.meta.url), "utf8"));
const numbersIn = (path) => path.match(/-?\d+(\.\d+)?/g).map(Number);
const heightOfLast = ({ layers }) => {
  const column = layers[0].d.split("z").at(-2);
  const [, top, , bottom] = numbersIn(column);
  return bottom - top;
};

test("one hundred marks fit any width, in tens, on whole device pixels", () => {
  for (const width of [120, 280, 335, 410, 560]) for (const dpr of [1, 1.5, 2, 3]) {
    const { mark, xs, between } = placeMarks(width, dpr);
    assert.equal(xs.length, 100);
    assert.ok(xs.at(-1) + mark <= Math.max(width, 100) + 1e-6, `${width} at ${dpr}`);
    xs.forEach((x, index) => {
      assert.ok(Math.abs(x * dpr - Math.round(x * dpr)) < 1e-6);
      if (index) assert.ok(x - xs[index - 1] >= mark - 1e-9);
    });
    assert.ok(between(80) > xs[79] && between(80) < xs[80] + mark);
  }
});

test("minis share one scale, so a wild asset is drawn taller than a calm one", () => {
  const quote = quotes[0];
  const withRange = (half) => ({ ...quote, range: { ...quote.range, lower: quote.last_close * Math.exp(-half), upper: quote.last_close * Math.exp(half) } });
  const [calm, wild] = [0.05, 0.1].map((half) => heightOfLast(layoutMini(withRange(half), 280, 72)));
  assert.ok(Math.abs(wild / calm - 2) < 0.03, `${wild} against ${calm}`);
  assert.ok(Math.abs(calm - ((0.1 * 2.39) / 1.34 / SHOWN) * 72) < 0.3);
});

test("the whole line and the whole range of a mini lie inside it, however wild the asset", () => {
  const quote = quotes[0];
  const spark = Array.from({ length: 60 }, (_, index) => quote.last_close * Math.exp(1.4 - (1.4 * index) / 59));
  const range = { ...quote.range, lower: quote.last_close * 0.4, upper: quote.last_close * 2.5 };
  for (const wild of [{ ...quote, spark }, { ...quote, range }, { ...quote, spark, range }, ...quotes]) for (const [width, height] of [[180, 72], [335, 56]]) {
    const ys = [...layoutMini(wild, width, height).past.matchAll(/[ML]\S+ (\S+?)(?=[ML]|$)/g)].map(([, y]) => Number(y));
    assert.equal(ys.length, wild.spark.length);
    // Two points of the line give the scale, and so the places of the ends of the range.
    const [high, low] = [Math.max, Math.min].map((pick) => Math.log(pick(...wild.spark)));
    const placeOf = (price) => Math.min(...ys) + ((high - Math.log(price)) / (high - low)) * (Math.max(...ys) - Math.min(...ys));
    for (const y of [...ys, placeOf(wild.range.lower), placeOf(wild.range.upper)]) assert.ok(y >= 1 && y <= height - 1, `${y} of ${height}`);
  }
});

test("a mini has finite places for every quote, a constant price and an empty past", () => {
  const constant = { ...quotes[0], spark: Array(60).fill(5), last_close: 5, range: { ...quotes[0].range, lower: 5, upper: 5 } };
  for (const quote of [...quotes, constant, { ...quotes[0], spark: [] }, { ...quotes[0], spark: [5] }]) {
    for (const [width, height] of [[180, 72], [335, 56]]) {
      const { past, layers } = layoutMini(quote, width, height, 2);
      assert.doesNotMatch(past + layers.map(({ d }) => d).join(""), /NaN|Infinity/);
      assert.ok(layers.length >= 1);
    }
  }
});

test("similar periods are ordered as they came or from the lowest outcome up", () => {
  const periods = [{ path: [0.01, 0.05] }, { path: [0.02, -0.1] }, { path: [0, 0.01] }];
  assert.deepEqual(orderPeriods(periods, "close"), [0, 1, 2]);
  assert.deepEqual(orderPeriods(periods, "followed"), [1, 2, 0]);
  assert.equal(outcomeOf({ path: [] }), 0);
  const { y, zero } = sharedScale(periods);
  assert.ok(y(0.05) < zero && y(-0.1) > zero);
  assert.ok(Number.isFinite(sharedScale([{ path: [] }]).zero));
});

test("the scale of misses starts at zero with a few round marks", () => {
  assert.deepEqual(marksFromZero(2.05), [0, 0.5, 1, 1.5, 2]);
  assert.deepEqual(marksFromZero(0), [0]);
  for (const largest of [0.013, 0.4, 1, 4.75, 9.99, 37]) {
    const marks = marksFromZero(largest);
    assert.equal(marks[0], 0);
    assert.ok(marks.length >= 2 && marks.length <= 6 && marks.at(-1) <= largest, `${largest}: ${marks}`);
  }
});
