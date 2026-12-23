// 100 marks in ten groups of ten, so that a number out of 100 can be counted.

const MARKS = 100;
const GROUP = 10;
const GROUP_GAP = 3;
const MARK_SHARE = 0.56;
const HELD_TOP = 8;
const MISSED_SHARE = 0.36;
const POINTER = 4;

export interface TallyPaths {
  held: string;
  missed: string;
  /** A small pointer above the last mark that should have held. */
  target: string;
}

const at = (value: number) => value.toFixed(2);

export function tallyPaths(held: number, target: number, width: number, height: number): TallyPaths {
  const step = (width - GROUP_GAP * (MARKS / GROUP - 1)) / MARKS;
  const left = (index: number) => index * step + Math.floor(index / GROUP) * GROUP_GAP;
  const mark = (index: number, top: number) => `M${at(left(index))} ${at(top)}h${at(step * MARK_SHARE)}V${height}h${at(-step * MARK_SHARE)}z`;
  const missedTop = height - (height - HELD_TOP) * MISSED_SHARE;
  const all = Array.from({ length: MARKS }, (_, index) => index);
  const tip = left(target - 1) + step * MARK_SHARE / 2;
  return {
    held: all.slice(0, held).map((index) => mark(index, HELD_TOP)).join(""),
    missed: all.slice(held).map((index) => mark(index, missedTop)).join(""),
    target: `M${at(tip - POINTER)} 0h${POINTER * 2}L${at(tip)} ${POINTER + 1}z`,
  };
}
