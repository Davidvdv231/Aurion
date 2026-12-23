// Numbers, dates and money as Aurion writes them. Pure functions, no page access.
//
// Measured values are written in full. Estimates are rounded to three significant digits, because
// more digits would claim a precision that no forecast has, and both ends of a range alike.

const MISSING = "Unknown";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const CURRENCY_PLURALS = {
  USD: "US dollars", EUR: "euros", GBP: "British pounds", JPY: "Japanese yen", CHF: "Swiss francs",
  CAD: "Canadian dollars", AUD: "Australian dollars", SEK: "Swedish kronor", DKK: "Danish kroner",
  NOK: "Norwegian kroner", HKD: "Hong Kong dollars", INR: "Indian rupees",
};

/** Both ends of a range are rounded to steps no larger than this part of its width. */
const STEPS_IN_RANGE = 20;
/** Above this an amount in a currency without cents is written in whole units. */
const LARGE = 10_000;

const moneyFormats = new Map();
const dateFormats = new Map();
let currencyNames = null;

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

/** How many decimals a currency has: two, or none for yen. */
const centsOf = (currency) => moneyFormat(currency, {}).resolvedOptions().maximumFractionDigits;

/** Decimals that keep a small price readable: 342.01, 0.0842, 0.00001234. */
function decimalsFor(value, cents) {
  const size = Math.abs(value);
  if (size >= 1 || size === 0) return cents > 0 || size >= LARGE ? cents : 1;
  return Math.min(12, Math.ceil(-Math.log10(size)) + 3);
}

/** What three significant digits leave: 1 for 342, 0.1 for 34.2. */
const stepOf = (value) => 10 ** (Math.floor(Math.log10(Math.abs(value))) - 2);

function rounded(value, step, currency) {
  const digits = step >= 1 ? 0 : Math.max(centsOf(currency), Math.round(-Math.log10(step)));
  return moneyFormat(currency, { minimumFractionDigits: digits, maximumFractionDigits: digits })
    .format(Math.round(value / step) * step);
}

/** A measured price: "$342.01", "¥3,440". */
export function price(value, currency) {
  if (!Number.isFinite(value)) return MISSING;
  const cents = centsOf(currency);
  return moneyFormat(currency, { minimumFractionDigits: cents, maximumFractionDigits: decimalsFor(value, cents) }).format(value);
}

/** An estimated price: "$382", "$37.20", "$49,600". */
export function estimate(value, currency) {
  if (!Number.isFinite(value)) return MISSING;
  return value === 0 ? price(value, currency) : rounded(value, stepOf(value), currency);
}

/** Both ends of a range, rounded to the same step: "$98" and "$186", not "$97.70" and "$186". */
export function estimates(lower, upper, currency) {
  if (!(lower > 0 && upper > 0)) return [estimate(lower, currency), estimate(upper, currency)];
  const [fine, coarse] = [stepOf(lower), stepOf(upper)].sort((first, second) => first - second);
  const step = coarse <= Math.abs(upper - lower) / STEPS_IN_RANGE ? coarse : fine;
  return [rounded(lower, step, currency), rounded(upper, step, currency)];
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

/** A share between 0 and 1 as a number of days in a hundred: 78. */
export const outOf100 = (value) => Math.round(value * 100);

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

/** "22 December 2026 at 10:30", in the reader's own time zone. */
export function moment(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return MISSING;
  const [calendar, clock] = [
    { day: "numeric", month: "long", year: "numeric" },
    { hour: "2-digit", minute: "2-digit" },
  ].map((options) => new Intl.DateTimeFormat("en-GB", options).format(date));
  return `${calendar} at ${clock}`;
}

/** The same words with a capital in front. */
export const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** "US dollars", "euros", "Swiss francs": the name used in a sentence. */
export function currencyName(code) {
  if (CURRENCY_PLURALS[code]) return CURRENCY_PLURALS[code];
  // Slow to make, a tenth of a second on a phone, and few currencies need it.
  currencyNames ??= new Intl.DisplayNames("en-US", { type: "currency" });
  return currencyNames.of(code);
}
