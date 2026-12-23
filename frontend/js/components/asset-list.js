// A list of market rows: placeholders first, then the rows from widest to narrowest range.

import { announce } from "../announce.js";
import { isCancelled } from "../api.js";
import { h, put } from "../dom.js";
import { mayUseSavedCopy } from "../failures.js";
import { assetKey } from "../library.js";
import { forgetResult, loadResults, resultsInMemory, savedResults } from "../market-data.js";
import { savedRowsNote } from "../words.js";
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
  #title;
  #failure = null;
  #request = null;
  #slow;
  #onWatch;
  #list = h("ol", { class: "rows" });
  #note = h("div", { class: "list-note" });

  /** `title` is the heading above the list. It takes focus when the focused button disappears. */
  constructor({ label, title, onWatch }) {
    this.#title = title;
    this.#onWatch = onWatch;
    this.element = h("div", { class: "asset-list" },
      this.#note,
      h("div", { class: "row row-head", "aria-hidden": "true" }, COLUMNS.map((column) => h("span", {}, column))),
      this.#list);
    this.#list.setAttribute("aria-label", label);
  }

  /** How many assets it shows. */
  get count() {
    return this.#rows.length;
  }

  /** Placeholders for rows whose assets are not known yet. */
  expect(count) {
    this.#clear();
    this.#list.setAttribute("aria-busy", "true");
    put(this.#list, Array.from({ length: count }, createGhostRow));
  }

  /** Show `assets`, from memory when possible. Resolves to true once the rows are there, and to false if they did not come. */
  async show(assets) {
    const known = resultsInMemory(assets);
    if (known) {
      this.#fill(assets, known);
      return true;
    }
    this.expect(assets.length);
    this.#request = new AbortController();
    const slow = setTimeout(() => this.#say("Still collecting prices. The first time this can take a while."), SLOW_AFTER);
    this.#slow = slow;
    try {
      this.#fill(assets, await loadResults(assets, this.#request.signal));
      return true;
    } catch (error) {
      if (!isCancelled(error)) this.fail(error, () => this.show(assets), assets);
      return false;
    } finally {
      // Not `#slow`: after a cancelled request that is already the timer of the next one.
      clearTimeout(slow);
    }
  }

  /** Say what failed, above whatever rows were saved earlier. `retry` resolves to true when the rows came. */
  fail(error, retry, assets = null) {
    this.#clear();
    const saved = mayUseSavedCopy(error) ? savedResults(assets) : [];
    const old = saved.filter(({ isNew }) => !isNew).map(({ madeAt }) => madeAt);
    this.#failure = createFailure(error, {
      retry: () => this.#retry(retry),
      note: savedRowsNote(old, saved.length),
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

  /** The pressed button disappears at once, so focus waits at the heading for what comes of it. */
  async #retry(ask) {
    if (this.element.contains(document.activeElement)) this.#title.focus({ preventScroll: true });
    if (await ask()) announce(this.count === 1 ? "One asset is shown." : `${this.count} assets are shown.`);
    else this.#moveFocus(this.#failure?.element.querySelector("button:enabled"));
  }

  async #retryRow(asset, assets) {
    this.#title.focus({ preventScroll: true });
    forgetResult(asset);
    if (!await this.show(assets)) {
      this.#moveFocus(this.#failure?.element.querySelector("button:enabled"));
      return;
    }
    const { element } = this.#rows.find((row) => row.key === assetKey(asset));
    this.#moveFocus(element.querySelector(".button:not(.watch)") ?? element.querySelector("a"));
  }

  /** From the heading to `element`, unless the reader has moved on in the meantime. */
  #moveFocus(element) {
    if (document.activeElement === this.#title) element?.focus({ preventScroll: true });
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
    const onRetry = (asset) => this.#retryRow(asset, pairs.map((pair) => pair.asset));
    this.#rows = byMovement(pairs).map(({ asset, result }) => ({
      key: assetKey(asset),
      ...(result.quote
        ? createAssetRow(asset, result.quote, { onWatch: this.#onWatch })
        : createFailedRow(asset, result.failure, { onWatch: this.#onWatch, onRetry: () => onRetry(asset) })),
    }));
    put(this.#list, this.#rows.map((row) => row.element));
  }
}
