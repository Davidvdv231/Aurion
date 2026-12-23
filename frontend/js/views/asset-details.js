// Everything below the headline: the figure, what set the width, the tests, similar periods, the
// comparison of midpoints, the table, and the sources.

import { announce } from "../announce.js";
import { createChoice } from "../components/choice.js";
import { createFigureSlot } from "../components/figure-slot.js";
import { h, put } from "../dom.js";
import { days, share, shortDay } from "../format.js";
import { createPastTestsSection } from "./asset-tests.js";
import { createSources } from "./asset-sources.js";

const SPANS = [{ value: "close", label: "Close-up" }, { value: "half", label: "6 months" }, { value: "all", label: "All" }];
const PLATE_FAILURE = "The figure could not be drawn. The forecast itself is not affected: every day is in the table below.";
const NO_HISTORY = "There is no price history to draw this forecast with. Every day is in the table below.";

/** One block of the page: what it says on the left, what it shows on the right. */
function part(id, title, texts, ...shown) {
  return h("section", { class: "wrap part", "aria-labelledby": id },
    h("div", { class: "part-say" }, h("h2", { id }, title), texts),
    h("div", { class: "part-show" }, ...shown));
}

/** A figure without a way to update itself: drawn again for every forecast. */
function createRedrawn(load, create, className, options = {}) {
  const place = h("div", { class: `${className}-place` });
  let slot = null;
  return {
    place,
    show(forecast) {
      slot?.destroy();
      slot = createFigureSlot({ load, create: (module, container) => create(module, container, forecast), className, ...options });
      put(place, slot.element);
    },
    destroy: () => slot?.destroy(),
  };
}

function caption(number, assetType) {
  return `Daily closes, then ${days(number, assetType)} of forecast. Each day holds the same amount of ink, so further out it spreads thinner.`;
}

function legend(held) {
  const isTested = Number.isFinite(held);
  const edge = isTested
    ? `Edge of the range, inked for ${share(held)} of its length: the share of test days on which it held`
    : "Edge of the range, thin because it has not been tested";
  return [
    h("li", {}, h("span", { class: "key key-line" }), "Daily closing prices"),
    h("li", {}, h("span", { class: "key key-tone" }), "The stronger the ink, the more likely a price is on that day"),
    h("li", {}, h("span", { class: isTested ? "key key-edge" : "key key-untested" }), edge),
  ];
}

function createPlateSection({ onFailure }) {
  const says = h("figcaption", { id: "plate-caption" });
  const keys = h("ul", { class: "legend" });
  const place = h("div", { class: "plate-place" });
  let span = "close";
  let slot = null;
  const spans = createChoice({
    legend: "History shown", options: SPANS, value: span, small: true,
    onChange(value) {
      span = value;
      slot?.use((plate) => plate.setSpan(value));
    },
  });

  function draw(forecast) {
    slot = createFigureSlot({
      load: () => import("../figures/plate.js"),
      create: (module, container) => module.createPlate(container, forecast, { span, animate: true }),
      className: "plate",
      failure: PLATE_FAILURE,
      onFailure,
    });
    put(place, slot.element);
  }

  return {
    element: h("figure", { class: "surface", "aria-labelledby": "plate-caption", id: "chart", "data-testid": "plate" },
      h("div", { class: "wrap surface-bar" }, says, spans.element),
      place,
      h("div", { class: "wrap" }, keys)),
    show(forecast) {
      says.textContent = caption(forecast.horizon_days, forecast.asset_type);
      put(keys, legend(forecast.evaluation.range_held));
      if (forecast.history.length === 0) {
        slot?.destroy();
        slot = null;
        put(place, h("p", { class: "figure-failure", "data-testid": "figure-failure" }, NO_HISTORY));
      } else if (slot) {
        slot.use((plate) => plate.update(forecast, { animate: true }));
      } else {
        draw(forecast);
      }
    },
    overlay: (period) => slot?.use((plate) => plate.overlay(period)),
    destroy: () => slot?.destroy(),
  };
}

/** Focus moves along, so the keyboard can read the chart next. */
function showChart() {
  const chart = document.getElementById("chart");
  chart.scrollIntoView({ block: "start" });
  chart.querySelector(".plate-stage")?.focus({ preventScroll: true });
}

