// Every forecast day in numbers, for people who prefer them to a figure.

import { h, put } from "../dom.js";
import { currencyName, days, estimate, price, shortDay } from "../format.js";
import { assetName, rangeEnds } from "../words.js";

const RANGES = {
  50: { name: "50% range", ends: (day) => [day.lower_50, day.upper_50] },
  80: { name: "80% range", ends: (day) => [day.lower, day.upper], isMain: true },
  95: { name: "95% range", ends: (day) => [day.lower_95, day.upper_95] },
};
const IN_ORDER = [RANGES[50], RANGES[80], RANGES[95]];
/** On a narrow screen only the first range is in view, so the main one comes first. */
const MAIN_FIRST = [RANGES[80], RANGES[50], RANGES[95]];
const NARROW = "(max-width: 640px)";

function rangeCell({ ends, isMain }, day, currency) {
  const [low, high] = rangeEnds(...ends(day), currency);
  return h("td", { class: isMain ? "table-main" : null }, `${low} to ${high}`);
}

function createTable(forecast, title, ranges) {
  const { display_currency: currency, engine_used: engine, forecast: ahead, stats } = forecast;
  // The last price is the same on every day, so it is said once and gets no column.
  const hasMiddle = engine === "ml";
  const middle = hasMiddle ? "" : ` The middle is the last price, ${price(stats.last_close, currency)}, on every day.`;
  return h("table", {},
    h("caption", {}, h("span", {}, `${title}.${middle} An 80% range is built to hold 8 times in 10.`)),
    h("thead", {}, h("tr", {},
      ["Day", hasMiddle && "Middle"].filter(Boolean).map((name) => h("th", { scope: "col" }, name)),
      ranges.map(({ name, isMain }) => h("th", { scope: "col", class: isMain ? "table-main" : null }, name)))),
    h("tbody", {}, ahead.map((day) => h("tr", {},
      h("th", { scope: "row" }, shortDay(day.date)),
      hasMiddle && h("td", {}, estimate(day.predicted, currency)),
      ranges.map((range) => rangeCell(range, day, currency))))));
}

export function createForecastTable(container, forecast) {
  const title = `${assetName(forecast)}, the next ${days(forecast.horizon_days, forecast.asset_type)} in ${currencyName(forecast.display_currency)}`;
  const scroll = h("div", { class: "table-scroll", tabindex: 0, role: "region", "aria-label": title });
  const narrow = window.matchMedia(NARROW);
  const draw = () => put(scroll, createTable(forecast, title, narrow.matches ? MAIN_FIRST : IN_ORDER));
  draw();
  narrow.addEventListener("change", draw);
  put(container, scroll);
  return {
    destroy() {
      narrow.removeEventListener("change", draw);
      put(container);
    },
  };
}
