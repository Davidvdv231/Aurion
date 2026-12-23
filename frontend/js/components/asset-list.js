// A list of market rows: placeholders first, then the rows from widest to narrowest range.

import { announce } from "../announce.js";
import { isCancelled } from "../api.js";
import { h, put } from "../dom.js";
import { mayUseSavedCopy } from "../failures.js";
import { moment } from "../format.js";
import { forgetResult, loadResults, resultsInMemory, savedResults } from "../market-data.js";
import { createAssetRow, createFailedRow, createGhostRow } from "./asset-row.js";
import { createFailure } from "./failure.js";

const SLOW_AFTER = 5000;
const COLUMNS = ["Asset", "Last close", "60 days, then the range", "Range in 30 trading days", "Record in tests"];

const width = ({ quote }) => (quote ? quote.range.upper_pct - quote.range.lower_pct : -1);

/** Widest range first and failures last. Gains and losses play no part. */
export function byMovement(pairs) {
  return [...pairs].sort((first, second) => width(second.result) - width(first.result));
}

export class AssetList {
  #rows = [];
  #failure = null;
  #request = null;
  #slow;
  #onWatch;
  #list = h("ol", { class: "rows" });
  #note = h("div", { class: "list-note" });

  constructor({ label, onWatch }) {
    this.#onWatch = onWatch;
    this.element = h("div", { class: "asset-list" },
      this.#note,
      h("div", { class: "row row-head", "aria-hidden": "true" }, COLUMNS.map((column) => h("span", {}, column))),
      this.#list);
    this.#list.setAttribute("aria-label", label);
  }

  /** Placeholders for rows whose assets are not known yet. */
  expect(count) {
    this.#clear();
    this.#list.setAttribute("aria-busy", "true");
    put(this.#list, Array.from({ length: count }, createGhostRow));
  }

  /** Show `assets`, from memory when possible. Resolves once the rows are there. */
  async show(assets) {
    const known = resultsInMemory(assets);
    if (known) {
      this.#fill(assets, known);
      return;
    }
    this.expect(assets.length);
    this.#request = new AbortController();
    this.#slow = setTimeout(() => this.#say("Still collecting prices. The first time this can take a while."), SLOW_AFTER);
    try {
      this.#fill(assets, await loadResults(assets, this.#request.signal));
    } catch (error) {
      if (!isCancelled(error)) this.fail(error, () => this.show(assets), assets);
    } finally {
      clearTimeout(this.#slow);
    }
  }

  /** Say what failed, above whatever rows were saved earlier. */
  fail(error, retry, assets = null) {
    this.#clear();
    const saved = mayUseSavedCopy(error) ? savedResults(assets) : [];
    const oldest = saved.map((row) => row.madeAt).sort()[0];
    this.#failure = createFailure(error, {
      retry,
      note: oldest && `These rows were saved on ${moment(oldest)}.`,
    });
    put(this.#note, this.#failure.element);
    this.#draw(saved.map(({ quote }) => ({
      asset: { assetType: quote.asset_type, symbol: quote.requested_symbol, name: quote.name },
      result: { quote },
    })));
    announce(this.#failure.title);
  }

  /** Bring the bookmarks in line with the watchlist after it changed elsewhere. */
  refreshWatched() {
    this.#rows.forEach((row) => row.watch.refresh());
  }

  /** The place in the list of the bookmark that has focus, or -1. */
  focusedRow() {
    return this.#rows.findIndex((row) => row.watch.element === document.activeElement);
  }

  /** Put focus on the bookmark in this place, or the last one. False when there is no row. */
  focusRow(index) {
    const row = this.#rows[Math.min(index, this.#rows.length - 1)];
    row?.watch.element.focus();
    return Boolean(row);
  }

  destroy() {
    this.#clear();
  }

  #say(text) {
    put(this.#note, h("p", { class: "sub" }, text));
    announce(text);
  }

  #clear() {
    this.#request?.abort();
    clearTimeout(this.#slow);
    this.#failure?.stop();
    this.#failure = null;
    this.#rows.forEach((row) => row.destroy());
    this.#rows = [];
    this.#list.removeAttribute("aria-busy");
    put(this.#note);
    put(this.#list);
  }

  #fill(assets, results) {
    this.#clear();
    this.#draw(assets.map((asset, index) => ({ asset, result: results[index] })));
  }

  #draw(pairs) {
    this.element.classList.toggle("asset-list-empty", pairs.length === 0);
    this.#rows = byMovement(pairs).map(({ asset, result }) => (result.quote
      ? createAssetRow(asset, result.quote, { onWatch: this.#onWatch })
      : createFailedRow(asset, result.failure, {
        onWatch: this.#onWatch,
        onRetry: () => {
          forgetResult(asset);
          this.show(pairs.map((pair) => pair.asset));
        },
      })));
    put(this.#list, this.#rows.map((row) => row.element));
  }
}
