// Adds an asset to the watchlist or removes it. The label always says what a press will do.

import { announce } from "../announce.js";
import { h } from "../dom.js";
import { isWatched, toggleWatched } from "../library.js";
import { showMessage } from "../messages.js";
import { shownSymbol } from "../router.js";
import { icon } from "./icons.js";

const NOT_STORED = "This browser does not let Aurion store anything. Your watchlist lasts until you close this page.";
const FULL = "Your watchlist is full. Remove an asset first.";

/**
 * `asset` is { assetType, symbol, name }. Without `withText` it is an icon with a spoken name.
 * Returns { element, refresh() }: the same asset can stand in two lists.
 */
export function createWatchButton(asset, { withText = false, onChange = null } = {}) {
  const symbol = shownSymbol(asset.symbol);
  const name = asset.name && asset.name !== asset.symbol ? `${asset.name} (${symbol})` : symbol;
  const label = h("span", {});
  const element = h("button", { type: "button", class: `button watch${withText ? "" : " button-icon"}` },
    icon("bookmark"), withText && label);

  function show(watched) {
    element.dataset.watched = watched;
    label.textContent = watched ? "Remove from watchlist" : "Add to watchlist";
    if (!withText) {
      element.setAttribute("aria-label", watched ? `Remove ${name} from watchlist` : `Add ${name} to watchlist`);
      element.title = label.textContent;
    }
  }

  element.addEventListener("click", () => {
    const { watched, full, stored } = toggleWatched(asset);
    show(watched);
    if (full) showMessage(FULL);
    else if (!stored) showMessage(NOT_STORED);
    else announce(watched ? `${name} added to your watchlist.` : `${name} removed from your watchlist.`);
    if (!full) onChange?.(watched);
  });
  show(isWatched(asset));
  return { element, refresh: () => show(isWatched(asset)) };
}
