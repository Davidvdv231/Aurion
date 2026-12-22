// Numbers, dates and money as Aurion writes them. Pure functions, no page access.
//
// Measured values are written in full. Estimates are rounded to three significant digits,
// because more digits would claim a precision that no forecast has.

const MISSING = "Unknown";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const moneyFormats = new Map();
const dateFormats = new Map();

function moneyFormat(currency, options) {
  const key = `${currency}|${JSON.stringify(options)}`;
  if (!moneyFormats.has(key)) {
    // "narrowSymbol" writes $ for every dollar, so other dollars keep their code.
    const currencyDisplay = currency === "USD" ? "narrowSymbol" : "symbol";
    moneyFormats.set(
      key,
      new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay, ...options }),
    );
  }
  return moneyFormats.get(key);
}

function dateFormat(options) {
  const key = JSON.stringify(options);
  if (!dateFormats.has(key)) {
    dateFormats.set(key, new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }));
  }
  return dateFormats.get(key);
}

/** Decimals that keep a small price readable: 342.01, 0.0842, 0.00001234. */
function decimalsFor(value) {
  const size = Math.abs(value);
  if (size >= 1 || size === 0) return 2;
  return Math.min(12, Math.ceil(-Math.log10(size)) + 3);
}

/** A measured price: "$342.01". */
export function price(value, currency) {
  if (!Number.isFinite(value)) return MISSING;
  const digits = decimalsFor(value);
  return moneyFormat(currency, { minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits }).format(value);
}

/** An estimated price: "$382", "$37.20", "$49,600". */
export function estimate(value, currency) {
  if (!Number.isFinite(value)) return MISSING;
  if (value === 0) return price(value, currency);
  const magnitude = Math.floor(Math.log10(Math.abs(value)));
  const step = 10 ** (magnitude - 2);
  const rounded = Math.round(value / step) * step;
  const digits = magnitude >= 2 ? 0 : Math.max(2, 2 - magnitude);
  return moneyFormat(currency, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(rounded);
}

/** "4.5%". The value is already a percentage. */
export function percent(value, digits = 1) {
  if (!Number.isFinite(value)) return MISSING;
  return `${value.toFixed(digits)}%`;
}

/** "+4.5%", "−4.5%", "0.0%". */
export function change(value, digits = 1) {
  if (!Number.isFinite(value)) return MISSING;
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) return `${text}%`;
  return `${value > 0 ? "+" : "\u2212"}${text}%`;
}

/** A share between 0 and 1 as a whole percentage: "78%". */
export function share(value) {
  return Number.isFinite(value) ? `${Math.round(value * 100)}%` : MISSING;
}

export function count(value) {
  return Number.isFinite(value) ? value.toLocaleString("en-US") : MISSING;
}

/** "one day", "30 trading days". Coins trade every day, so theirs are plain days. */
export function days(number, assetType) {
  const word = assetType === "crypto" ? "day" : "trading day";
  return number === 1 ? `one ${word}` : `${number} ${word}s`;
}

function parseDay(iso) {
  return typeof iso === "string" && ISO_DATE.test(iso) ? new Date(`${iso}T00:00:00Z`) : null;
}

/** "5 February", with the year only when it differs from the year of `reference`. */
export function day(iso, reference = null) {
  const date = parseDay(iso);
  if (!date) return MISSING;
  const sameYear = typeof reference === "string" && reference.slice(0, 4) === iso.slice(0, 4);
  return dateFormat({ day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) }).format(date);
}

/** "21 Dec 2026" */
export function shortDay(iso) {
  const date = parseDay(iso);
  return date ? dateFormat({ day: "numeric", month: "short", year: "numeric" }).format(date) : MISSING;
}

/** "Dec", or "Jan 2027" at a new year, for axis labels. */
export function month(iso) {
  const date = parseDay(iso);
  if (!date) return MISSING;
  const options = date.getUTCMonth() === 0 ? { month: "short", year: "numeric" } : { month: "short" };
  return dateFormat(options).format(date);
}
