// The sentences of the past tests. Every number in them comes from the data.

import { count, day, days, share } from "../format.js";

const SIDES = { "1": "above the range", "-1": "below the range" };
const QUARTERS = ["Jan to Mar", "Apr to Jun", "Jul to Sep", "Oct to Dec"];

/** What the figure shows for this asset: how many tests ended outside, and that they cluster. */
export function finding({ tests, missed, stretches, longest }, { origins, horizon_days: horizon, asset_type: type }) {
  const span = days(horizon, type);
  if (!missed) return `None of the ${count(tests)} tests ended outside the range after ${span}.`;
  const start = `${count(missed)} of ${count(tests)} tests ended outside the range after ${span}.`;
  if (missed === 1) return `${start} It was made on ${day(origins[longest.from])}.`;
  if (longest.length === 1) return `${start} No two of them came in a row.`;
  const [from, to] = [origins[longest.from], origins[longest.to]];
  const made = `made from ${day(from, to)} to ${day(to)}`;
  const all = longest.side ? ` All of those ended ${SIDES[longest.side]}.` : "";
  if (stretches === 1) return `${start} They came one after the other, ${made}.${all}`;
  return `${start} They came in ${stretches} stretches. The longest was ${longest.length} in a row, ${made}.${all}`;
}

/** Why neighbouring tests are not separate evidence. */
export function overlap({ origins, horizon_days: horizon, asset_type: type, independent_windows: separate }) {
  return (
    `Each block is ${days(horizon, type)} long. Tests that start close together share most of their days, ` +
    `so only ${separate} of these ${count(origins.length)} are separate from each other.`
  );
}

/** "78% of the way to the top edge", "1.4 times as far from the last price as the bottom edge". */
export function distance(move) {
  const edge = move < 0 ? "bottom" : "top";
  const size = Math.abs(move);
  if (size === 0) return "at the last price";
  if (size <= 100) return `${size}% of the way to the ${edge} edge`;
  return `${(size / 100).toFixed(size < 110 ? 2 : 1)} times as far from the last price as the ${edge} edge`;
}

/** One forecast in two or three sentences. */
export function tell(story) {
  const { first, outside, furthest, end } = story;
  if (!first) {
    return `The price stayed inside the range on all ${story.days} days. It came closest to an edge on day ${furthest.day}, ${distance(furthest.move)}.`;
  }
  const left = `The price first closed ${first.side > 0 ? "above" : "below"} the range on day ${first.day}`;
  const stayed = `and was outside on ${outside} of ${story.days} days.`;
  return `${left} ${stayed} It ended ${distance(end)}.`;
}

/** One day of one test, counted from 0. */
export const tellDay = (test, day) => `Day ${day + 1}: ${distance(test[day])}.`;

export const HOW_TO_READ_A_DAY = "Press up or down to read one day of this forecast.";

export const madeOn = (iso) => `Forecast made on ${day(iso)}`;

/** "2026-2" as "Apr to Jun 2026". */
export function quarterName(quarter) {
  const [year, number] = quarter.split("-");
  return `${QUARTERS[number - 1]} ${year}`;
}

export function groupName({ from, to }) {
  return from === to ? `Day ${from}` : `Days ${from} to ${to}`;
}

export const heldText = (value) => (value === null ? "None" : share(value));

/** How to read the flat map. The key above it says what the greys mean. */
export function howToRead({ horizon_days: horizon }) {
  return `Each column is one forecast, from 1 day ahead at the top to ${horizon} at the bottom.`;
}

export const HOW_TO_READ_RELIEF = "Height is the distance from the last price. Misses break through the sheet at the edge of the range.";

/** How to turn the relief, for a reader with a mouse and keys or with fingers alone. */
export function howToTurn(hasKeys) {
  return hasKeys ? "Drag or use the arrow keys to turn it, and + and - to zoom." : "Drag to turn, pinch to zoom.";
}
