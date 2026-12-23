// What Aurion remembers on this device: the watchlist, recently opened assets, and copies of
// the last forecasts and market rows for when there is no connection.

import { normalizePredictResponse, normalizeQuotesResponse } from "./contract.js";
import { canonicalSymbol, isSymbol } from "./router.js";
import { read, write } from "./storage.js";

const WATCHLIST = "aurion-watchlist";
const RECENT = "aurion-recent";
const FORECASTS = "aurion-forecasts";
const ROWS = "aurion-rows";

/** As in earlier versions and in the mobile app: a lower limit would cut lists that are already stored. */
const MAX_WATCHED = 100;
const MAX_RECENT = 6;
const MAX_FORECASTS = 8;
/** A full watchlist and the suggestions under it. */
const MAX_ROWS = 120;

const asList = (value) => (Array.isArray(value) ? value : []);
const isSame = (first, second) => first.assetType === second.assetType && first.symbol === second.symbol;

export const assetKey = ({ assetType, symbol }) => `${assetType}:${symbol}`;

/** A stored entry as { assetType, symbol, name }, or null when it is damaged. */
function readAsset(entry) {
  const assetType = entry?.asset_type;
  if (assetType !== "stock" && assetType !== "crypto") return null;
  const symbol = canonicalSymbol(assetType, entry.symbol ?? "");
  if (!isSymbol(symbol)) return null;
  return { assetType, symbol, name: typeof entry.name === "string" ? entry.name : null };
}

function readAssets(key, limit) {
  const assets = asList(read(key)).map(readAsset).filter(Boolean);
  const unique = assets.filter((asset, index) => assets.findIndex((other) => isSame(asset, other)) === index);
  return unique.slice(0, limit);
}

const toEntry = ({ assetType, symbol, name }) => ({ symbol, asset_type: assetType, ...(name ? { name } : {}) });

export function watchlist() {
  return readAssets(WATCHLIST, MAX_WATCHED);
}

export function isWatched(asset) {
  return watchlist().some((item) => isSame(item, asset));
}

/** Add or remove an asset. `stored` is false when the change lasts for this visit only. */
export function toggleWatched(asset) {
  const items = watchlist();
  if (items.some((item) => isSame(item, asset))) {
    const stored = write(WATCHLIST, items.filter((item) => !isSame(item, asset)).map(toEntry));
    return { watched: false, full: false, stored };
  }
  if (items.length >= MAX_WATCHED) return { watched: false, full: true, stored: true };
  return { watched: true, full: false, stored: write(WATCHLIST, [...items, asset].map(toEntry)) };
}

export function recentAssets() {
  return readAssets(RECENT, MAX_RECENT);
}

export function rememberAsset(asset) {
  const others = recentAssets().filter((item) => !isSame(item, asset));
  write(RECENT, [asset, ...others].slice(0, MAX_RECENT).map(toEntry));
}

const rowKey = (quote) => assetKey({ assetType: quote.asset_type, symbol: quote.requested_symbol });

/** One name for a question: the asset and every setting. */
export const forecastKey = ({ assetType, symbol, days, midpoint, currency }) =>
  [assetType, symbol, days, midpoint, currency].join("|");

function savedForecasts() {
  return asList(read(FORECASTS)).filter((copy) => typeof copy?.key === "string" && copy.route && copy.forecast);
}

/** Keep this forecast for when there is no connection. Fewer copies are kept if space runs out. */
export function saveForecast(route, forecast) {
  const key = forecastKey(route);
  const copies = [{ key, route, forecast }, ...savedForecasts().filter((copy) => copy.key !== key)];
  for (let keep = Math.min(copies.length, MAX_FORECASTS); keep > 0; keep = Math.floor(keep / 2)) {
    if (write(FORECASTS, copies.slice(0, keep))) return;
  }
}

/** The saved copy for exactly these settings, or null. */
export function savedForecast(route) {
  const key = forecastKey(route);
  const copy = savedForecasts().find((candidate) => candidate.key === key);
  try {
    return copy ? normalizePredictResponse(copy.forecast) : null;
  } catch {
    // Saved by an older version of Aurion, or damaged.
    return null;
  }
}

/** What can be opened without a connection, most recent first. */
export function savedForecastRoutes() {
  return savedForecasts().map(({ route, forecast }) => ({ route, name: forecast.name, madeAt: forecast.generated_at }));
}

/** Keep the latest market row of each asset. */
export function saveRows(quotes, madeAt) {
  const fresh = quotes.map((quote) => ({ quote, madeAt }));
  const known = new Set(quotes.map(rowKey));
  write(ROWS, [...fresh, ...savedRows().filter(({ quote }) => !known.has(rowKey(quote)))].slice(0, MAX_ROWS));
}

/** Saved market rows as { quote, madeAt }. */
export function savedRows() {
  return asList(read(ROWS)).filter((row) => typeof row?.madeAt === "string"
    && normalizeQuotesResponse({ quotes: [row.quote], failures: [] }).quotes.length === 1);
}
