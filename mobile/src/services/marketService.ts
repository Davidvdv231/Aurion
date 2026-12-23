// Everything the screens ask for: forecasts, market rows and suggestions. Answers stay in memory
// for a few minutes, and copies on the phone stand in when there is no connection.

import { fetchForecast, fetchQuotes, fetchTopAssets, MAX_QUOTES, type AssetId, type ForecastQuery } from "@/api/client";
import type { AssetType, PredictResponse, Quote, QuoteFailure } from "@/api/types";
import { createSavedForecasts, forecastKey, type SavedForecasts } from "@/storage/savedForecasts";
import { createSavedRows, rowKey, type SavedRow, type SavedRows } from "@/storage/savedRows";
import { storage } from "@/storage/storage";
import { toAsset, type Asset } from "@/utils/matching";
import { assetKey } from "@/utils/symbols";

const MINUTE = 60_000;
const FORECAST_AGE = 5 * MINUTE;
const QUOTE_AGE = 5 * MINUTE;
const FAILURE_AGE = MINUTE;
const SUGGESTION_AGE = 10 * MINUTE;
/** About as many forecasts as someone opens in one sitting; each takes some 100 kB in memory. */
const FORECASTS_IN_MEMORY = 20;

/** Either a row or the reason that there is none. */
export type RowResult = { quote: Quote; failure?: undefined } | { quote?: undefined; failure: Pick<QuoteFailure, "code" | "message" | "retryable"> };

export interface MarketApi {
  fetchForecast: typeof fetchForecast;
  fetchQuotes: typeof fetchQuotes;
  fetchTopAssets: typeof fetchTopAssets;
}

interface Timed<T> {
  value: T;
  at: number;
}

const NOT_ANSWERED: RowResult = {
  failure: { code: "quote_unavailable", message: "", retryable: true },
};

function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

/** The same question with the symbol the API found: "INGA" becomes "INGA.AS". */
export function answeredQuery(query: ForecastQuery, forecast: PredictResponse): ForecastQuery {
  return { ...query, symbol: forecast.symbol };
}

export function createMarketService(api: MarketApi, forecasts: SavedForecasts, rows: SavedRows, now = Date.now) {
  const recent = new Map<string, Timed<PredictResponse>>();
  const results = new Map<string, Timed<RowResult>>();
  const suggested = new Map<AssetType, Timed<Asset[]>>();

  function remember(query: ForecastQuery, forecast: PredictResponse): void {
    for (const asked of [query, answeredQuery(query, forecast)]) {
      const key = forecastKey(asked);
      // Deleting first moves the key to the end, so the oldest is always at the front.
      recent.delete(key);
      recent.set(key, { value: forecast, at: now() });
    }
    while (recent.size > FORECASTS_IN_MEMORY) recent.delete(recent.keys().next().value as string);
  }

  const isFresh = (entry: Timed<RowResult> | undefined): entry is Timed<RowResult> =>
    entry !== undefined && now() - entry.at < (entry.value.quote ? QUOTE_AGE : FAILURE_AGE);

  function freshRow(asset: AssetId): RowResult | null {
    const entry = results.get(assetKey(asset));
    return isFresh(entry) ? entry.value : null;
  }

  return {
    /** The answer from the last few minutes, or null. */
    recentForecast(query: ForecastQuery): PredictResponse | null {
      const entry = recent.get(forecastKey(query));
      return entry && now() - entry.at < FORECAST_AGE ? entry.value : null;
    },

    async loadForecast(query: ForecastQuery, signal?: AbortSignal): Promise<PredictResponse> {
      const forecast = await api.fetchForecast(query, signal);
      remember(query, forecast);
      // A full phone must not turn a good answer into an error.
      forecasts.put(answeredQuery(query, forecast), forecast).catch(() => undefined);
      return forecast;
    },

    savedForecast: (query: ForecastQuery): Promise<PredictResponse | null> => forecasts.get(query).catch(() => null),
    savedForecasts: () => forecasts.list().catch(() => []),

    freshRow,

    /** Fills in the rows that are missing, at most MAX_QUOTES in one request. */
    async loadRows(assets: readonly AssetId[], signal?: AbortSignal): Promise<RowResult[]> {
      const missing = assets.filter((asset) => !freshRow(asset));
      for (const part of chunks(missing, MAX_QUOTES)) {
        const answer = await api.fetchQuotes(part, signal);
        const at = now();
        answer.quotes.forEach((quote) => results.set(rowKey(quote), { value: { quote }, at }));
        answer.failures.forEach((failure) => results.set(rowKey(failure), { value: { failure }, at }));
        rows.put(answer.quotes, answer.generated_at).catch(() => undefined);
      }
      return assets.map((asset) => results.get(assetKey(asset))?.value ?? NOT_ANSWERED);
    },

    forgetRows: (assets: readonly AssetId[]): void => assets.forEach((asset) => results.delete(assetKey(asset))),
    savedRows: (): Promise<SavedRow[]> => rows.list().catch(() => []),

    recentSuggestions(assetType: AssetType): Asset[] | null {
      const entry = suggested.get(assetType);
      return entry && now() - entry.at < SUGGESTION_AGE ? entry.value : null;
    },

    /** What is trending among stocks, the largest among coins. */
    async loadSuggestions(assetType: AssetType, signal?: AbortSignal): Promise<Asset[]> {
      const assets = (await api.fetchTopAssets(assetType, signal)).map(toAsset);
      suggested.set(assetType, { value: assets, at: now() });
      return assets;
    },

    async clearSaved(): Promise<void> {
      recent.clear();
      results.clear();
      await Promise.all([forecasts.clear(), rows.clear()]);
    },
  };
}

export type MarketService = ReturnType<typeof createMarketService>;

export const market = createMarketService(
  { fetchForecast, fetchQuotes, fetchTopAssets },
  createSavedForecasts(storage),
  createSavedRows(storage),
);
