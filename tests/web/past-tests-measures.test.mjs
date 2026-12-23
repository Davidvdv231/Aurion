import assert from "node:assert/strict";
import { test } from "node:test";

import {
  dayGroups, endedOutside, firstExample, heldShare, isMiss, quarterOf, quarterRows, side, stepDay, storyOf, stretches,
} from "../../frontend/js/past-tests/measures.js";
import { fixture } from "./helpers/fixtures.mjs";

test("the edge itself still counts as held", () => {
  assert.deepEqual([100, -100, 101, -101].map(isMiss), [false, false, true, true]);
  assert.deepEqual([100, 101, -101, 0].map(side), [0, 1, -1, 0]);
});

test("stretches finds runs at both ends and single items", () => {
  const found = stretches([1, 0, 1, 1, 0, 1], (item) => item === 1);
  assert.deepEqual(found, [
    { from: 0, to: 0, length: 1 },
    { from: 2, to: 3, length: 2 },
    { from: 5, to: 5, length: 1 },
  ]);
  assert.deepEqual(stretches([], () => true), []);
});

test("only the last day decides whether a test ended outside", () => {
  const { missed, stretches: runs, longest } = endedOutside([[150, 20], [20, 150], [20, 130], [20, -150]]);
  assert.equal(missed, 3);
  assert.equal(runs, 1);
  assert.deepEqual(longest, { from: 1, to: 3, length: 3, side: 0 });
});

test("a stretch that went one way knows its side", () => {
  assert.equal(endedOutside([[-120], [-130], [40]]).longest.side, -1);
  assert.equal(endedOutside([[10], [20]]).longest, null);
});

test("groups of days cover every day once", () => {
  for (const horizon of [1, 2, 5, 7, 14, 30, 60]) {
    const days = dayGroups(horizon).flatMap(({ from, to }) => Array.from({ length: to - from + 1 }, (_, index) => from + index));
    assert.deepEqual(days, Array.from({ length: horizon }, (_, index) => index + 1), `${horizon} days`);
  }
  assert.deepEqual(dayGroups(30), [{ from: 1, to: 5 }, { from: 6, to: 10 }, { from: 11, to: 20 }, { from: 21, to: 30 }]);
});

test("quarters follow the calendar", () => {
  assert.deepEqual(["2026-01-01", "2026-03-31", "2026-04-01", "2026-12-31"].map(quarterOf), ["2026-1", "2026-1", "2026-2", "2026-4"]);
});

test("the table adds up to what the service measured", () => {
  const history = fixture("range-history");
  const rows = quarterRows(history, dayGroups(history.horizon_days));
  assert.equal(rows.reduce((sum, { tests }) => sum + tests, 0), history.moves.length);
  const held = rows.reduce((sum, row) => sum + row.held * row.tests, 0) / history.moves.length;
  assert.ok(Math.abs(held - history.held) < 1e-3, `${held} against ${history.held}`);
  history.held_by_day.forEach((share, index) => {
    const own = heldShare(history.moves, { from: index + 1, to: index + 1 });
    assert.ok(Math.abs(own - share) < 1e-3, `day ${index + 1}`);
  });
});

test("a story counts days from 1 and keeps the side of the first miss", () => {
  assert.deepEqual(storyOf([40, -120, 130]), {
    days: 3, outside: 2, first: { day: 2, side: -1 }, furthest: { day: 3, move: 130 }, end: 130,
  });
  assert.equal(storyOf([40, 60]).first, null);
});

test("the first example is the worst of the longest stretch, or the last test", () => {
  assert.equal(firstExample([[300], [0], [120], [-180], [140]]), 3);
  assert.equal(firstExample([[10], [20], [30]]), 2);
});

test("up and down walk through the days of one test, and above the first day none is chosen", () => {
  assert.deepEqual([stepDay(null, 1, 30), stepDay(0, 1, 30), stepDay(29, 1, 30)], [0, 1, 29]);
  assert.deepEqual([stepDay(5, -1, 30), stepDay(0, -1, 30), stepDay(null, -1, 30)], [4, null, null]);
});
