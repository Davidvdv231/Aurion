// One column of ink for one day: darkest in its middle and paler towards both ends.

import { put, s } from "../dom.js";

/** The bar is one wide and reaches from -1 to 1, so its group decides where it is and how tall. */
export function createColumn(id) {
  // From the middle of the column to its end, mirrored to the other half.
  const ink = s("linearGradient", { id, x1: 0, x2: 0, y1: 0.5, y2: 1, spreadMethod: "reflect" });
  const bar = s("rect", { x: 0, y: -1, width: 1, height: 2, fill: `url(#${id})` });
  return { ink, bar, group: s("g", {}, bar) };
}

/** `stops` as toneStops() gives them. */
export function setTones(ink, stops) {
  put(ink, stops.map(({ offset, tone }) => s("stop", { class: "ink-stop", offset: offset.toFixed(4), "stop-opacity": tone.toFixed(4) })));
}
