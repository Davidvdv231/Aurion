// Market rows and suggestions, kept in memory so that going back to the market is instant.

import { fetchQuotes, fetchTopAssets, MAX_QUOTES } from "./api.js";
import { askEarly, askOnce } from "./early.js";
import { assetKey, saveRows, savedRows } from "./library.js";
import { toAsset } from "./matching.js";

const MINUTE = 60_000;
const QUOTE_AGE = 5 * MINUTE;
const FAILURE_AGE = MINUTE;
const SUGGESTION_AGE = 10 * MINUTE;

const results = new Map();
const suggestions = new Map();

const isFresh = (entry) => entry && Date.now() - entry.at < (entry.quote ? QUOTE_AGE : FAILURE_AGE);

/** Results for `assets` from memory, or null when one has to be asked for. */
export function resultsInMemory(assets) {
  const entries = assets.map((asset) => results.get(assetKey(asset)));
  return entries.every(isFresh) ? entries : null;
}

function chunks(items, size) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

const keyOf = (item) => assetKey({ assetType: item.asset_type, symbol: item.requested_symbol });

function keep(answer) {
  const at = Date.now();
  for (const quote of answer.quotes) results.set(keyOf(quote), { quote, at });
  for (const failure of answer.failures) results.set(keyOf(failure), { failure, at });
  saveRows(answer.quotes, answer.generated_at);
}

/**
 * One { quote } or { failure } per asset, in the same order. Throws when a request fails, once the
 * others are in: what they bring is kept, so a second try asks only for what is missing.
 */
export async function loadResults(assets, signal) {
  const missing = assets.filter((asset) => !isFresh(results.get(assetKey(asset))));
  const parts = await Promise.allSettled(chunks(missing, MAX_QUOTES).map((part) => fetchQuotes(part, signal).then(keep)));
  signal.throwIfAborted();
  const failed = parts.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
  return assets.map((asset) => results.get(assetKey(asset)) ?? { failure: { code: "quote_unavailable", retryable: true } });
}

export function forgetResult(asset) {
  results.delete(assetKey(asset));
}

/** Whether a price that only just came is in memory. A failure is no price. */
function hasNewQuote(quote) {
  const entry = results.get(keyOf(quote));
  return Boolean(entry?.quote && isFresh(entry));
}

/** Saved rows for `assets`, or for everything saved when `assets` is null. `isNew` marks those that only just came. */
export function savedResults(assets = null) {
  const wanted = assets && new Set(assets.map(assetKey));
  return savedRows()
    .filter(({ quote }) => !wanted || wanted.has(keyOf(quote)))
    .map((row) => ({ ...row, isNew: hasNewQuote(row.quote) }));
}

export function suggestionsInMemory(assetType) {
  const known = suggestions.get(assetType);
  return known && Date.now() - known.at < SUGGESTION_AGE ? known.assets : null;
}

/** Asks for the suggestions of the first view while that view still loads. */
export function expectSuggestions() {
  for (const type of ["stock", "crypto"]) askEarly(type, (signal) => fetchTopAssets(type, signal));
}

/** Assets to suggest: what is trending among stocks, the largest among coins. */
export async function loadSuggestions(assetType, signal) {
  const known = suggestionsInMemory(assetType);
  if (known) return known;
  const assets = (await askOnce(assetType, (own) => fetchTopAssets(assetType, own), signal)).map(toAsset);
  suggestions.set(assetType, { assets, at: Date.now() });
  return assets;
}
