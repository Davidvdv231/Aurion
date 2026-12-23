// Every request Aurion makes.

import { ApiError, RequestCancelled } from "@/api/errors";
import type {
  AssetType,
  DisplayCurrency,
  Engine,
  PredictRequest,
  PredictResponse,
  QuotesResponse,
  TickerItem,
} from "@/api/types";
import { ContractError, readPrediction, readQuotes, readTickers } from "@/api/validate";

const LOCAL_DEV_BASE_URL = "http://127.0.0.1:8000";
const FORECAST_TIMEOUT_MS = 90_000;
const QUOTES_TIMEOUT_MS = 60_000;
const LOOKUP_TIMEOUT_MS = 15_000;
const DEFAULT_WAIT_SECONDS = 60;
const MAX_WAIT_SECONDS = 600;
const QUOTE_HORIZON_DAYS = 30;

/** The API refuses more symbols than this in one request. */
export const MAX_QUOTES = 12;

export interface AssetId {
  assetType: AssetType;
  symbol: string;
}

export interface ForecastQuery extends AssetId {
  days: number;
  engine: Engine;
  currency: DisplayCurrency;
}

interface RequestOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  body?: PredictRequest;
}

/** Where the API lives. The same address serves the web app. */
export function apiBaseUrl(): string {
  const configured = process.env.EXPO_PUBLIC_API_BASE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (__DEV__) return LOCAL_DEV_BASE_URL;
  throw new ApiError({ kind: "contract", code: "not_configured", retryable: false });
}

/** Seconds to wait from a Retry-After header: whole seconds or a date. */
export function secondsToWait(header: string | null, now = Date.now()): number {
  if (!header) return DEFAULT_WAIT_SECONDS;
  const seconds = /^\d+$/.test(header.trim()) ? Number(header) : Math.ceil((Date.parse(header) - now) / 1000);
  if (!Number.isFinite(seconds)) return DEFAULT_WAIT_SECONDS;
  return Math.min(MAX_WAIT_SECONDS, Math.max(1, seconds));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

interface ErrorEnvelope {
  error?: { code?: unknown; message?: unknown; retryable?: unknown; details?: { request_id?: unknown } | null };
}

function failureFrom(response: Response, payload: unknown): ApiError {
  const error = (payload as ErrorEnvelope | null | undefined)?.error;
  const limited = response.status === 429;
  const reference = error?.details?.request_id ?? response.headers.get("X-Request-Id");
  return new ApiError({
    kind: "http",
    status: response.status,
    code: limited ? "rate_limited" : typeof error?.code === "string" ? error.code : "server_error",
    message: typeof error?.message === "string" ? error.message : "",
    retryable: error?.retryable === true || response.status >= 500 || limited,
    retryAfterSeconds: limited ? secondsToWait(response.headers.get("Retry-After")) : null,
    requestId: typeof reference === "string" ? reference : null,
  });
}

/** The answer as text, with the timeout running until the last byte is in. */
async function send(path: string, { timeoutMs, signal, body }: RequestOptions) {
  const url = `${apiBaseUrl()}${path}`;
  if (signal?.aborted) throw new RequestCancelled();
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    return { response, text: await response.text() };
  } catch {
    if (signal?.aborted) throw new RequestCancelled();
    const timedOut = controller.signal.aborted;
    throw new ApiError(timedOut ? { kind: "timeout", code: "timeout" } : { kind: "offline", code: "offline" });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

async function request<T>(path: string, read: (payload: unknown) => T, options: RequestOptions): Promise<T> {
  const { response, text } = await send(path, options);
  const payload = parseJson(text);
  if (!response.ok) throw failureFrom(response, payload);
  try {
    return read(payload);
  } catch (error: unknown) {
    if (!(error instanceof ContractError)) throw error;
    const requestId = response.headers.get("X-Request-Id");
    throw new ApiError({ kind: "contract", code: "unreadable", status: response.status, message: error.path, requestId });
  }
}

export function fetchForecast(query: ForecastQuery, signal?: AbortSignal): Promise<PredictResponse> {
  return request("/api/predict", (payload) => readPrediction(payload, query.days), {
    timeoutMs: FORECAST_TIMEOUT_MS,
    signal,
    body: {
      symbol: query.symbol,
      asset_type: query.assetType,
      horizon: query.days,
      engine: query.engine,
      display_currency: query.currency,
    },
  });
}

/** Market rows for at most MAX_QUOTES assets. */
export function fetchQuotes(assets: readonly AssetId[], signal?: AbortSignal): Promise<QuotesResponse> {
  const symbols = assets.map(({ assetType, symbol }) => `${assetType}:${symbol}`).join(",");
  const path = `/api/quotes?symbols=${encodeURIComponent(symbols)}&horizon=${QUOTE_HORIZON_DAYS}`;
  return request(path, readQuotes, { timeoutMs: QUOTES_TIMEOUT_MS, signal });
}

const listIn = (field: "tickers" | "items") => (payload: unknown) =>
  readTickers((payload as Record<string, unknown> | null | undefined)?.[field]);

export function searchTickers(text: string, assetType: AssetType, signal?: AbortSignal): Promise<TickerItem[]> {
  const path = `/api/tickers?query=${encodeURIComponent(text)}&asset_type=${assetType}&limit=8`;
  return request(path, listIn("tickers"), { timeoutMs: LOOKUP_TIMEOUT_MS, signal });
}

export function fetchTopAssets(assetType: AssetType, signal?: AbortSignal): Promise<TickerItem[]> {
  const path = `/api/top-assets?asset_type=${assetType}&limit=${MAX_QUOTES}`;
  return request(path, listIn("items"), { timeoutMs: LOOKUP_TIMEOUT_MS, signal });
}
