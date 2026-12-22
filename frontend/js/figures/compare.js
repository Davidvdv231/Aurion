// The two middles, tried on the same past days: how far each missed on average, how often its
// direction was right, and which of them this forecast uses.

import { h, put, s } from "../dom.js";
import { count, percent } from "../format.js";

const NAMES = { last_price: "Last price", similar_periods: "Similar periods" };
const COIN = 0.5;
/** The longest bar leaves room for its number. */
const LONGEST = 0.94;

/** Round marks from zero up to the largest value. */
export function marksFromZero(largest) {
  if (!(largest > 0)) return [0];
  const magnitude = 10 ** Math.floor(Math.log10(largest));
  const step = [0.2, 0.5, 1, 2, 5].map((size) => size * magnitude).find((size) => largest / size <= 5);
  return Array.from({ length: Math.floor(largest / step + 1e-9) + 1 }, (_, index) => Number((index * step).toPrecision(6)));
}

const width = (share) => ({ width: `${(share * 100).toFixed(2)}%` });
const left = (share) => ({ left: `${(share * 100).toFixed(2)}%` });

/** One middle: its name, its bar from zero, and what it missed beyond the better one. */
function missRow({ method, mape, served }, least, largest) {
  const share = (value) => (largest > 0 ? (value / largest) * LONGEST : 0);
  const extra = mape - least;
  return h("div", { class: "miss-row", "data-served": served },
    h("dt", {}, NAMES[method], served && h("span", { class: "miss-served" }, "used here")),
    h("dd", {},
      h("span", { class: "miss-track", "aria-hidden": "true" },
        h("span", { class: "miss-bar", style: width(share(least)) }),
        extra > 0 && h("span", { class: "miss-extra", style: { ...left(share(least)), ...width(share(extra)) } })),
      h("span", { class: "miss-value" }, h("b", {}, percent(mape, 2)), extra > 0 && ` ${percent(extra, 2)} more`)));
}

function missFigure(comparison) {
  const misses = comparison.map(({ mape }) => mape);
  const [least, largest] = [Math.min(...misses), Math.max(...misses)];
  const windows = Math.min(...comparison.map((score) => score.windows));
  return h("div", { class: "miss" },
    h("h3", {}, "Average miss"),
    h("p", { class: "sub" }, `How far the price ended from each middle, as a part of the price, over the same ${count(windows)} past forecasts. Shorter is better.`),
    h("dl", {}, comparison.map((score) => missRow(score, least, largest))),
    h("div", { class: "miss-axis", "aria-hidden": "true" }, marksFromZero(largest).map((mark) =>
      h("span", { style: left(largest > 0 ? (mark / largest) * LONGEST : 0) }, mark === 0 ? "0" : `${mark}%`))));
}

function directionFigure(comparison) {
  const similar = comparison.find(({ method }) => method === "similar_periods");
  const rate = similar?.directional_accuracy;
  const isKnown = Number.isFinite(rate);
  return h("div", { class: "direction" },
    h("h3", {}, "Direction"),
    isKnown && s("svg", { class: "direction-scale", viewBox: "0 0 100 12", preserveAspectRatio: "none", role: "img", "aria-label": `Right on ${percent(rate * 100, 0)} of test days. A coin would be right on 50%.` },
      s("rect", { class: "direction-all", x: 0, y: 5, width: 100, height: 2 }),
      s("rect", { class: "direction-right", x: 0, y: 0, width: rate * 100, height: 12 }),
      s("rect", { class: "direction-gap", x: COIN * 100 - 0.7, y: 0, width: 1.4, height: 12 }),
      s("rect", { class: "direction-coin", x: COIN * 100 - 0.2, y: 0, width: 0.4, height: 12 })),
    h("p", {}, isKnown
      ? ["Similar periods called up or down correctly on ", h("b", {}, percent(rate * 100, 0)), " of test days. A coin would manage about 50%. "]
      : "The direction of similar periods was not tested on this asset. ",
    "The last price makes no such call."));
}

const CHECKS = {
  validation_windows: ({ value, threshold }) => ["Enough tests", `${count(value)} separate past periods, needs ${count(threshold)}`],
  directional_accuracy: ({ value, threshold }) => ["Direction", `right on ${percent(value * 100, 0)}, needs ${percent(threshold * 100, 0)}`],
  error_vs_no_change: ({ value, threshold }) => ["Size of the miss", `${value.toFixed(2)} times that of the last price, may be ${threshold.toFixed(2)}`],
};

function checkList(checks) {
  const known = checks.filter(({ code }) => CHECKS[code]);
  if (known.length === 0) return null;
  return h("div", { class: "comparison-checks" },
    h("h3", {}, "Checks for similar periods"),
    h("ul", {}, known.map((check) => {
      const [name, text] = CHECKS[check.code](check);
      return h("li", { "data-passed": check.passed },
        h("span", { class: "check-verdict" }, check.passed ? "Passed" : "Failed"), h("span", {}, h("b", {}, name), `: ${text}`));
    })));
}

/** `comparison` and `checks` as in a response of /api/predict. */
export function createComparison(container, { comparison, checks = [] }) {
  const scores = comparison.filter(({ method, mape }) => NAMES[method] && Number.isFinite(mape));
  put(container, scores.length
    ? [missFigure(scores), directionFigure(scores), checkList(checks)]
    : h("p", { class: "sub" }, "There is too little price history to compare the two on past days."));
  return { destroy: () => put(container) };
}
