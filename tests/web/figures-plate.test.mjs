import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { placeReadout, spread, touches } from "../../frontend/js/figures/plate-labels.js";
import { edgePoints, layoutPlate, readForecast } from "../../frontend/js/figures/plate-layout.js";
import { dayAt, readingOf } from "../../frontend/js/figures/plate-reader.js";
import { blend } from "../../frontend/js/figures/motion.js";
import { easeOut } from "../../frontend/js/numbers.js";

const load = (name) => JSON.parse(readFileSync(new URL(`../fixtures/api/predict-${name}.json`, import.meta.url), "utf8"));
const NAMES = ["stock", "crypto", "ml", "fallback", "converted", "untested"];
const WIDTHS = [280, 335, 520, 639, 640, 676, 900, 1180, 1360];
const measure = (text, { size }) => text.length * size * 0.56;

const layout = (forecast, options = {}) => {
  const data = readForecast(forecast);
  return { data, layout: layoutPlate(data, { span: "close", width: 1180, height: 450, dpr: 1, measure, ...options }) };
};

/** Every number anywhere in a layout. */
function numbersIn(value) {
  if (typeof value === "number") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(numbersIn);
  return [];
}

const allFinite = (value, message) => assert.ok(numbersIn(value).every(Number.isFinite), message);

test("every fixture has a place for everything at every width and span", () => {
  for (const name of NAMES) for (const width of WIDTHS) for (const span of ["close", "half", "all"]) {
    const { data, layout: result } = layout(load(name), { width, span, height: width < 640 ? 372 : 450 });
    allFinite(result, `${name} ${width} ${span}`);
    assert.ok(result.place.end <= width && result.past[0].x >= result.left - 1);
    const lowest = result.y(data.ahead.at(-1).center - data.ahead.at(-1).reach);
    assert.ok(lowest <= result.bottom && result.y(data.ahead.at(-1).center + data.ahead.at(-1).reach) >= result.top);
  }
});

test("on a phone the forecast takes at least half of the width", () => {
  for (const name of NAMES) for (const width of [280, 335, 390]) for (const span of ["close", "half", "all"]) {
    const { place } = layout(load(name), { width, span, height: 372 }).layout;
    assert.ok(place.end - place.start >= width / 2, `${name} at ${width}`);
  }
});

test("columns lie on whole device pixels with a gap between them", () => {
  for (const dpr of [1, 1.5, 2, 3]) {
    const { place } = layout(load("stock"), { width: 335, height: 372, dpr }).layout;
    assert.ok(Math.abs(place.step * dpr - Math.round(place.step * dpr)) < 1e-9);
    assert.ok(place.gap * dpr >= 1 && place.column > place.gap);
  }
});

test("the drawn share of both edges is the record of the day in the headline", () => {
  const forecast = load("stock");
  const { dashes } = layout(forecast).layout;
  for (const { drawn, open } of Object.values(dashes)) {
    assert.ok(Math.abs(drawn / (drawn + open) - forecast.evaluation.range_held_last_day) < 1e-9);
  }
});

test("an untested range has no dashes to read a hold rate from", () => {
  assert.equal(layout(load("untested")).layout.dashes, null);
});

test("the middle is drawn only when it is not the last price", () => {
  assert.equal(readForecast(load("ml")).hasMiddle, true);
  assert.equal(readForecast(load("stock")).hasMiddle, false);
  assert.equal(readForecast(load("fallback")).hasMiddle, false);
  assert.ok(layout(load("ml")).layout.ends.some(({ key }) => key === "middle"));
});

test("a slower past is said, and an even pace is not", () => {
  assert.equal(layout(load("stock")).layout.bracket.past, null);
  assert.match(layout(load("crypto")).layout.bracket.past.text, /^60 days before$/);
  assert.match(layout(load("stock"), { width: 335, height: 372 }).layout.bracket.past.text, /^60 before$/);
});

test("a constant price, a short past and a single day still have finite places", () => {
  const forecast = load("stock");
  const flat = (point) => Object.fromEntries(Object.entries(point).map(([key, value]) => [key, key === "date" ? value : 5]));
  const constant = { ...forecast, stats: { ...forecast.stats, last_close: 5 }, history: forecast.history.map(flat), forecast: forecast.forecast.map(flat) };
  allFinite(layout(constant).layout, "a constant price");
  allFinite(layout({ ...forecast, history: forecast.history.slice(-1) }).layout, "one close");
  allFinite(layout({ ...forecast, forecast: forecast.forecast.slice(0, 1) }).layout, "one day ahead");
  const { data } = layout({ ...constant, forecast: constant.forecast.slice(0, 7) });
  allFinite(edgePoints(data.ahead, "high", 0.1), "the edge of a constant price");
});

test("a picked period stays in view and is named", () => {
  const forecast = load("stock");
  const period = { ...forecast.explanation.similar.periods[0], path: forecast.forecast.map(() => 0.6) };
  const { layout: result } = layout(forecast, { overlay: period });
  assert.ok(result.y(Math.log(1.6)) >= result.top);
  assert.equal(result.ends.find(({ key }) => key === "pick").main[0], "+60.0%");
});

test("labels are pushed apart and kept in view", () => {
  const heights = [56, 24, 28, 56];
  for (const wanted of [[100, 101, 102, 103], [0, 0, 0, 0], [400, 400, 400, 400], [40, 90, 200, 390]]) {
    const ys = spread(wanted.map((y, index) => ({ y, height: heights[index] })), 10, 390);
    const boxes = ys.map((y, index) => ({ x: 0, y: y - heights[index] / 2, width: 10, height: heights[index] - 0.01 }));
    boxes.forEach((box, index) => {
      assert.ok(box.y >= 10 - 1e-6 && box.y + box.height <= 390 + 1e-6);
      boxes.slice(index + 1).forEach((other) => assert.ok(!touches(box, other)));
    });
  }
});

test("the panel with numbers stays off the columns and in view", () => {
  for (const name of NAMES) for (const width of [680, 1180]) {
    const { data, layout: result } = layout(load(name), { width });
    for (const day of [1, data.ahead.length]) {
      const { x } = placeReadout({ x: result.place.x(day), isAhead: true, width: 270, height: 112, layout: result });
      assert.ok(x + 270 <= result.place.start);
    }
  }
});

test("a position on the figure is a day, and a day has its numbers", () => {
  const { data, layout: result } = layout(load("stock"));
  const count = data.ahead.length;
  for (let day = 1 - result.shown; day <= count; day += 1) assert.equal(dayAt(result.place.x(day), result, count), day);
  assert.equal(dayAt(-50, result, count), 1 - result.shown);
  assert.equal(dayAt(5000, result, count), count);
  assert.equal(readingOf(0, data).close, data.past.at(-1).close);
  assert.equal(readingOf(1 - result.shown, data).date, data.past.at(-result.shown).date);
  assert.deepEqual(readingOf(count, data).ranges[80], [data.ahead.at(-1).lower, data.ahead.at(-1).upper]);
});

test("moving marks start where they are and end where they should be", () => {
  const [from, to] = [{ x: 0, list: [1, 2] }, { x: 10, list: [3, 4, 5] }];
  assert.deepEqual(blend(from, to, 0), { x: 0, list: [1, 2, 5] });
  assert.deepEqual(blend(from, to, 1), to);
  assert.equal(easeOut(-1), 0);
  assert.equal(easeOut(2), 1);
});
