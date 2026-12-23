import type { AssetType } from "@/api/types";
import { isAssetType, isSameAsset, isSymbol } from "@/utils/symbols";

export interface WatchlistItem {
  symbol: string;
  name: string;
  assetType: AssetType;
  addedAt: string;
}

/** Written by every version of the app so far, so the key and the shape stay as they are. */
export const WATCHLIST_KEY = "watchlist-v1";
export const MAX_WATCHED = 100;

function isItem(value: unknown): value is WatchlistItem {
  if (typeof value !== "object" || value === null) return false;
  const { symbol, name, assetType, addedAt } = value as Record<string, unknown>;
  return isSymbol(symbol) && typeof name === "string" && isAssetType(assetType)
    && typeof addedAt === "string" && Number.isFinite(Date.parse(addedAt));
}

export function parseWatchlist(raw: string | null): WatchlistItem[] {
  const parsed: unknown = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isItem)
    .filter((item, index, items) => items.findIndex((other) => isSameAsset(item, other)) === index)
    .slice(0, MAX_WATCHED);
}

export interface Removal {
  item: WatchlistItem;
  /** Where it was, so an undo puts it back in the same place. */
  index: number;
}

export function removeItem(items: readonly WatchlistItem[], asset: Pick<WatchlistItem, "assetType" | "symbol">): {
  items: WatchlistItem[];
  removal: Removal | null;
} {
  const index = items.findIndex((item) => isSameAsset(item, asset));
  if (index < 0) return { items: [...items], removal: null };
  return { items: items.filter((_, position) => position !== index), removal: { item: items[index], index } };
}

export function restoreItem(items: readonly WatchlistItem[], { item, index }: Removal): WatchlistItem[] {
  if (items.some((other) => isSameAsset(item, other))) return [...items];
  return [...items.slice(0, index), item, ...items.slice(index)].slice(0, MAX_WATCHED);
}

/** Saves one at a time and in order, so a slow write never overwrites a later one. */
export function createOrderedWriter(write: (value: string) => Promise<void>) {
  let tail = Promise.resolve();
  return (value: string): Promise<void> => {
    const result = tail.then(() => write(value));
    tail = result.catch(() => {});
    return result;
  };
}
