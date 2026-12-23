import { linePath } from "@/figure/plate";

const INSET = 2;

/** What followed one period: returns from its last close, on the scale that all periods share. */
export function sparkPath(path: readonly number[], { low, high }: { low: number; high: number }, width: number, height: number) {
  const y = (move: number) => INSET + ((high - move) / (high - low || 1)) * (height - INSET * 2);
  const step = width / path.length;
  const points = [0, ...path].map((move, index) => [index * step, y(move)] as const);
  return { line: linePath(points), zero: linePath([[0, y(0)], [width, y(0)]]) };
}
