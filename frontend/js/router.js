// Addresses inside the app. Everything a shared link needs is in the part after "#", so the
// server only ever serves one page.

export const DAYS_AHEAD = [7, 14, 30, 45];
export const DEFAULT_DAYS = 30;
export const NATIVE = "NATIVE";
export const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD"];

const MIDPOINTS = ["last", "similar"];
const ASSET_TYPES = ["stock", "crypto"];
const SYMBOL = /^[A-Z0-9^][A-Z0-9.^=_-]{0,19}$/;

export function isSymbol(text) {
  return typeof text === "string" && SYMBOL.test(text);
}

/** One spelling per asset. Coins are quoted in dollars, so "BTC" means "BTC-USD". */
export function canonicalSymbol(assetType, text) {
  const symbol = String(text).trim().toUpperCase();
  return assetType === "crypto" && symbol && !symbol.includes("-") ? `${symbol}-USD` : symbol;
}

/** Yahoo adds a number to some coins: HYPE32196-USD. Links and requests need it, a reader does not. */
export const shownSymbol = (symbol) => symbol.replace(/\d{4,}-USD$/, "-USD");

function assetRoute(assetType, encodedSymbol, query) {
  let symbol;
  try {
    symbol = canonicalSymbol(assetType, decodeURIComponent(encodedSymbol));
  } catch {
    return { view: "missing" };
  }
  if (!isSymbol(symbol)) return { view: "missing" };
  const days = Number(query.get("days"));
  const currency = (query.get("currency") ?? "").toUpperCase();
  const midpoint = query.get("midpoint");
  return {
    view: "asset",
    assetType,
    symbol,
    days: DAYS_AHEAD.includes(days) ? days : DEFAULT_DAYS,
    midpoint: MIDPOINTS.includes(midpoint) ? midpoint : MIDPOINTS[0],
    currency: CURRENCIES.includes(currency) ? currency : NATIVE,
  };
}

/** Read "#/stock/AAPL?days=14". Unknown settings fall back to the defaults. */
export function parseRoute(hash) {
  const [path, search = ""] = hash.replace(/^#/, "").split("?");
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return { view: "market" };
  if (parts.length === 1 && parts[0] === "how") return { view: "how" };
  if (parts.length === 2 && ASSET_TYPES.includes(parts[0])) {
    return assetRoute(parts[0], parts[1], new URLSearchParams(search));
  }
  return { view: "missing" };
}

/** The address of a route. Settings at their default stay out of it. */
export function formatRoute(route) {
  if (route.view === "how") return "#/how";
  if (route.view !== "asset") return "#/";
  const query = new URLSearchParams();
  if (route.days && route.days !== DEFAULT_DAYS) query.set("days", route.days);
  if (route.midpoint === "similar") query.set("midpoint", "similar");
  if (route.currency && route.currency !== NATIVE) query.set("currency", route.currency);
  const search = query.toString();
  return `#/${route.assetType}/${encodeURIComponent(route.symbol)}${search ? `?${search}` : ""}`;
}

export function assetLink(assetType, symbol) {
  return formatRoute({ view: "asset", assetType, symbol });
}

export function isSameAsset(first, second) {
  return first?.view === "asset" && second?.view === "asset"
    && first.assetType === second.assetType && first.symbol === second.symbol;
}
