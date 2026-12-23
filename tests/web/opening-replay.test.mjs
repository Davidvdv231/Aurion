import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { replay } from "../../frontend/js/opening/replay.js";

const source = (path) => readFileSync(new URL(`../../frontend/js/opening/${path}`, import.meta.url), "utf8");
const isOutside = (level) => (move, index) => move < replay.edges[level].lower[index] || move > replay.edges[level].upper[index];

test("the stored facts follow from the stored closes", () => {
  for (const level of ["80", "95"]) {
    assert.equal(replay.after.findIndex(isOutside(level)) + 1, replay.firstOutside[level]);
  }
  assert.equal(replay.after.filter(isOutside("80")).length, replay.daysOutside);
  const lowest = Math.min(...replay.after);
  assert.equal(replay.low.move, lowest);
  assert.equal(replay.after.indexOf(lowest) + 1, replay.low.day);
  assert.equal(replay.afterDays[replay.low.day - 1], "2020-03-23");
  assert.equal(replay.afterDays[replay.firstOutside["80"] - 1], "2020-02-21");
});

test("what the opening says is true: one day inside, then outside until the end", () => {
  assert.deepEqual([replay.firstOutside["80"], replay.daysOutside, replay.horizon], [2, 29, 30]);
  assert.ok(replay.after.every((move, index) => isOutside("80")(move, index) === index >= 1));
  assert.ok(replay.after.slice(1).every((move, index) => move < replay.edges["80"].lower[index + 1]));
});

test("everything counts from the close of the replay day, which is 0%", () => {
  assert.equal(replay.past.at(-1), 0);
  assert.equal(replay.pastDays.at(-1), replay.day);
  assert.equal(replay.after.length, replay.horizon);
  assert.equal(replay.afterDays.length, replay.horizon);
  assert.ok([...replay.pastDays, ...replay.afterDays].every((day, index, days) => index === 0 || day > days[index - 1]));
});

test("wider ranges lie around narrower ones on every day", () => {
  const { 50: half, 80: wide, 95: widest } = replay.edges;
  for (let day = 0; day < replay.horizon; day += 1) {
    assert.ok(widest.lower[day] < wide.lower[day] && wide.lower[day] < half.lower[day]);
    assert.ok(half.upper[day] < wide.upper[day] && wide.upper[day] < widest.upper[day]);
  }
});

test("there are no dollar prices, and the file says why", () => {
  assert.ok(!source("replay.js").includes("$"));
  assert.match(source("replay.js"), /percentage/);
  assert.match(source("replay.js"), /no\s+(\/\/ )?dollar prices/);
});