function createSimilarSection(plate) {
  const picked = h("p", { class: "picked", hidden: true });
  const use = h("p", {});

  function onPick(period) {
    plate.overlay(period);
    picked.hidden = !period;
    if (!period) return;
    const text = `The stretch that ended on ${shortDay(period.end)} is drawn on the chart in blue.`;
    put(picked, `${text} `, h("button", {
      class: "button", type: "button",
      onclick: showChart,
    }, "Show the chart"));
    announce(text);
  }

  const figure = createRedrawn(
    () => import("../figures/similar.js"),
    (module, container, { explanation, asset_type: assetType }) =>
      module.createSimilar(container, { similar: explanation.similar, assetType, onPick }),
    "similar",
  );
  const element = part("similar-title", "Similar periods", [
    h("p", {}, "The stretches of this asset's own past that looked most like now, and what came after them. Pick one to lay it over the chart."),
    use,
  ], figure.place, picked);
  return {
    element,
    show(forecast) {
      const { similar } = forecast.explanation;
      onPick(null);
      element.hidden = !similar;
      if (!similar) return;
      use.textContent = `In tests they did no better than periods picked at random. ${forecast.engine_used === "ml" ? "You asked for them, so they set the middle of this range." : "They play no part in this range."}`;
      figure.show(forecast);
    },
    destroy: figure.destroy,
  };
}

function createComparisonSection() {
  const figure = createRedrawn(
    () => import("../figures/compare.js"),
    (module, container, { comparison, checks }) => module.createComparison(container, { comparison, checks }),
    "comparison",
  );
  const element = part("comparison-title", "Which middle missed by less", [
    h("p", {}, "Both were tried on the same past days of this asset. The checks decide whether similar periods may be used when you ask for them."),
    h("p", {}, "Across 48 assets, similar periods missed by 2.1% more than the last price, and pointed the right way about half of the time."),
  ], figure.place);
  return {
    element,
    show(forecast) {
      element.hidden = forecast.comparison.length === 0;
      if (!element.hidden) figure.show(forecast);
    },
    destroy: figure.destroy,
  };
}

function createTableSection() {
  const figure = createRedrawn(
    () => import("../figures/table.js"),
    (module, container, forecast) => module.createForecastTable(container, forecast),
    "table",
  );
  const summary = h("summary", {}, "Every day as a table");
  const details = h("details", { class: "table-details", "data-testid": "table" }, summary, figure.place);
  return { element: h("section", { class: "wrap table-part" }, details), details, show: figure.show, destroy: figure.destroy };
}

/** Returns { chart, parts, show(forecast), destroy() }. The settings stand between the chart and the parts. */
export function createDetails() {
  const table = createTableSection();
  const plate = createPlateSection({ onFailure: () => { table.details.open = true; } });
  const drivers = createRedrawn(
    () => import("../figures/drivers.js"),
    (module, container, { explanation, conditions, asset_type: assetType }) =>
      module.createDrivers(container, { drivers: explanation.drivers, conditions, assetType }),
    "drivers",
  );
  const pastTests = createPastTestsSection();
  const similar = createSimilarSection(plate);
  const comparison = createComparisonSection();
  const sources = createSources();
  const all = [plate, table, drivers, pastTests, similar, comparison, sources];

  const parts = [
    table.element,
    part("drivers-title", "What sets the width", [
      h("p", {}, "How much the price has moved lately, how much it usually moves, and for shares whether it has just fallen. Nothing else."),
    ], drivers.place),
    part("tests-title", "Every past test", [
      h("p", {}, "The same range was drawn from every past day with enough history before it, and compared with what happened next."),
      h("p", {}, "Misses come together: one wild stretch breaks many ranges at once. The hold rate alone does not show that."),
    ], pastTests.place),
    similar.element,
    comparison.element,
    sources.element,
  ];

  return {
    chart: plate.element,
    parts,
    show: (forecast) => all.forEach((item) => item.show(forecast)),
    destroy: () => all.forEach((item) => item.destroy?.()),
  };
}

/** The figure's place, at its real size, while the first forecast is on its way. */
export function createPlateGhost(route) {
  return h("figure", { class: "surface" },
    h("div", { class: "wrap surface-bar" },
      h("figcaption", {}, caption(route.days, route.assetType)),
      h("div", { class: "spans-ghost" })),
    h("div", { class: "plate-place" }),
    h("div", { class: "wrap" }, h("ul", { class: "legend" }, legend(null))));
}
