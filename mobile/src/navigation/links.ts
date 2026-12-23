// Addresses inside the app: aurion://forecast/stock/AAPL?days=14 on a phone, and the same path in
// the web export. Everything in a link comes from outside, so each part is checked here.

import type { AssetId } from "@/api/client";
import type { DisplayCurrency } from "@/api/types";
import { canonicalSymbol, isAssetType, isSymbol } from "@/utils/symbols";

export const DAYS_AHEAD: readonly number[] = [7, 14, 30, 45];
export const DEFAULT_DAYS = 30;
export const CURRENCIES: readonly DisplayCurrency[] = ["NATIVE", "USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD"];

export type Midpoint = "last" | "similar";

export interface ForecastParams extends AssetId {
  days: number;
  midpoint: Midpoint;
  /** Only from a link that asks for a currency; otherwise the reader's own setting applies. */
  currency?: DisplayCurrency;
}

export type LinkTarget =
  | { screen: "Markets" | "Watchlist" | "About" }
  | { screen: "Forecast"; params: ForecastParams };

const MARKETS: LinkTarget = { screen: "Markets" };

function decode(text: string): string | null {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return null;
  }
}

function readQuery(search: string): Record<string, string> {
  const pairs = search.split("&").map((part) => part.split("=").map((side) => decode(side) ?? ""));
  return Object.fromEntries(pairs.map(([name, value = ""]) => [name, value]));
}

export function isCurrency(text: unknown): text is DisplayCurrency {
  return typeof text === "string" && (CURRENCIES as readonly string[]).includes(text);
}

/** Checked settings for the forecast screen, or null when the asset itself makes no sense. */
export function readForecastParams(raw: Record<string, unknown>): ForecastParams | null {
  const { assetType } = raw;
  if (!isAssetType(assetType) || typeof raw.symbol !== "string") return null;
  const symbol = canonicalSymbol(assetType, raw.symbol);
  if (!isSymbol(symbol)) return null;
  const days = Number(raw.days);
  const currency = typeof raw.currency === "string" ? raw.currency.toUpperCase() : null;
  return {
    assetType,
    symbol,
    days: DAYS_AHEAD.includes(days) ? days : DEFAULT_DAYS,
    midpoint: raw.midpoint === "similar" ? "similar" : "last",
    ...(isCurrency(currency) ? { currency } : {}),
  };
}

/** What a path opens. Anything unknown or damaged opens the markets. */
export function parseLink(path: string): LinkTarget {
  const [location, search = ""] = path.replace(/#.*$/, "").split("?");
  const parts = location.split("/").filter(Boolean);
  if (parts.length === 1 && parts[0] === "watchlist") return { screen: "Watchlist" };
  if (parts.length === 1 && parts[0] === "about") return { screen: "About" };
  if (parts.length !== 3 || parts[0] !== "forecast") return MARKETS;
  const params = readForecastParams({ ...readQuery(search), assetType: parts[1], symbol: decode(parts[2]) });
  return params ? { screen: "Forecast", params } : MARKETS;
}

function settingsOf({ days, midpoint, currency }: ForecastParams): string {
  const settings = [
    days !== DEFAULT_DAYS && `days=${days}`,
    midpoint === "similar" && "midpoint=similar",
    currency && currency !== "NATIVE" && `currency=${currency}`,
  ].filter(Boolean);
  return settings.length > 0 ? `?${settings.join("&")}` : "";
}

/** The path of a screen. Settings at their default stay out of it. */
export function formatLink(target: LinkTarget): string {
  switch (target.screen) {
    case "Forecast": {
      const { assetType, symbol } = target.params;
      return `/forecast/${assetType}/${encodeURIComponent(symbol)}${settingsOf(target.params)}`;
    }
    case "Watchlist":
      return "/watchlist";
    case "About":
      return "/about";
    default:
      return "/";
  }
}

/** The same forecast in the web app, which anyone can open. The API's address serves it. */
export function webAppLink(baseUrl: string, params: ForecastParams): string {
  return `${baseUrl}/#/${params.assetType}/${encodeURIComponent(params.symbol)}${settingsOf(params)}`;
}
