// Scales, ticks and dashes: numbers in, numbers out. The same rules as frontend/js/figures/scale.js.

const LINEAR_STEPS = [1, 2, 5];
const MANTISSAS = [[1, 1.5, 2, 3, 4, 5, 7], [1, 2, 5], [1, 3], [1]];
/** A price far from 1 carries rounding noise in its last digits. */
const TIDY_DIGITS = 10;

export type Point = readonly [number, number];

const tidy = (value: number) => Number(value.toPrecision(TIDY_DIGITS));

function linearTicks(low: number, high: number, step: number): number[] {
  const first = Math.ceil(low / step - 1e-9);
  const last = Math.floor(high / step + 1e-9);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => tidy((first + index) * step));
}

function decadeTicks(low: number, high: number, mantissas: readonly number[]): number[] {
  const first = Math.floor(Math.log10(low));
  const decades = Math.floor(Math.log10(high)) - first + 1;
  return Array.from({ length: decades }, (_, index) => mantissas.map((mantissa) => tidy(mantissa * 10 ** (first + index))))
    .flat().filter((value) => value >= low && value <= high);
}

/**
 * Round prices for the axis, as many as fit with `gap` pixels between them. Even steps where the
 * prices lie close together, 1-2-5 steps where they span a wide range.
 */
export function priceTicks(low: number, high: number, height: number, gap: number): number[] {
  if (!(high > low && low > 0)) return [];
  const perLog = height / Math.log(high / low);
  const magnitude = Math.floor(Math.log10(high - low));
  const steps = [magnitude - 1, magnitude].flatMap((power) => LINEAR_STEPS.map((step) => step * 10 ** power));
  const options = [
    ...steps.map((step) => linearTicks(low, high, step)),
    ...MANTISSAS.map((mantissas) => decadeTicks(low, high, mantissas)),
  ];
  const fits = (ticks: number[]) => ticks.every((tick, index) => index === 0 || Math.log(tick / ticks[index - 1]) * perLog >= gap);
  return options.filter(fits).reduce((best, ticks) => (ticks.length > best.length ? ticks : best), []);
}

const decimalsOf = (value: number) => (value.toFixed(12).replace(/0+$/, "").split(".")[1] ?? "").length;

/** One number of decimals for a whole axis: "$340", "$0.045", "CHF 12.50". */
export function tickDecimals(ticks: readonly number[]): number {
  const decimals = Math.max(0, ...ticks.map(decimalsOf));
  return decimals === 1 ? 2 : decimals;
}

export function lengthOf(points: readonly Point[]): number {
  return points.slice(1).reduce((sum, [x, y], index) => sum + Math.hypot(x - points[index][0], y - points[index][1]), 0);
}

export interface Dash {
  pattern: [number, number];
  offset: number;
}

const DOTTED: Dash = { pattern: [2, 5], offset: 0 };

/**
 * Dashes that ink exactly the share of a line that its range held on test days. The line starts and
 * ends half way through a dash, so a whole number of them fits. A range without tests is dotted.
 */
export function dashFor(length: number, held: number | null, period: number): Dash {
  if (held === null) return DOTTED;
  const exact = length / Math.max(1, Math.round(length / period));
  const drawn = exact * Math.min(1, Math.max(0, held));
  return { pattern: [drawn, exact - drawn], offset: drawn / 2 };
}
