// One asset in the market list: what it cost, how far it could move, and how often that held.

import { ghost, h, s } from "../dom.js";
import { day, price, shortDay } from "../format.js";
import { describeFailure } from "../failures.js";
import { assetLink, shownSymbol } from "../router.js";
import { assetName, conditionWords, distance, rangeEnds, shortRecord } from "../words.js";
import { createFigureSlot } from "./figure-slot.js";
import { createWatchButton } from "./watch-button.js";

const TARGET = 80;

const spoken = (text) => h("span", { class: "visually-hidden" }, `${text}: `);

/** "$96 to $141", which in a narrow column breaks after "to" and nowhere else. */
function breakable(range) {
  const [from, to] = range.split(" to ");
  return [h("span", { class: "keep" }, `${from} to`), " ", h("span", { class: "keep" }, to)];
}

/** The hold rate as a bar: tall where the range held, short where it did not, a mark at 80. */
function heldBar(held) {
  const share = Math.round(held * 100);
  return s("svg", { class: "held-bar", viewBox: "0 0 100 14", preserveAspectRatio: "none", "aria-hidden": "true", focusable: "false" },
    s("rect", { class: "held-in", x: 0, y: 2, width: share, height: 10 }),
    s("rect", { class: "held-out", x: share, y: 7, width: 100 - share, height: 5 }),
    s("rect", { class: "held-gap", x: TARGET - 0.9, y: 0, width: 1.8, height: 14 }),
    s("rect", { class: "held-mark", x: TARGET - 0.3, y: 0, width: 0.6, height: 14 }));
}

function nameCell(asset, name, detail) {
  return h("div", { class: "cell-name" },
    h("h3", {}, h("a", { href: assetLink(asset.assetType, asset.symbol) }, name)),
    detail && h("p", { class: "sub" }, detail));
}

function rangeCell({ range, currency }) {
  const [low, high] = rangeEnds(range.lower, range.upper, currency);
  return h("div", { class: "cell-range" },
    h("p", { class: "row-range" }, spoken("Range"), breakable(`${low} to ${high}`)),
    h("p", { class: "sub" }, h("span", { class: "keep" }, `on ${day(range.until, range.until)},`), " ",
      breakable(distance(range.lower_pct, range.upper_pct))));
}

function recordCell({ range, conditions }) {
  const { held, verdict } = shortRecord(range);
  return h("div", { class: "cell-record" },
    h("p", {}, held ?? verdict),
    held && heldBar(range.held_last_day),
    h("p", { class: "sub" }, [held && verdict, conditionWords(conditions)].filter(Boolean).join(". ")));
}

/** Returns { element, watch, destroy }. `onWatch` runs after the watchlist changed. */
export function createAssetRow(asset, quote, { onWatch }) {
  const name = assetName(quote);
  const mini = createFigureSlot({
    load: () => import("../figures/mini.js"),
    create: (module, container) => module.createMini(container, quote),
    className: "mini",
    failure: "",
  });
  const watch = createWatchButton({ ...asset, name }, { onChange: onWatch });
  const element = h("li", { class: "row", "data-symbol": quote.symbol },
    nameCell(asset, name, [shownSymbol(quote.symbol), quote.exchange].filter(Boolean).join(", ")),
    h("div", { class: "cell-close" },
      h("p", { class: "measured" }, spoken("Last close"), price(quote.last_close, quote.currency)),
      h("p", { class: "sub" }, quote.stale ? h("b", {}, `Old: ${shortDay(quote.as_of)}`) : shortDay(quote.as_of))),
    h("div", { class: "cell-mini" }, mini.element),
    rangeCell(quote),
    recordCell(quote),
    watch.element);
  return { element, watch, destroy: mini.destroy };
}

/** A row for an asset without an answer. The others are not affected. */
export function createFailedRow(asset, failure, { onWatch, onRetry }) {
  const { title } = describeFailure(failure, asset);
  const watch = createWatchButton(asset, { onChange: onWatch });
  return {
    watch,
    element: h("li", { class: "row row-failed", "data-symbol": asset.symbol },
      nameCell(asset, asset.name ?? shownSymbol(asset.symbol), asset.name && asset.name !== asset.symbol && shownSymbol(asset.symbol)),
      h("p", { class: "cell-failure" }, title),
      failure.retryable && h("button", { class: "button", type: "button", onclick: onRetry }, "Try again"),
      watch.element),
    destroy() {},
  };
}

/** The same row with blocks where the text will come, so nothing moves when it arrives. */
export function createGhostRow() {
  return h("li", { class: "row row-ghost", "aria-hidden": "true" },
    h("div", { class: "cell-name" }, h("p", {}, ghost("9ch")), h("p", { class: "sub" }, ghost("14ch"))),
    h("div", { class: "cell-close" }, h("p", { class: "measured" }, ghost("7ch")), h("p", { class: "sub" }, ghost("10ch"))),
    h("div", { class: "cell-mini" }, h("div", { class: "figure mini" })),
    h("div", { class: "cell-range" }, h("p", { class: "row-range" }, ghost("8ch")), h("p", { class: "sub" }, ghost("22ch"))),
    h("div", { class: "cell-record" }, h("p", {}, ghost("18ch")), h("div", { class: "held-bar" }), h("p", { class: "sub" }, ghost("12ch"))),
    h("span", { class: "button button-icon watch" }));
}
