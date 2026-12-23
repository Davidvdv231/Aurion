// Every request Aurion makes, with one kind of error for everything that can go wrong.

import {
  ContractError, normalizePredictResponse, normalizeQuotesResponse, normalizeRangeHistory, normalizeTickers,
} from "./contract.js";
import { mergeMatches } from "./matching.js";

const FORECAST_TIMEOUT = 90_000;
const QUOTES_TIMEOUT = 60_000;
const LOOKUP_TIMEOUT = 15_000;
const DEFAULT_WAIT_SECONDS = 60;
const MAX_WAIT_SECONDS = 600;

export const MAX_QUOTES = 12;

/**
 * `code` is the API's own code, or one of: "offline" (no answer at all), "timeout" (Aurion
 * stopped waiting) and "unreadable" (an answer that breaks the contract).
 */
export class ApiError extends Error {
  constructor(code, { message = "", status = 0, retryable = true, retryAfter = null, reference = null } = {}) {
    super(message || code);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.retryAfter = retryAfter;
    /** When it came. The wait counts from here, also when the page shows it later. */
    this.at = Date.now();
    this.reference = reference;
  }
}

/** Whether a request was cancelled on purpose, which is not a failure to show. */
export function isCancelled(error) {
  return error?.name === "AbortError";
}

/** Seconds to wait from a Retry-After header: whole seconds or a date. */
export function secondsToWait(header, now = Date.now()) {
  if (!header) return DEFAULT_WAIT_SECONDS;
  const seconds = /^\d+$/.test(header.trim()) ? Number(header) : Math.ceil((Date.parse(header) - now) / 1000);
  if (!Number.isFinite(seconds)) return DEFAULT_WAIT_SECONDS;
  return Math.min(MAX_WAIT_SECONDS, Math.max(1, seconds));
}

async function failureFrom(response) {
  const payload = await response.json().catch(() => null);
  const error = payload?.error ?? {};
  const limited = response.status === 429;
  return new ApiError(limited ? "rate_limited" : (error.code ?? "server_error"), {
    message: typeof error.message === "string" ? error.message : "",
    status: response.status,
    retryable: Boolean(error.retryable) || response.status >= 500 || limited,
    retryAfter: limited ? secondsToWait(response.headers.get("Retry-After")) : null,
    reference: error.details?.request_id ?? null,
  });
}

/** Stops the request when the caller cancels or time runs out, and tells the two apart. */
async function fetchJson(path, { signal, timeout, ...init }) {
  const limit = AbortSignal.timeout(timeout);
  const either = signal ? AbortSignal.any([signal, limit]) : limit;
  let response;
  try {
    response = await fetch(path, { ...init, signal: either });
    if (!response.ok) throw await failureFrom(response);
    return await response.json();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    if (limit.aborted) throw new ApiError("timeout");
    // Once there is a response, a failure to parse it is about its content, not the connection.
    throw new ApiError(response ? "unreadable" : "offline");
  }
}

function checked(normalize, payload) {
  try {
    return normalize(payload);
  } catch (error) {
    if (error instanceof ContractError) throw new ApiError("unreadable", { message: error.message });
    throw error;
  }
}

export async function fetchForecast({ assetType, symbol, days, midpoint, currency }, signal) {
  const payload = await fetchJson("/api/predict", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      symbol,
      asset_type: assetType,
      horizon: days,
      engine: midpoint === "similar" ? "ml" : "stat",
      display_currency: currency,
    }),
    signal,
    timeout: FORECAST_TIMEOUT,
  });
  return checked(normalizePredictResponse, payload);
}

/** Market rows for at most MAX_QUOTES assets of the form { assetType, symbol }. */
export async function fetchQuotes(assets, signal) {
  const symbols = assets.map(({ assetType, symbol }) => `${assetType}:${symbol}`).join(",");
  const path = `/api/quotes?${new URLSearchParams({ symbols, horizon: 30 })}`;
  return checked(normalizeQuotesResponse, await fetchJson(path, { signal, timeout: QUOTES_TIMEOUT }));
}

export async function fetchRangeHistory({ assetType, symbol, days }, signal) {
  const query = new URLSearchParams({ symbol, asset_type: assetType, horizon: days });
  return checked(normalizeRangeHistory, await fetchJson(`/api/range-history?${query}`, { signal, timeout: QUOTES_TIMEOUT }));
}

async function searchTickers(text, assetType, signal) {
  const query = new URLSearchParams({ query: text, limit: 6, asset_type: assetType });
  const payload = await fetchJson(`/api/tickers?${query}`, { signal, timeout: LOOKUP_TIMEOUT });
  return checked((answer) => normalizeTickers(answer?.tickers), payload);
}

/** Stocks and coins at once, best match first. Throws only when both searches failed. */
export async function findMatches(text, signal) {
  const answers = await Promise.allSettled(["stock", "crypto"].map((type) => searchTickers(text, type, signal)));
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  const found = answers.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
  if (found.length === 0) throw answers[0].reason;
  return mergeMatches(...found);
}

export async function fetchTopAssets(assetType, signal) {
  const query = new URLSearchParams({ limit: 25, asset_type: assetType });
  const payload = await fetchJson(`/api/top-assets?${query}`, { signal, timeout: LOOKUP_TIMEOUT });
  return checked((answer) => normalizeTickers(answer?.items), payload);
}
