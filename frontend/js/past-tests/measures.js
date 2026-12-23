// What the past tests add up to. Pure functions on the answer of /api/range-history.
//
// A move is a whole number on a signed scale: 100 is the top edge of the range of that day and -100
// the bottom edge. Beyond them the forecast missed.

export const EDGE = 100;

export const isMiss = (move) => Math.abs(move) > EDGE;
/** 1 above the range, -1 below it, 0 inside. */
export const side = (move) => (isMiss(move) ? Math.sign(move) : 0);

/** The first contiguous stretches where `holds(item, index)` is true, as { from, to, length }. */
export function stretches(items, holds) {
  const found = [];
  let from = null;
  for (let index = 0; index <= items.length; index += 1) {
    const isOn = index < items.length && holds(items[index], index);
    if (isOn && from === null) from = index;
    if (isOn || from === null) continue;
    found.push({ from, to: index - 1, length: index - from });
    from = null;
  }
  return found;
}

/** Tests that ended outside the range, and how they stand together. */
export function endedOutside(moves) {
  const runs = stretches(moves, (test) => isMiss(test.at(-1)));
  const longest = runs.reduce((best, run) => (run.length > (best?.length ?? 0) ? run : best), null);
  const sides = longest ? new Set(moves.slice(longest.from, longest.to + 1).map((test) => side(test.at(-1)))) : new Set();
  return {
    tests: moves.length,
    missed: runs.reduce((sum, run) => sum + run.length, 0),
    stretches: runs.length,
    // `side` is 0 when the stretch has misses on both sides.
    longest: longest && { ...longest, side: sides.size === 1 ? [...sides][0] : 0 },
  };
}

/** Days ahead in at most four groups, as { from, to } counted from 1. Later groups are wider. */
export function dayGroups(horizon) {
  const limits = [...new Set([1 / 6, 1 / 3, 2 / 3, 1].map((share) => Math.max(1, Math.round(horizon * share))))];
  return limits.map((to, index) => ({ from: index ? limits[index - 1] + 1 : 1, to }));
}

/** "2026-05-12" as "2026-2": the second quarter of 2026. */
export function quarterOf(iso) {
  return `${iso.slice(0, 4)}-${Math.ceil(Number(iso.slice(5, 7)) / 3)}`;
}

/** The share of days that held, or null when there are none. */
export function heldShare(tests, { from, to }) {
  const days = tests.flatMap((test) => test.slice(from - 1, to));
  return days.length ? days.filter((move) => !isMiss(move)).length / days.length : null;
}

/** One row per calendar quarter in which forecasts were made, with a share per group of days. */
export function quarterRows({ origins, moves }, groups) {
  const horizon = moves[0].length;
  const all = { from: 1, to: horizon };
  const quarters = [...new Set(origins.map(quarterOf))];
  return quarters.map((quarter) => {
    const tests = moves.filter((_, index) => quarterOf(origins[index]) === quarter);
    return {
      quarter,
      tests: tests.length,
      shares: groups.map((group) => heldShare(tests, group)),
      held: heldShare(tests, all),
    };
  });
}

/** What happened to one forecast. */
export function storyOf(test) {
  const outside = test.filter(isMiss).length;
  const first = test.findIndex(isMiss);
  const sizes = test.map(Math.abs);
  const closest = sizes.indexOf(Math.max(...sizes));
  return {
    days: test.length,
    outside,
    // Days count from 1. `first` is null when the price stayed inside.
    first: first === -1 ? null : { day: first + 1, side: side(test[first]) },
    furthest: { day: closest + 1, move: test[closest] },
    end: test.at(-1),
  };
}

/**
 * The day ahead one step further down the map, or one step back up, counted from 0. Above the first
 * day lies null: no single day.
 */
export function stepDay(day, step, days) {
  const next = Math.min(days - 1, (day ?? -1) + step);
  return next < 0 ? null : next;
}

/** The test to show before the reader picks one: the worst of the longest stretch, else the last. */
export function firstExample(moves) {
  const { longest } = endedOutside(moves);
  if (!longest) return moves.length - 1;
  const ends = moves.slice(longest.from, longest.to + 1).map((test) => Math.abs(test.at(-1)));
  return longest.from + ends.indexOf(Math.max(...ends));
}
