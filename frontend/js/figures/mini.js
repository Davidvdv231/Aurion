// One row of the market list: the last closes, then the range as columns of equal ink.
//
// Minis share one scale, so a wild asset looks wild next to a calm one. Only a mini whose line or
// range does not fit in it steps back until everything does.

import { put, s } from "../dom.js";
import { FITTED_SHAPE, halfWidth } from "./density.js";

/** What the height of a mini shows at least, as log(price / price): 0.45 up and down from its middle. */
export const SHOWN = 0.9;
/** Kept free above and below, in pixels, so that half of the line is not cut off there. */
const MARGIN = 2;
/** Ink of one column, in pixels of height at full black. The same for every day of every asset. */
const INK = 14;
/** The tones that are printed, one path each. Steps in pale ink are the easiest to see, so there they are smallest. */
const TONES = [0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.145, 0.17, 0.2, 0.23, 0.265, 0.3, 0.345, 0.39, 0.44, 0.5, 0.57, 0.65, 0.74, 0.84, 0.95];
const PADDING = 6;
const FORECAST_SHARE = 0.4;
const LEAST_COLUMN = 1.5;
/** Room kept around the 80% range, as a part of its width, for the paler ends of the columns. */
const CLEAR = 1.4;

/** Paths lie on top of each other, so each adds what is missing between its tone and the one below. */
const LAYERS = TONES.map((tone, index) => {
  const below = index ? TONES[index - 1] : 0;
  const from = index ? (tone + below) / 2 : 0;
  // The density at which one pixel of height is as dark as `from`: toneOf() turned around.
  return { density: -Math.log(1 - from) / INK, opacity: Number((1 - (1 - tone) / (1 - below)).toFixed(3)) };
});

/** Much faster than toFixed(), which matters for thousands of numbers. */
const tenth = (value) => Math.round(value * 10) / 10;

const SAMPLES = 200;
/** The density from the middle to the end of a column. It only falls, so it can be read backwards. */
const FALLING = Array.from({ length: SAMPLES + 1 }, (_, index) => FITTED_SHAPE.density((index / SAMPLES) * FITTED_SHAPE.outer));

/** How far from the middle, in 80% ranges, the density stays above `wanted`. */
function reachOf(wanted) {
  if (FALLING[0] <= wanted) return 0;
  if (FALLING[SAMPLES] >= wanted) return FITTED_SHAPE.outer;
  let [near, far] = [0, SAMPLES];
  while (far - near > 1) {
    const middle = (near + far) >> 1;
    if (FALLING[middle] > wanted) near = middle;
    else far = middle;
  }
  const part = (FALLING[near] - wanted) / (FALLING[near] - FALLING[far]);
  return ((near + part) / SAMPLES) * FITTED_SHAPE.outer;
}

/** The middle of the frame and how much of the price it shows, with the past and the range in it. */
function frameOf(moves, center, half, height) {
  const top = Math.max(...moves, center + half * CLEAR);
  const bottom = Math.min(...moves, center - half * CLEAR);
  return { middle: (top + bottom) / 2, shown: Math.max(SHOWN, ((top - bottom) * height) / (height - 2 * MARGIN)) };
}

/** The paths of one mini. Pure: a quote and a size in, path data out. */
export function layoutMini(quote, width, height, dpr = 1) {
  const { lower, upper, horizon_days: count } = quote.range;
  const last = quote.last_close;
  const moves = quote.spark.map((close) => Math.log(close / last));
  const half = halfWidth(lower, upper);
  const center = Math.log(Math.sqrt(lower * upper) / last);
  const { middle, shown } = frameOf(moves, center, half, height);
  const perLog = height / shown;
  const y = (move) => height / 2 - (move - middle) * perLog;

  const step = Math.max(1, Math.floor((((width - 2 * PADDING) * FORECAST_SHARE) / count) * dpr)) / dpr;
  const start = Math.round(width - PADDING - count * step);
  const column = tenth(step >= 3 ? step - 1 : step * 0.7);
  const pastStep = (start - PADDING - 2) / Math.max(1, moves.length - 1);
  const past = moves.map((move, index) => `${index ? "L" : "M"}${tenth(PADDING + index * pastStep)} ${tenth(y(move))}`).join("");

  const columns = Array.from({ length: count }, (_, index) => ({
    from: `M${Math.round((start + index * step) * 100) / 100} `,
    pixels: Math.max(LEAST_COLUMN / 2, half * Math.sqrt((index + 1) / count) * perLog),
  }));
  const layers = LAYERS.map(({ density, opacity }) => ({ opacity, d: columns.map(({ from, pixels }) => {
    const reach = reachOf(density * pixels) * pixels;
    if (reach === 0) return "";
    const [top, bottom] = [Math.max(0, y(center) - reach), Math.min(height, y(center) + reach)];
    return `${from}${tenth(top)}h${column}V${tenth(bottom)}h-${column}z`;
  }).join("") })).filter(({ d }) => d);
  return { past, layers };
}

const drawings = new WeakMap();
let sizes = null;

/** One observer for all minis. It reports sizes without forcing the page to be laid out again. */
function observe(element, draw) {
  sizes ??= new ResizeObserver((entries) => entries.forEach(({ target, contentRect }) => drawings.get(target)?.(contentRect)));
  drawings.set(element, draw);
  sizes.observe(element);
}

/** Draws one quote of /api/quotes. The row around it says the same in words. */
export function createMini(container, quote) {
  observe(container, ({ width, height }) => {
    if (width === 0 || height === 0) return;
    const { past, layers } = layoutMini(quote, width, height, window.devicePixelRatio || 1);
    put(container, s("svg", { class: "mini-svg", width, height, "aria-hidden": "true", focusable: "false" },
      layers.map(({ d, opacity }) => s("path", { class: "mini-ink", "fill-opacity": opacity, d })),
      s("path", { class: "mini-past", d: past })));
  });
  return {
    destroy() {
      sizes.unobserve(container);
      drawings.delete(container);
      put(container);
    },
  };
}
