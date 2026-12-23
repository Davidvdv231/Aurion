// The market: the reader's own assets and a few suggestions, sorted by how much they move.

import { isCancelled } from "../api.js";
import { AssetList } from "../components/asset-list.js";
import { createChoice } from "../components/choice.js";
import { h, put } from "../dom.js";
import { assetKey, recentAssets, watchlist } from "../library.js";
import { loadSuggestions, suggestionsInMemory } from "../market-data.js";
import { assetLink } from "../router.js";

const SUGGESTIONS = 12;
const KINDS = [
  { value: "all", label: "All" },
  { value: "stock", label: "Stocks" },
  { value: "crypto", label: "Crypto" },
];

const typesOf = (kind) => (kind === "all" ? ["stock", "crypto"] : [kind]);

// The choice is kept while the app is open, so Back returns to the same list.
let kind = "all";

/** The first unwatched suggestions of each type, up to SUGGESTIONS together. */
function pick(lists) {
  const watched = new Set(watchlist().map(assetKey));
  const share = Math.floor(SUGGESTIONS / lists.length);
  return lists.flatMap((assets) => assets.filter((asset) => !watched.has(assetKey(asset))).slice(0, share));
}

function head(title, onKind) {
  return h("div", { class: "market-head" },
    title,
    createChoice({ legend: "Show", options: KINDS, value: kind, onChange: onKind }).element);
}

function recentLinks() {
  const assets = recentAssets();
  if (assets.length === 0) return null;
  return h("nav", { class: "recent", "aria-label": "Recently opened" },
    h("span", {}, "Recently opened"),
    h("ul", {}, assets.map((asset) => h("li", {},
      h("a", { href: assetLink(asset.assetType, asset.symbol) }, asset.name ?? asset.symbol)))));
}

/** `marketTitle` is the heading that index.html already shows. */
export function createMarketView(root, route, { marketTitle }) {
  let gone = false;
  let loading = null;
  const watched = new AssetList({ label: "Your watchlist", onWatch: () => removeWatched() });
  const suggested = new AssetList({ label: "Suggested assets", onWatch: () => showWatchlist() });
  const watchedSection = h("section", { class: "wrap market-list", "aria-labelledby": "watchlist-title", "data-testid": "watchlist" });
  const suggestedNote = h("p", { class: "sub" });
  const suggestedSection = h("section", { class: "wrap market-list", "aria-labelledby": "suggested-title", "data-testid": "suggested" },
    h("div", { class: "list-title" }, h("h2", { id: "suggested-title" }, "Suggested"), suggestedNote),
    suggested.element);

  function showWatchlist() {
    const all = watchlist();
    const shown = all.filter((asset) => typesOf(kind).includes(asset.assetType));
    const empty = all.length === 0
      ? "Nothing saved yet. Add an asset with the bookmark at the end of its row."
      : `Nothing saved among ${kind === "crypto" ? "coins" : "stocks"}.`;
    put(watchedSection,
      h("div", { class: "list-title" }, h("h2", { id: "watchlist-title", tabindex: "-1" }, "Your watchlist"),
        shown.length === 0 && h("p", { class: "sub" }, empty)),
      shown.length > 0 && watched.element);
    return watched.show(shown);
  }

  /** The pressed bookmark disappears with its row, so focus moves on to the next one. */
  async function removeWatched() {
    const place = watched.focusedRow();
    suggested.refreshWatched();
    await showWatchlist();
    if (place >= 0 && !watched.focusRow(place)) document.getElementById("watchlist-title")?.focus();
  }

  async function showSuggested() {
    loading?.abort();
    const own = new AbortController();
    loading = own;
    const types = typesOf(kind);
    suggestedNote.textContent = {
      all: "Trending shares and the largest coins.",
      stock: "Trending on Yahoo Finance today.",
      crypto: "The largest coins by value.",
    }[kind];
    const known = types.map(suggestionsInMemory);
    try {
      if (known.every(Boolean)) {
        await suggested.show(pick(known));
        return;
      }
      suggested.expect(SUGGESTIONS);
      const answers = await Promise.allSettled(types.map((type) => loadSuggestions(type, own.signal)));
      if (own.signal.aborted || gone) return;
      const lists = answers.filter((answer) => answer.status === "fulfilled").map((answer) => answer.value);
      if (lists.length === 0) throw answers[0].reason;
      await suggested.show(pick(lists));
    } catch (error) {
      if (!isCancelled(error) && !gone) suggested.fail(error, showSuggested);
    }
  }

  function changeKind(next) {
    kind = next;
    showWatchlist();
    showSuggested();
  }

  put(root,
    h("div", { class: "wrap" }, head(marketTitle, changeKind), recentLinks()),
    watchedSection,
    suggestedSection);

  return {
    title: "Market",
    ready: Promise.all([showWatchlist(), showSuggested()]),
    accepts: () => false,
    destroy() {
      gone = true;
      loading?.abort();
      watched.destroy();
      suggested.destroy();
    },
  };
}
