import type { AssetId } from "@/api/client";
import type { AssetType } from "@/api/types";

const SYMBOL = /^[A-Z0-9^][A-Z0-9.^=_-]{0,19}$/;

/** The same pattern as SYMBOL_PATTERN in backend/models.py. */
export function isSymbol(text: unknown): text is string {
  return typeof text === "string" && SYMBOL.test(text);
}

export function isAssetType(text: unknown): text is AssetType {
  return text === "stock" || text === "crypto";
}

/** One spelling per asset. Coins are quoted in dollars, so "BTC" means "BTC-USD". */
export function canonicalSymbol(assetType: AssetType, text: string): string {
  const symbol = text.trim().toUpperCase();
  return assetType === "crypto" && symbol && !symbol.includes("-") ? `${symbol}-USD` : symbol;
}

/** Yahoo adds a number to some coins: HYPE32196-USD. Links and requests need it, a reader does not. */
export const shownSymbol = (symbol: string): string => symbol.replace(/\d{4,}-USD$/, "-USD");

/** What to call an asset. Without a name of its own it is called by its symbol. */
export const shownName = ({ symbol, name }: { symbol: string; name: string | null }): string =>
  name === null || name === symbol ? shownSymbol(symbol) : name;

/** A symbol as a reader knows it: BTC for BTC-USD. */
export const plainSymbol = (symbol: string): string => shownSymbol(symbol).replace(/-USD$/, "");

export const assetKey = ({ assetType, symbol }: AssetId): string => `${assetType}:${symbol}`;

export const isSameAsset = (first: AssetId, second: AssetId): boolean =>
  first.assetType === second.assetType && first.symbol === second.symbol;
