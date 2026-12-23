// The flat map: when each forecast was made against how many days ahead, one cell per tested day.

import { css, mix } from "./inks.js";
import { EDGE, isMiss } from "./measures.js";

/** How much ink lies on a move of 0 to 25%, 25 to 50% and so on, of the way to the edge. */
export const TONES = [0.03, 0.15, 0.29, 0.44];
/** A miss below the range: this much ink under its stripes. */
export const PALE = 0.36;
/** A miss above the range: this much ink is left in the thin lines that cut through it the other way. */
export const CUT = 0.35;
/**
 * Pixels from one stripe to the next, how much of that a stripe takes, and how far it moves aside for
 * each pixel down. The shaders of the relief hold the same numbers.
 */
const STRIPES = { above: { pitch: 9, share: 0.16, slope: 1 }, below: { pitch: 6, share: 0.5, slope: -1 } };

/** The colours of the map and of the relief, from the inks of the theme. */
export function mapColors(inks) {
  const isLight = inks.page[1] > inks.ink[1];
  return {
    tones: TONES.map((share) => mix(inks.plate, inks.ink, share)),
    miss: inks.miss,
    missPale: mix(inks.plate, inks.miss, PALE),
    missCut: mix(inks.plate, inks.miss, CUT),
    mark: inks.mark,
    light: isLight ? inks.page : inks.ink,
    shade: isLight ? inks.ink : inks.page,
    sheet: inks.page,
    rim: inks.ink,
  };
}

export const toneIndex = (move) => Math.min(TONES.length - 1, Math.floor((Math.abs(move) / EDGE) * TONES.length));

/** Neighbouring tests with the same `kindOf(move)`, row after row, as { row, from, to, kind }. */
export function runsOf(moves, kindOf) {
  return moves[0].flatMap((_, row) => {
    const runs = [];
    moves.forEach((test, column) => {
      const kind = kindOf(test[row]);
      const last = runs.at(-1);
      if (last?.kind === kind) last.to = column;
      else runs.push({ row, from: column, to: column, kind });
    });
    return runs;
  });
}

/** Paints the map in the box {left, top, width, depth}, as shapes: those stay sharp on paper. */
export function paintMap(ctx, moves, colors, { left, top, width, depth }, ratio) {
  const [columns, rows] = [moves.length, moves[0].length];
  // Whole pixels of the screen, so that no seams show between the cells.
  const snap = (value) => Math.round(value * ratio) / ratio;
  const x = (column) => snap(left + (column / columns) * width);
  const y = (row) => snap(top + (row / rows) * depth);
  const box = ({ row, from, to }) => [x(from), y(row), x(to + 1) - x(from), y(row + 1) - y(row)];
  const paints = [...colors.tones, colors.miss, colors.missPale].map((color) => css(color));
  const [above, below] = [colors.tones.length, colors.tones.length + 1];
  const kindOf = (move) => (isMiss(move) ? (move > 0 ? above : below) : toneIndex(move));

  const runs = runsOf(moves, kindOf);
  for (const run of runs) {
    ctx.fillStyle = paints[run.kind];
    ctx.fillRect(...box(run));
  }
  for (const [kind, color, stripes] of [[above, colors.missCut, STRIPES.above], [below, colors.miss, STRIPES.below]]) {
    ctx.save();
    ctx.beginPath();
    for (const run of runs) if (run.kind === kind) ctx.rect(...box(run));
    ctx.clip();
    drawStripes(ctx, css(color), { left, top, width, depth }, stripes);
    ctx.restore();
  }
}

function drawStripes(ctx, color, { left, top, width, depth }, { pitch, share, slope }) {
  const reach = Math.ceil(depth / pitch) * pitch;
  ctx.beginPath();
  for (let start = -reach; start < width + reach; start += pitch) {
    ctx.moveTo(left + start, top);
    ctx.lineTo(left + start + slope * depth, top + depth);
  }
  ctx.lineWidth = (pitch * share) / Math.SQRT2;
  ctx.strokeStyle = color;
  ctx.stroke();
}
