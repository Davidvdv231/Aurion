import { linePath, xOf, yOf, type PlateLayout } from "@/figure/plate";

type Point = readonly [number, number];

/**
 * The price after the forecast, cut where it crosses the lower edge, so the part that proved the
 * range wrong can have its own colour. `prices` starts with the last close.
 */
export function insideAndOutside(layout: PlateLayout, prices: readonly number[], lower: readonly number[]) {
  const edges = [prices[0], ...lower];
  const inside: Point[][] = [];
  const outside: Point[][] = [];
  const isOut = (day: number) => prices[day] < edges[day];
  for (let day = 1; day < prices.length; day += 1) {
    const from: Point = [xOf(layout, day - 1), yOf(layout, prices[day - 1])];
    const to: Point = [xOf(layout, day), yOf(layout, prices[day])];
    if (isOut(day) === isOut(day - 1)) {
      (isOut(day) ? outside : inside).push([from, to]);
      continue;
    }
    const [gapBefore, gapAfter] = [prices[day - 1] - edges[day - 1], prices[day] - edges[day]];
    const share = gapBefore / (gapBefore - gapAfter);
    const crossing: Point = [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
    (isOut(day - 1) ? outside : inside).push([from, crossing]);
    (isOut(day) ? outside : inside).push([crossing, to]);
  }
  const join = (pieces: Point[][]) => pieces.map(linePath).join("");
  return { inside: join(inside), outside: join(outside) };
}
