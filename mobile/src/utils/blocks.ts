// Which rows of a long list to ask for: whole requests, for what has been in view.

import { MAX_QUOTES } from "@/api/client";

/** How far below the screen the rows are already asked for. */
const ROWS_AHEAD = 3;

const blockOf = (place: number) => Math.floor(place / MAX_QUOTES);

/** The blocks around these places in front of the ones seen `before`. The same list when nothing changes. */
export function blocksInView(before: readonly number[], places: readonly number[]): readonly number[] {
  if (places.length === 0) return before;
  const first = blockOf(Math.min(...places));
  const last = blockOf(Math.max(...places) + ROWS_AHEAD);
  const inView = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  if (inView.every((block, index) => before[index] === block)) return before;
  return [...inView, ...before.filter((block) => !inView.includes(block))];
}

export const inBlocks = <T>(items: readonly T[], blocks: readonly number[]): T[] =>
  blocks.flatMap((block) => items.slice(block * MAX_QUOTES, (block + 1) * MAX_QUOTES));
