// Numbers, dates and money as Aurion writes them, the same way as frontend/js/format.js.
//
// Written by hand instead of with Intl: Hermes builds differ in what they support, and a price
// must read the same on every phone. Measured values are written in full. Estimates are rounded
// to three significant digits, because more would claim a precision that no forecast has, and both
// ends of a range alike.

const MISSING = "Unknown";
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NO_BREAK = "\u00a0";
const MINUS = "\u2212";

const CURRENCIES: Record<string, { symbol: string; name: string }> = {
  USD: { symbol: "$", name: "US dollars" },
  EUR: { symbol: "€", name: "euros" },
  GBP: { symbol: "£", name: "British pounds" },
  JPY: { symbol: "¥", name: "Japanese yen" },
  CHF: { symbol: `CHF${NO_BREAK}`, name: "Swiss francs" },
  CAD: { symbol: "CA$", name: "Canadian dollars" },
  AUD: { symbol: "A$", name: "Australian dollars" },
  SEK: { symbol: `SEK${NO_BREAK}`, name: "Swedish kronor" },
  DKK: { symbol: `DKK${NO_BREAK}`, name: "Danish kroner" },
  NOK: { symbol: `NOK${NO_BREAK}`, name: "Norwegian kroner" },
  HKD: { symbol: "HK$", name: "Hong Kong dollars" },
  INR: { symbol: "₹", name: "Indian rupees" },
};

const WITHOUT_CENTS = new Set(["CLP", "ISK", "JPY", "KRW", "VND"]);
/** Both ends of a range are rounded to steps no larger than this part of its width. */
const STEPS_IN_RANGE = 20;
/** Above this an amount in a currency without cents is written in whole units. */
const LARGE = 10_000;

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];

type Maybe<T> = T | null | undefined;

const isNumber = (value: Maybe<number>): value is number => typeof value === "number" && Number.isFinite(value);

/** Rounds the decimal digits as written, so 1.005 becomes 1.01 and not 1.00. */
function roundTo(value: number, digits: number): number {
  const [mantissa, exponent = "0"] = String(value).split("e");
  const shifted = Math.round(Number(`${mantissa}e${Number(exponent) + digits}`));
  return Number(`${shifted}e${-digits}`);
}

const grouped = (whole: string): string => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** "44,984.32". Zeros past `least` decimals are left off. */
function decimal(value: number, least: number, most: number): string {
  const [whole, fraction = ""] = roundTo(Math.abs(value), most).toFixed(most).split(".");
  const kept = fraction.slice(0, least) + fraction.slice(least).replace(/0+$/, "");
  return grouped(whole) + (kept ? `.${kept}` : "");
}

function money(value: number, currency: string, least: number, most: number): string {
  const symbol = CURRENCIES[currency]?.symbol ?? `${currency}${NO_BREAK}`;
  return `${value < 0 ? "-" : ""}${symbol}${decimal(value, least, most)}`;
}

/** How many decimals a currency has: two, or none for yen. */
const centsOf = (currency: string): number => (WITHOUT_CENTS.has(currency) ? 0 : 2);

/** Decimals that keep a small price readable: 342.01, 0.0842, 0.00001234. */
function decimalsFor(value: number, cents: number): number {
  const size = Math.abs(value);
  if (size >= 1 || size === 0) return cents > 0 || size >= LARGE ? cents : 1;
  return Math.min(12, Math.ceil(-Math.log10(size)) + 3);
}

/** What three significant digits leave: 1 for 342, 0.1 for 34.2. */
const stepOf = (value: number): number => 10 ** (Math.floor(Math.log10(Math.abs(value))) - 2);

function rounded(value: number, step: number, currency: string): string {
  const digits = step >= 1 ? 0 : Math.max(centsOf(currency), Math.round(-Math.log10(step)));
  return money(Math.round(value / step) * step, currency, digits, digits);
}

/** A measured price: "$342.01", "¥3,440". */
export function price(value: Maybe<number>, currency: string): string {
  if (!isNumber(value)) return MISSING;
  const cents = centsOf(currency);
  return money(value, currency, cents, decimalsFor(value, cents));
}

