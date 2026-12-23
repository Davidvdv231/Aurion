// The small figure in a list row, by the rules of frontend/js/figures/mini.js. They share one scale,
// so a wild asset looks wild next to a calm one. Only a figure whose line or range does not fit in
// it steps back until everything does.

import type { Quote } from "@/api/types";
import { FITTED_SHAPE, halfWidth } from "@/figure/density";
import { inkLayers, type InkLayer } from "@/figure/layers";
import { linePath } from "@/figure/plate";
import type { Point } from "@/figure/scale";

/** What the height shows at least, as log(price / price): 0.45 up and down from its middle. */
const SHOWN = 0.9;
/** Kept free above and below, so that half of the line is not cut off there. */
const MARGIN = 2;
/** Ink of one column, in pixels of height at full black. The same for every day of every asset. */
const INK = 14;
/** The tones that are printed. Steps in pale ink are the easiest to see, so there they are smallest. */
const TONES = [0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.145, 0.17, 0.2, 0.23, 0.265, 0.3, 0.345, 0.39, 0.44, 0.5, 0.57, 0.65, 0.74, 0.84, 0.95];
const PADDING = 6;
const FORECAST_SHARE = 0.4;
const LEAST_HALF = 0.75;
/** Room kept around the 80% range, as a part of its width, for the paler ends of the columns. */
const CLEAR = 1.4;

type MiniQuote = Pick<Quote, "spark" | "last_close" | "range">;

export interface MiniLayout {
  line: string;
  ink: InkLayer[];
}

/** The middle of the frame and how much of the price it shows, with the past and the range in it. */
function frameOf(moves: readonly number[], center: number, half: number, height: number): { middle: number; shown: number } {
  const top = Math.max(...moves, center + half * CLEAR);
  const bottom = Math.min(...moves, center - half * CLEAR);
  return { middle: (top + bottom) / 2, shown: Math.max(SHOWN, ((top - bottom) * height) / (height - 2 * MARGIN)) };
}

/** `pixels` is how many device pixels one point has, so that columns end on whole ones. */
export function layoutMini({ spark, last_close: last, range }: MiniQuote, width: number, height: number, pixels = 1): MiniLayout {
  const { lower, upper, horizon_days: count } = range;
  const moves = spark.map((close) => Math.log(close / last));
  const half = halfWidth(lower, upper);
  const center = Math.log(Math.sqrt(lower * upper) / last);
  const { middle, shown } = frameOf(moves, center, half, height);
  const perLog = height / shown;
  const y = (move: number) => height / 2 - (move - middle) * perLog;

  const step = Math.max(1, Math.floor((((width - 2 * PADDING) * FORECAST_SHARE) / count) * pixels)) / pixels;
  const start = Math.round(width - PADDING - count * step);
  const pastStep = (start - PADDING - 2) / Math.max(1, moves.length - 1);
  const columns = Array.from({ length: count }, (_, index) => {
    const height80 = Math.max(LEAST_HALF, half * Math.sqrt((index + 1) / count) * perLog);
    return { left: start + index * step, width: step >= 3 ? step - 1 : step * 0.7, middle: y(center), half: height80, exposure: INK / height80 };
  });
  return {
    line: linePath(moves.map((move, index): Point => [PADDING + index * pastStep, y(move)])),
    ink: inkLayers(columns, FITTED_SHAPE, TONES, 0, height),
  };
}
