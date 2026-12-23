// The symbol and the drawn name, for a canvas. Both use the units of the 26-unit symbol.

import { NAME, SYMBOL } from "./timeline.js";

// The letters are drawn in a box of 172 by 48: twice the size of the name next to the symbol.
const LETTER_SCALE = NAME.width / 172;
const LETTERS = [
  { weight: 6.4, path: "M3.4 44 15.6 5.2h1.8L29.6 44M8.4 31.6h16.2" },
  { weight: 5.4, path: "M40.7 16v16.2a7.6 7.6 0 0 0 7.6 9.2c5 0 8.6-3.6 8.6-9M56.9 16v28" },
  { weight: 4.5, path: "M69.3 44V16M69.3 28.6c0-6.6 4-10.6 11-10.6" },
  { weight: 3.8, path: "M89.4 16v28", dot: [89.4, 7, 3.1] },
  { weight: 3.1, path: "M99 30a13.6 12.9 0 1 0 27.2 0a13.6 12.9 0 1 0-27.2 0" },
  { weight: 2.5, path: "M138.4 44V16M138.4 29.6c0-7.6 5-12.5 12.6-12.5s12.6 4.9 12.6 12.5V44" },
];

let outlines = null;

/** The name with its left at x and its middle at y. `strength(i)` fades each letter by itself. */
export function drawName(ctx, x, y, unit, strength) {
  outlines ??= LETTERS.map(({ path }) => new Path2D(path));
  const base = ctx.globalAlpha;
  const scale = unit * LETTER_SCALE;
  ctx.save();
  ctx.translate(x, y - (NAME.height / 2 + 0.5) * unit);
  ctx.scale(scale, scale);
  ctx.lineCap = "butt";
  ctx.lineJoin = "miter";
  ctx.miterLimit = 1.5;
  LETTERS.forEach(({ weight, dot }, index) => {
    ctx.globalAlpha = base * strength(index, LETTERS.length);
    if (ctx.globalAlpha === 0) return;
    ctx.lineWidth = weight;
    ctx.stroke(outlines[index]);
    if (!dot) return;
    ctx.beginPath();
    ctx.arc(...dot, 0, 2 * Math.PI);
    ctx.fill();
  });
  ctx.restore();
}

/** The symbol with its left at x and its middle at y. */
export function drawSymbol(ctx, x, y, unit) {
  ctx.fillRect(x + 1.6 * unit, y - (SYMBOL.lineWeight / 2) * unit, 7 * unit, SYMBOL.lineWeight * unit);
  for (const [left, width, height] of SYMBOL.bars) {
    ctx.fillRect(x + left * unit, y - (height / 2) * unit, width * unit, height * unit);
  }
}