/** An estimated price: "$382", "$37.20", "$49,600". */
export function estimate(value: Maybe<number>, currency: string): string {
  if (!isNumber(value)) return MISSING;
  return value === 0 ? price(value, currency) : rounded(value, stepOf(value), currency);
}

/** Both ends of a range, rounded to the same step: "$98" and "$186", not "$97.70" and "$186". */
export function estimates(lower: number, upper: number, currency: string): [string, string] {
  if (!(lower > 0 && upper > 0)) return [estimate(lower, currency), estimate(upper, currency)];
  const [fine, coarse] = [stepOf(lower), stepOf(upper)].sort((first, second) => first - second);
  const step = coarse <= Math.abs(upper - lower) / STEPS_IN_RANGE ? coarse : fine;
  return [rounded(lower, step, currency), rounded(upper, step, currency)];
}

/** A price on an axis, with as many decimals as the steps need: "$340", "$0.085". */
export const axisPrice = (value: number, currency: string, digits: number): string => money(value, currency, digits, digits);

/** "4.5%". The value is already a percentage. */
export function percent(value: Maybe<number>, digits = 1): string {
  return isNumber(value) ? `${value.toFixed(digits)}%` : MISSING;
}

/** "+4.5%", "−4.5%", "0.0%". */
export function change(value: Maybe<number>, digits = 1): string {
  if (!isNumber(value)) return MISSING;
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) return `${text}%`;
  return `${value > 0 ? "+" : MINUS}${text}%`;
}

/** A share between 0 and 1 as a number of days in a hundred: 78. */
export const outOf100 = (value: number): number => Math.round(value * 100);

export function count(value: Maybe<number>): string {
  return isNumber(value) ? decimal(value, 0, 0) : MISSING;
}

/** "one day", "30 trading days". Coins trade every day, so theirs are plain days. */
export function days(number: number, assetType: string): string {
  const word = assetType === "crypto" ? "day" : "trading day";
  return number === 1 ? `one ${word}` : `${number} ${word}s`;
}

interface CalendarDay {
  year: string;
  month: number;
  date: number;
}

function parseDay(iso: Maybe<string>): CalendarDay | null {
  const match = typeof iso === "string" ? ISO_DATE.exec(iso) : null;
  if (!match) return null;
  const [month, date] = [Number(match[2]), Number(match[3])];
  return month >= 1 && month <= 12 && date >= 1 && date <= 31 ? { year: match[1], month: month - 1, date } : null;
}

/** "5 February", with the year only when it differs from the year of `reference`. */
export function day(iso: Maybe<string>, reference: string | null = null): string {
  const found = parseDay(iso);
  if (!found) return MISSING;
  const text = `${found.date} ${MONTHS[found.month]}`;
  return reference?.slice(0, 4) === found.year ? text : `${text} ${found.year}`;
}

/** "21 Dec 2026" */
export function shortDay(iso: Maybe<string>): string {
  const found = parseDay(iso);
  return found ? `${found.date} ${SHORT_MONTHS[found.month]} ${found.year}` : MISSING;
}

/** "21 Dec", for dates that stand next to each other on an axis. */
export const axisDay = (iso: Maybe<string>): string => shortDay(iso).replace(/ \d{4}$/, "");

/** "Dec", or "Jan 2027" at a new year, for axis labels. */
export function month(iso: Maybe<string>): string {
  const found = parseDay(iso);
  if (!found) return MISSING;
  return found.month === 0 ? `${SHORT_MONTHS[0]} ${found.year}` : SHORT_MONTHS[found.month];
}

/** "22 December 2026 at 10:30", in the reader's own time zone. */
export function moment(iso: Maybe<string>): string {
  const date = new Date(iso ?? "");
  if (Number.isNaN(date.getTime())) return MISSING;
  const clock = [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()} at ${clock}`;
}

/** The same words with a capital in front. */
export const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** "US dollars", "euros", "Swiss francs": the name used in a sentence. */
export function currencyName(code: string): string {
  return CURRENCIES[code]?.name ?? code;
}
