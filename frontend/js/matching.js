// Which asset someone means by what they typed. Pure functions.

import { canonicalSymbol, isSymbol, shownSymbol } from "./router.js";

const LOOKS_LIKE_SYMBOL = /^[A-Z0-9.^=_-]+$/;

/** One list from the matches among stocks and among coins, best first. */
export function mergeMatches(...lists) {
  return lists.flat().sort((first, second) => (second.score ?? 0) - (first.score ?? 0));
}

/** A match or a suggestion of the API as the app names assets. */
export const toAsset = (item) => ({ assetType: item.asset_type, symbol: item.symbol, name: item.name });

/** "UNI", "UNI-USD" and "UNI7083-USD" are all Uniswap. */
function isExact(item, text) {
  if (item.symbol === text) return true;
  return item.asset_type === "crypto" && [text, `${text}-USD`].includes(shownSymbol(item.symbol));
}

/** "ing" names "ING Groep", but "f" does not name "Ferrari". */
function startsName(item, text) {
  const [name, wanted] = [item.name.toUpperCase(), text.toUpperCase()];
  return name === wanted || name.startsWith(`${wanted} `);
}

/**
 * The asset to open when someone presses Enter without picking from the list, or null when the
 * text cannot be a symbol. Another company is never opened just because it looks similar.
 */
export function resolveText(typed, matches) {
  const text = typed.trim();
  const symbol = text.toUpperCase();
  const exact = matches.find((item) => isExact(item, symbol));
  if (exact) return toAsset(exact);
  // Capitals, digits or an exchange ending say that a symbol was meant, listed here or not.
  const named = LOOKS_LIKE_SYMBOL.test(text) ? null : matches.find((item) => startsName(item, text));
  if (named) return toAsset(named);
  return isSymbol(symbol) ? { assetType: "stock", symbol, name: null } : null;
}

/** Ways to open the typed text itself when the list does not hold it. */
export function typedChoices(typed, matches) {
  const symbol = typed.trim().toUpperCase();
  if (!isSymbol(symbol)) return [];
  const listed = (assetType) => matches.some((item) => item.asset_type === assetType && isExact(item, symbol));
  return ["stock", "crypto"]
    .filter((assetType) => !listed(assetType))
    .map((assetType) => ({ assetType, symbol: canonicalSymbol(assetType, symbol), name: null }))
    .filter((asset) => isSymbol(asset.symbol));
}
