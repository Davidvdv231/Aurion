// What sets the width of the range: recent daily moves against the usual ones, a recent fall, and
// how the last weeks rank among the past two years.

import { h, put, s } from "../dom.js";
import { percent } from "../format.js";

const LONGEST = 0.94;
const STATES = { calm: "Calmer than usual", typical: "About as usual", turbulent: "Wilder than usual" };
/** An adjustment that rounds to this or less is not worth a sentence about falling or rising. */
const NO_ADJUSTMENT = 0.05;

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

/** What a recent fall or rise did to the width, in words. */
export function adjustmentWords(adjustment, assetType) {
  if (assetType === "crypto" || !Number.isFinite(adjustment)) {
    return { value: "No change", text: "Shares move more after a fall, so their range is widened. Coins did not show this, so theirs is left alone." };
  }
  if (Math.abs(adjustment) <= NO_ADJUSTMENT) {
    return { value: "No change", text: "Shares move more after a fall. The price has neither fallen nor risen enough lately to matter." };
  }
  const isWider = adjustment > 0;
  return {
    value: `${percent(Math.abs(adjustment))} ${isWider ? "wider" : "narrower"}`,
    text: isWider
      ? "The price has fallen lately, and shares move more after a fall."
      : "The price has risen lately, and shares move less after a rise.",
  };
}

function fall(adjustment, assetType) {
  const { value, text } = adjustmentWords(adjustment, assetType);
  return h("div", { class: "driver" },
    h("h3", {}, "Whether it has just fallen"),
    h("p", { class: "driver-value" }, value),
    h("p", { class: "sub" }, text));
}

function rank({ state, percentile, compared_days: compared }) {
  return h("div", { class: "driver" },
    h("h3", {}, "How the last 20 days rank"),
    s("svg", { class: "rank", viewBox: "0 0 100 20", preserveAspectRatio: "none", "aria-hidden": "true", focusable: "false" },
      s("path", { class: "rank-wedge", d: "M0 9.4H100V20H0z" }),
      s("rect", { class: "rank-mark", x: Math.min(99.4, percentile), y: 0, width: 0.6, height: 20 })),
    h("div", { class: "rank-ends", "aria-hidden": "true" }, h("span", {}, "Calmest"), h("span", {}, "Wildest")),
    h("p", { class: "driver-value" }, STATES[state]),
    h("p", { class: "sub" }, `They moved more than ${percentile} of 100 earlier 20-day stretches${compared >= 400 ? " in the past two years" : " in its price history"}.`));
}

/** `drivers` is explanation.drivers of a forecast; `conditions` may be null. */
export function createDrivers(container, { drivers, conditions, assetType }) {
  put(container, dailyMoves(drivers), fall(drivers.fall_adjustment_pct, assetType), conditions && rank(conditions));
  return { destroy: () => put(container) };
}
