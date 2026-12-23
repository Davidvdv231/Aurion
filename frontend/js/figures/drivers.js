// What sets the width of the range: recent daily moves against the usual ones, a recent fall, and
// how the last weeks rank among the rest of the prices used.

import { h, put, s } from "../dom.js";
import { percent } from "../format.js";
import { adjustmentWords, CONDITIONS } from "../words.js";

const LONGEST = 0.94;

function moveRow(name, value, largest) {
  const share = largest > 0 ? (value / largest) * LONGEST : 0;
  return h("div", { class: "miss-row" },
    h("dt", {}, name),
    h("dd", {},
      h("span", { class: "miss-track", "aria-hidden": "true" }, h("span", { class: "miss-bar", style: { width: `${(share * 100).toFixed(2)}%` } })),
      h("span", { class: "miss-value" }, h("b", {}, percent(value, 2)))));
}

function dailyMoves({ recent_daily_move_pct: recent, usual_daily_move_pct: usual }) {
  const largest = Math.max(recent, usual);
  return h("div", { class: "driver" },
    h("h3", {}, "How much the price moves in a day"),
    h("p", { class: "sub" }, "The average move up or down from one close to the next. Recent days count for more than the usual."),
    h("dl", {}, moveRow("Lately", recent, largest), moveRow("Usually", usual, largest)));
}

function fall(adjustment, assetType) {
  const { value, text } = adjustmentWords(adjustment, assetType);
  return h("div", { class: "driver" },
    h("h3", {}, "Whether it has just fallen"),
    h("p", { class: "driver-value" }, value),
    h("p", { class: "sub" }, text));
}

/** Not a cause of the width, and it says so: it stands next to two that are. */
function rank({ state, percentile }) {
  return h("div", { class: "driver" },
    h("h3", {}, "How the last 20 days rank"),
    s("svg", { class: "rank", viewBox: "0 0 100 20", preserveAspectRatio: "none", "aria-hidden": "true", focusable: "false" },
      s("path", { class: "rank-wedge", d: "M0 9.4H100V20H0z" }),
      s("rect", { class: "rank-mark", x: Math.min(99.4, percentile), y: 0, width: 0.6, height: 20 })),
    h("div", { class: "rank-ends", "aria-hidden": "true" }, h("span", {}, "Calmest"), h("span", {}, "Wildest")),
    h("p", { class: "driver-value" }, CONDITIONS[state]),
    h("p", { class: "sub" }, `They moved more than ${percentile} of 100 earlier 20-day stretches in the prices used here. This is only for comparison: it does not set the width.`));
}

/** `drivers` is explanation.drivers of a forecast; `conditions` may be null. */
export function createDrivers(container, { drivers, conditions, assetType }) {
  put(container, dailyMoves(drivers), fall(drivers.fall_adjustment_pct, assetType), conditions && rank(conditions));
  return { destroy: () => put(container) };
}
