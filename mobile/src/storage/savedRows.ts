// The latest market row of each asset, so that the lists are there at once and without a connection.

import type { Quote } from "@/api/types";
import { isQuote } from "@/api/validate";
import type { KeyValueStore } from "@/storage/storage";

const ROWS_KEY = "aurion-rows-v1";
const MAX_ROWS = 60;

export interface SavedRow {
  quote: Quote;
  madeAt: string;
}

/** Coins and shares can have the same symbol, and "INGA" is answered as "INGA.AS". */
export const rowKey = (row: { asset_type: string; requested_symbol: string }): string =>
  `${row.asset_type}:${row.requested_symbol}`;

function isRow(value: unknown): value is SavedRow {
  if (typeof value !== "object" || value === null) return false;
  const { quote, madeAt } = value as Record<string, unknown>;
  return typeof madeAt === "string" && Number.isFinite(Date.parse(madeAt)) && isQuote(quote);
}

function parseRows(raw: string | null): SavedRow[] {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isRow) : [];
  } catch {
    return [];
  }
}

export type SavedRows = ReturnType<typeof createSavedRows>;

export function createSavedRows(store: KeyValueStore) {
  let tail: Promise<unknown> = Promise.resolve();

  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work);
    tail = result.catch(() => undefined);
    return result;
  }

  return {
    list: (): Promise<SavedRow[]> => inTurn(async () => parseRows(await store.getItem(ROWS_KEY))),
    put: (quotes: readonly Quote[], madeAt: string): Promise<void> => inTurn(async () => {
      const fresh = new Set(quotes.map(rowKey));
      const others = parseRows(await store.getItem(ROWS_KEY)).filter(({ quote }) => !fresh.has(rowKey(quote)));
      const rows = [...quotes.map((quote) => ({ quote, madeAt })), ...others];
      await store.setItem(ROWS_KEY, JSON.stringify(rows.slice(0, MAX_ROWS)));
    }),
    clear: (): Promise<void> => inTurn(() => store.removeItem(ROWS_KEY)),
  };
}
