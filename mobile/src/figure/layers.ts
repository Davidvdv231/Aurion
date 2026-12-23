// Prints columns of ink as a few paths, one per tone, instead of a gradient per day: a gradient
// for each of 45 days is slow to draw on a phone.

import { reachOf, type Shape } from "@/figure/density";

/** All ink of at least one tone. Layers lie on top of each other, darker ones over lighter ones. */
export interface InkLayer {
  opacity: number;
  path: string;
}

export interface InkColumn {
  left: number;
  width: number;
  /** Middle of the column, and half the height of its 80% range, in pixels. */
  middle: number;
  half: number;
  exposure: number;
}

const at = (value: number): string => value.toFixed(2);

/**
 * `tones` run from light to dark. Each layer adds what is missing between its own tone and the one
 * below, so neighbouring tones never show a seam.
 */
export function inkLayers(columns: readonly InkColumn[], shape: Shape, tones: readonly number[], top: number, bottom: number): InkLayer[] {
  return tones.map((tone, index) => {
    const below = index ? tones[index - 1] : 0;
    const from = index ? (tone + below) / 2 : 0;
    const blocks = columns.map(({ left, width, middle, half, exposure }) => {
      const reach = reachOf(shape, from, exposure) * half;
      const [high, low] = [Math.max(top, middle - reach), Math.min(bottom, middle + reach)];
      return low > high ? `M${at(left)} ${at(high)}h${at(width)}V${at(low)}h${at(-width)}z` : "";
    });
    return { opacity: Number((1 - (1 - tone) / (1 - below)).toFixed(4)), path: blocks.join("") };
  }).filter(({ path }) => path);
}
