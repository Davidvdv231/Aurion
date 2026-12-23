// Scales, ticks and dashes. Pure functions: numbers in, numbers out.

const LINEAR_STEPS = [1, 2, 5];
const MANTISSAS = [[1, 1.5, 2, 3, 4, 5, 7], [1, 2, 5], [1, 3], [1]];
const MONTH_STEPS = [1, 2, 3, 6, 12];
/** A price far from 1 carries rounding noise in its last digits. */
const TIDY_DIGITS = 10;

const tidy = (value) => Number(value.toPrecision(TIDY_DIGITS));

/** Equal percentages get equal heights. `low` and `high` are prices, `top` and `bottom` pixels. */
export function logScale(low, high, top, bottom) {
  const perLog = (bottom - top) / Math.log(high / low);
  return { perLog, y: (price) => top + Math.log(high / price) * perLog };
}

function linearTicks(low, high, step) {
  const first = Math.ceil(low / step - 1e-9);
  const last = Math.floor(high / step + 1e-9);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => tidy((first + index) * step));
}

function decadeTicks(low, high, mantissas) {
  const first = Math.floor(Math.log10(low));
  const decades = Math.floor(Math.log10(high)) - first + 1;
  return Array.from({ length: decades }, (_, index) => mantissas.map((mantissa) => tidy(mantissa * 10 ** (first + index))))
    .flat().filter((value) => value >= low && value <= high);
}

/**
 * Round prices for the axis, as many as fit with `gap` pixels between them.
 * Even steps where the prices lie close together, 1-2-5 steps where they span a wide range.
 */
export function priceTicks(low, high, height, gap) {
  if (!(high > low && low > 0)) return [];
  const { y } = logScale(low, high, 0, height);
  const magnitude = Math.floor(Math.log10(high - low));
  const steps = [magnitude - 1, magnitude].flatMap((power) => LINEAR_STEPS.map((step) => step * 10 ** power));
  const options = [
    ...steps.map((step) => linearTicks(low, high, step)),
    ...MANTISSAS.map((mantissas) => decadeTicks(low, high, mantissas)),
  ];
  const fits = (ticks) => ticks.every((tick, index) => index === 0 || y(ticks[index - 1]) - y(tick) >= gap);
  return options.filter(fits).reduce((best, ticks) => (ticks.length > best.length ? ticks : best), []);
}

const decimalsOf = (value) => (value.toFixed(12).replace(/0+$/, "").split(".")[1] ?? "").length;

/** One format for a whole axis: "$340", "$0.045", "¥3,400", "CHF 12.50". */
export function tickLabels(ticks, currency) {
  const decimals = Math.max(0, ...ticks.map(decimalsOf));
  const digits = decimals === 1 ? 2 : decimals;
  // The same rule as in format.js: only the US dollar is a bare "$".
  const format = new Intl.NumberFormat("en-US", {
    style: "currency", currency, currencyDisplay: currency === "USD" ? "narrowSymbol" : "symbol",
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
  return ticks.map((tick) => format.format(tick));
}

/** The first day of every month in `dates`, as { index, date }. */
export function monthStarts(dates) {
  return dates.map((date, index) => ({ index, date }))
    .filter(({ index, date }) => index > 0 && date.slice(0, 7) !== dates[index - 1].slice(0, 7));
}

/** Every month, or every second, third... The first choice at which all `fits`. */
export function thinMonths(months, fits) {
  const every = (step) => months.filter(({ date }) => (Number(date.slice(5, 7)) - 1) % step === 0);
  return MONTH_STEPS.map(every).find(fits) ?? [];
}

export function lengthOf(points) {
  return points.slice(1).reduce((sum, [x, y], index) => sum + Math.hypot(x - points[index][0], y - points[index][1]), 0);
}

/**
 * Dashes that cover exactly `share` of a line of this length. It starts and ends half way through a
 * dash, so a whole number of dashes fits.
 */
export function dashes(length, share, period) {
  const count = Math.max(1, Math.round(length / period));
  const exact = length / count;
  const drawn = exact * Math.min(1, Math.max(0, share));
  return { drawn, open: exact - drawn, offset: drawn / 2, count };
}
