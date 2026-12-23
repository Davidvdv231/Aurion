// The top of the asset view: the statement, its record, and the settings it was made with.

import { announce } from "../announce.js";
import { createChoice } from "../components/choice.js";
import { createFigureSlot } from "../components/figure-slot.js";
import { symbol } from "../components/icons.js";
import { ghost, ghostText, h, put } from "../dom.js";
import { currencyName, sentence } from "../format.js";
import { showMessage } from "../messages.js";
import { CURRENCIES, DAYS_AHEAD, NATIVE } from "../router.js";
import { midpointWords, odds, record, statement } from "../words.js";

const COPIED_FOR = 2500;
const NO_COPY = "The link could not be copied. Copy it from the address bar.";

// Sentences of the usual length. They hold the room for the real ones.
const USUAL_ODDS = "Built to hold 8 times in 10. It runs from 00.0% below to 00.0% above the last close.";
const USUAL_RECORD = {
  title: "In tests, the price ended inside 00 times in 100",
  detail: "The range is built for 80. Counting every day on the way there, the price was inside on 00 of 100. The difference from 80 can be luck.",
  basis: "000 past forecasts, but they overlap: only 00 fit side by side.",
};

const working = (text) => h("span", { class: "working-line" }, symbol("working"), text);

/** The headline and the line under it. */
export function createStatement() {
  const headline = h("h2", { class: "statement", "data-testid": "statement" });
  const note = h("p", { class: "statement-note roomy", "data-room": USUAL_ODDS, "data-testid": "statement-note" });
  const element = h("div", { class: "statement-block" }, headline, note);
  return {
    element,
    wait(text) {
      put(headline, h("span", { class: "visually-hidden" }, "The range is on its way"), h("span", { class: "line" }, ghost("88%")), h("span", { class: "line" }, ghost("52%")));
      put(note, working(text));
    },
    /** Say what is happening while the earlier answer stays in place. */
    updating(text) {
      element.dataset.state = "updating";
      put(note, working(text));
    },
    show(forecast) {
      delete element.dataset.state;
      const { low, high, date } = statement(forecast);
      // Prices and the date never break in the middle.
      put(headline,
        h("span", { class: "line" }, h("span", { class: "keep" }, `Between ${low}`), " ", h("span", { class: "keep" }, `and ${high}`)), " ",
        h("span", { class: "line keep" }, `on ${date}`));
      put(note, h("span", {}, odds(forecast)));
    },
  };
}

/** How often the price ended inside such a range, in words and as a tally. */
export function createRecord() {
  const title = h("h2", { class: "record-title" });
  const detail = h("p", { class: "record-detail" });
  const basis = h("p", { class: "sub" });
  const place = h("div", { class: "record-tally" });
  const element = h("div", { class: "record", "data-testid": "record" }, title, place, detail, basis);
  let tally = null;

  function drawTally(count) {
    if (tally) {
      tally.use((figure) => figure.update(count));
      return;
    }
    tally = createFigureSlot({
      load: () => import("../figures/tally.js"),
      create: (module, container) => module.createTally(container, count),
      className: "tally-place",
      failure: "",
    });
    put(place, tally.element);
  }

  return {
    element,
    wait() {
      element.dataset.state = "waiting";
      put(title, ghostText(USUAL_RECORD.title));
      put(detail, ghostText(USUAL_RECORD.detail));
      put(basis, ghostText(USUAL_RECORD.basis));
    },
    show(evaluation) {
      delete element.dataset.state;
      const words = record(evaluation);
      title.textContent = words.title;
      detail.textContent = words.detail;
      basis.textContent = words.basis ?? "";
      place.hidden = words.held === null;
      if (words.held !== null) drawTally(words);
    },
    destroy: () => tally?.destroy(),
  };
}

function currencyOptions(native) {
  const traded = native ? `As traded, ${currencyName(native)}` : "As traded";
  return [h("option", { value: NATIVE }, traded),
    ...CURRENCIES.filter((code) => code !== native).map((code) => h("option", { value: code }, sentence(currencyName(code))))];
}

async function copyLink(button) {
  try {
    await navigator.clipboard.writeText(window.location.href);
  } catch {
    showMessage(NO_COPY);
    return;
  }
  button.textContent = "Link copied";
  announce("Link copied.");
  setTimeout(() => { button.textContent = "Copy link"; }, COPIED_FOR);
}

/** Days ahead. It decides the date in the headline, so it sits above it. */
export function createDaysChoice(route, onChange) {
  return createChoice({
    legend: route.assetType === "crypto" ? "Days ahead" : "Trading days ahead",
    options: DAYS_AHEAD.map((number) => ({ value: number, label: String(number) })),
    value: route.days,
    onChange: (value) => onChange({ days: Number(value) }),
  });
}

/** Midpoint, currency, refresh and link. `onChange` gets the settings that changed. */
export function createSettings(route, { onChange, onRefresh }) {
  const midpoint = createChoice({
    legend: "Middle of the range",
    options: [{ value: "last", label: "Last price" }, { value: "similar", label: "Similar periods" }],
    value: route.midpoint,
    onChange: (value) => onChange({ midpoint: value }),
  });
  const select = h("select", { id: "currency", onchange: (event) => onChange({ currency: event.target.value }) }, currencyOptions(null));
  const help = h("p", { class: "settings-help sub", "data-testid": "settings-help" });
  const share = h("button", { class: "button button-quiet", type: "button", onclick: () => copyLink(share) }, "Copy link");
  const refresh = h("button", { class: "button button-quiet", type: "button", onclick: () => refresh.ariaDisabled === "true" || onRefresh() }, "Refresh");
  select.value = route.currency;
  return {
    element: h("div", { class: "settings" },
      midpoint.element,
      h("div", { class: "field" }, h("label", { for: "currency" }, "Prices in"), h("div", { class: "select" }, select)),
      h("div", { class: "settings-actions" }, refresh, share),
      help),
    set(next) {
      midpoint.set(next.midpoint);
      select.value = next.currency;
    },
    updating(text) {
      put(help, symbol("working"), text);
    },
    busy(isBusy) {
      // Really disabling it would throw keyboard focus back to the top of the page.
      refresh.ariaDisabled = String(isBusy);
    },
    show(forecast, wanted) {
      put(select, currencyOptions(forecast.native_currency));
      select.value = wanted.currency === forecast.native_currency ? NATIVE : wanted.currency;
      const converted = forecast.display_currency !== forecast.native_currency
        && " One exchange rate is used for every day, so the range covers the asset and not the exchange rate.";
      put(help, midpointWords(forecast), converted);
    },
  };
}
