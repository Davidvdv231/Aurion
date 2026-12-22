// Every forecast day in numbers, for people who prefer them to a figure.

import { h, put } from "../dom.js";
import { currencyName, days, estimate, price, shortDay } from "../format.js";
import { assetName, rangeEnds } from "../words.js";

const RANGES = [
  { name: "50% range", ends: (day) => [day.lower_50, day.upper_50] },
  { name: "80% range", ends: (day) => [day.lower, day.upper], isMain: true },
  { name: "95% range", ends: (day) => [day.lower_95, day.upper_95] },
];

function rangeCell({ ends, isMain }, day, currency) {
  const [low, high] = rangeEnds(...ends(day), currency);
  return h("td", { class: isMain ? "table-main" : null }, `${low} to ${high}`);
}

export function createForecastTable(container, forecast) {
  const { display_currency: currency, engine_used: engine, forecast: ahead } = forecast;
  const isEstimate = engine === "ml";
  const middle = (value) => (isEstimate ? estimate(value, currency) : price(value, currency));
  const title = `${assetName(forecast)}, the next ${days(forecast.horizon_days, forecast.asset_type)} in ${currencyName(currency)}`;
  put(container, h("div", { class: "table-scroll", tabindex: 0, role: "region", "aria-label": title },
    h("table", {},
      h("caption", {}, h("span", {}, `${title}. An 80% range is built to hold on 8 days out of 10.`)),
      h("thead", {}, h("tr", {},
        ["Day", isEstimate ? "Middle" : "Middle, the last price"].map((name) => h("th", { scope: "col" }, name)),
        RANGES.map(({ name, isMain }) => h("th", { scope: "col", class: isMain ? "table-main" : null }, name)))),
      h("tbody", {}, ahead.map((day) => h("tr", {},
        h("th", { scope: "row" }, shortDay(day.date)),
        h("td", {}, middle(day.predicted)),
        RANGES.map((range) => rangeCell(range, day, currency))))))));
  return { destroy: () => put(container) };
}
