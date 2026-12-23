// Which asset someone means by what they typed. The same rules as frontend/js/matching.js.

import type { AssetId } from "@/api/client";
import type { AssetType, TickerItem } from "@/api/types";
import { canonicalSymbol, isSymbol, shownSymbol } from "@/utils/symbols";

export interface Asset extends AssetId {
  name: string | null;
}

const LOOKS_LIKE_SYMBOL = /^[A-Z0-9.^=_-]+$/;

/** One list from the matches among stocks and among coins, best first. */
export function mergeMatches(...lists: readonly TickerItem[][]): TickerItem[] {
  return lists.flat().sort((first, second) => (second.score ?? 0) - (first.score ?? 0));
}

export const toAsset = (item: TickerItem): Asset => ({
  assetType: item.asset_type,
  symbol: item.symbol,
  name: item.name === item.symbol ? null : item.name,
});

/** "UNI", "UNI-USD" and "UNI7083-USD" are all Uniswap. */
function isExact(item: TickerItem, text: string): boolean {
  if (item.symbol === text) return true;
  return item.asset_type === "crypto" && [text, `${text}-USD`].includes(shownSymbol(item.symbol));
}

/** "ing" names "ING Groep", but "f" does not name "Ferrari". */
function startsName(item: TickerItem, text: string): boolean {
  const [name, wanted] = [item.name.toUpperCase(), text.toUpperCase()];
  return name === wanted || name.startsWith(`${wanted} `);
}

/**
 * The asset to open when someone submits without picking from the list, or null when the text
 * cannot be a symbol. Another company is never opened just because it looks similar.
 */
export function resolveText(typed: string, matches: readonly TickerItem[]): Asset | null {
  const text = typed.trim();
  const symbol = text.toUpperCase();
  const exact = matches.find((item) => isExact(item, symbol));
  if (exact) return toAsset(exact);
  // Capitals, digits or an exchange ending say that a symbol was meant, listed here or not.
  const named = LOOKS_LIKE_SYMBOL.test(text) ? undefined : matches.find((item) => startsName(item, text));
  if (named) return toAsset(named);
  return isSymbol(symbol) ? { assetType: "stock", symbol, name: null } : null;
}

const ASSET_TYPES: readonly AssetType[] = ["stock", "crypto"];

/** Ways to open the typed text itself when the list does not hold it. */
export function typedChoices(typed: string, matches: readonly TickerItem[]): Asset[] {
  const symbol = typed.trim().toUpperCase();
  if (!isSymbol(symbol)) return [];
  const isListed = (assetType: AssetType) =>
    matches.some((item) => item.asset_type === assetType && isExact(item, symbol));
  return ASSET_TYPES.filter((assetType) => !isListed(assetType))
    .map((assetType) => ({ assetType, symbol: canonicalSymbol(assetType, symbol), name: null }))
    .filter((asset) => isSymbol(asset.symbol));
}
