// The market: the reader's own assets and a few suggestions, sorted by how much they move.

import { announce } from "../announce.js";
import { isCancelled } from "../api.js";
import { AssetList } from "../components/asset-list.js";
import { createChoice } from "../components/choice.js";
import { h, put } from "../dom.js";
import { assetKey, recentAssets, watchlist } from "../library.js";
import { loadSuggestions, suggestionsInMemory } from "../market-data.js";
import { assetLink, shownSymbol } from "../router.js";

const SUGGESTIONS = 12;
const KINDS = [
  { value: "all", label: "All" },
  { value: "stock", label: "Stocks" },
  { value: "crypto", label: "Crypto" },
];

const SPOKEN = { all: "All assets", stock: "Stocks", crypto: "Coins" };
/** Short enough for one line on a phone, next to the heading. */
const SOURCES = { all: "Trending shares, largest coins.", stock: "Trending on Yahoo Finance today.", crypto: "The largest coins by value." };
const LEFT_OUT = "Coins tied to a currency, such as Tether, are left out. Search still finds them.";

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
      h("a", { href: assetLink(asset.assetType, asset.symbol) }, asset.name ?? shownSymbol(asset.symbol))))));
}

/** `marketTitle` is the heading that index.html already shows. */
export function createMarketView(root, route, { marketTitle }) {
  let gone = false;
  let loading = null;
  const watchedTitle = h("h2", { id: "watchlist-title", tabindex: "-1" }, "Your watchlist");
  const suggestedTitle = h("h2", { id: "suggested-title", tabindex: "-1" }, "Suggested");
  const watched = new AssetList({ label: "Your watchlist", title: watchedTitle, onWatch: () => removeWatched() });
  const suggested = new AssetList({ label: "Suggested assets", title: suggestedTitle, onWatch: () => showWatchlist() });
  const watchedSection = h("section", { class: "wrap market-list", "aria-labelledby": "watchlist-title", "data-testid": "watchlist" });
  const suggestedNote = h("p", { class: "sub" });
  const leftOut = h("p", { class: "sub list-foot" }, LEFT_OUT);
  const suggestedSection = h("section", { class: "wrap market-list", "aria-labelledby": "suggested-title", "data-testid": "suggested" },
    h("div", { class: "list-title" }, suggestedTitle, suggestedNote),
    suggested.element,
    leftOut);

  /** Resolves to true once its rows are there, like the function for the suggestions. */
  function showWatchlist() {
    const all = watchlist();
    const shown = all.filter((asset) => typesOf(kind).includes(asset.assetType));
    watchedSection.hidden = all.length === 0;
    put(watchedSection,
      h("div", { class: "list-title" }, watchedTitle,
        shown.length === 0 && h("p", { class: "sub" }, `Nothing saved among ${kind === "crypto" ? "coins" : "stocks"}.`)),
      shown.length > 0 && watched.element);
    return watched.show(shown);
  }

  /** The pressed bookmark disappears with its row, so focus moves on to the next one. */
  async function removeWatched() {
    const place = watched.focusedRow();
    suggested.refreshWatched();
    await showWatchlist();
    if (place >= 0 && !watched.focusRow(place)) (watchedSection.hidden ? suggestedTitle : watchedTitle).focus();
  }

  async function showSuggested() {
    loading?.abort();
    const own = new AbortController();
    loading = own;
    const types = typesOf(kind);
    suggestedNote.textContent = SOURCES[kind];
    leftOut.hidden = kind === "stock";
    const known = types.map(suggestionsInMemory);
    try {
      if (known.every(Boolean)) {
        return await suggested.show(pick(known));
      }
      suggested.expect(SUGGESTIONS);
      const answers = await Promise.allSettled(types.map((type) => loadSuggestions(type, own.signal)));
      if (own.signal.aborted || gone) return false;
      const lists = answers.filter((answer) => answer.status === "fulfilled").map((answer) => answer.value);
      if (lists.length === 0) throw answers[0].reason;
      return await suggested.show(pick(lists));
    } catch (error) {
      if (!isCancelled(error) && !gone) {
        leftOut.hidden = true;
        suggested.fail(error, showSuggested);
      }
      return false;
    }
  }

  async function changeKind(next) {
    kind = next;
    const cameThrough = await Promise.all([showWatchlist(), showSuggested()]);
    // A list that failed has said so itself.
    if (gone || kind !== next || !cameThrough.every(Boolean)) return;
    const saved = watched.count > 0 ? `${watched.count} on your watchlist, ` : "";
    announce(`${SPOKEN[kind]}: ${saved}${suggested.count} suggested.`);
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
