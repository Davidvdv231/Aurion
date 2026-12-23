// Copies of the last forecasts, for when there is no connection and to answer at once.
//
// Each copy has its own key, because Android refuses single values over about 2 MB and a forecast
// takes 35 kB. The index names them, most recently used first; past the limit the last one goes.

import type { ForecastQuery } from "@/api/client";
import type { PredictResponse } from "@/api/types";
import { readPrediction } from "@/api/validate";
import type { KeyValueStore } from "@/storage/storage";
import { isAssetType, isSymbol } from "@/utils/symbols";

const INDEX_KEY = "aurion-forecasts-v1";
const COPY_PREFIX = "aurion-forecast-v1:";
const DEFAULT_LIMIT = 12;

/** What the lists show about a copy without opening it. */
export interface SavedEntry extends ForecastQuery {
  key: string;
  name: string | null;
  madeAt: string;
}

export type SavedForecasts = ReturnType<typeof createSavedForecasts>;

export function forecastKey({ assetType, symbol, days, engine, currency }: ForecastQuery): string {
  return [assetType, symbol, days, engine, currency].join("|");
}

function isEntry(value: unknown): value is SavedEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.key === "string" && isAssetType(entry.assetType) && isSymbol(entry.symbol)
    && typeof entry.madeAt === "string" && typeof entry.days === "number";
}

function parseIndex(raw: string | null): SavedEntry[] {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
  } catch {
    return [];
  }
}

export function createSavedForecasts(store: KeyValueStore, limit = DEFAULT_LIMIT) {
  let tail: Promise<unknown> = Promise.resolve();

  /** One change at a time: two writers would each lose the other's entry in the index. */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work);
    tail = result.catch(() => undefined);
    return result;
  }

  const readIndex = async () => parseIndex(await store.getItem(INDEX_KEY));
  const writeIndex = (entries: readonly SavedEntry[]) => store.setItem(INDEX_KEY, JSON.stringify(entries));

  async function drop(entries: readonly SavedEntry[]): Promise<void> {
    await Promise.all(entries.map(({ key }) => store.removeItem(COPY_PREFIX + key)));
  }

  async function readCopy(key: string): Promise<PredictResponse | null> {
    const raw = await store.getItem(COPY_PREFIX + key);
    try {
      return raw ? readPrediction(JSON.parse(raw)) : null;
    } catch {
      // Damaged, or saved by a version of Aurion with another contract.
      return null;
    }
  }

  return {
    /** The copy for exactly these settings, or null. Reading it counts as using it. */
    get: (query: ForecastQuery): Promise<PredictResponse | null> => inTurn(async () => {
      const entries = await readIndex();
      const entry = entries.find(({ key }) => key === forecastKey(query));
      if (!entry) return null;
      const copy = await readCopy(entry.key);
      const others = entries.filter((other) => other !== entry);
      if (!copy) await drop([entry]);
      if (!copy || entries[0] !== entry) await writeIndex(copy ? [entry, ...others] : others);
      return copy;
    }),

    put: (query: ForecastQuery, forecast: PredictResponse): Promise<void> => inTurn(async () => {
      const key = forecastKey(query);
      const { name, generated_at: madeAt } = forecast;
      const { assetType, symbol, days, engine, currency } = query;
      const entry: SavedEntry = { key, assetType, symbol, days, engine, currency, name, madeAt };
      const entries = [entry, ...(await readIndex()).filter((other) => other.key !== key)];
      // Room first: on a full phone the old copies have to go before the new one fits.
      await drop(entries.slice(limit));
      await store.setItem(COPY_PREFIX + key, JSON.stringify(forecast));
      await writeIndex(entries.slice(0, limit));
    }),

    /** What can be opened without a connection, most recently used first. */
    list: (): Promise<SavedEntry[]> => inTurn(readIndex),

    clear: (): Promise<void> => inTurn(async () => {
      await drop(await readIndex());
      await store.removeItem(INDEX_KEY);
    }),
  };
}
