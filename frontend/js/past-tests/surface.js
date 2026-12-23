// The past tests as a surface: one row per day ahead, one column per test. Pure functions.

import { EDGE } from "./measures.js";

/** Moves as numbers where 1 is the edge of the range, row after row, for a texture and for reading. */
export function surfaceOf(moves) {
  const columns = moves.length;
  const rows = moves[0].length;
  const values = new Float32Array(columns * rows);
  let highest = 1;
  moves.forEach((test, column) => {
    test.forEach((move, row) => {
      values[row * columns + column] = move / EDGE;
      highest = Math.max(highest, Math.abs(move) / EDGE);
    });
  });
  return { columns, rows, values, highest };
}

/** The signed distance at a point between tests and days, in cells. Cell centres are at .5. */
export function valueAt({ columns, rows, values }, column, row) {
  const [x, y] = [column - 0.5, row - 0.5];
  const left = Math.min(columns - 1, Math.max(0, Math.floor(x)));
  const top = Math.min(rows - 1, Math.max(0, Math.floor(y)));
  const right = Math.min(columns - 1, left + 1);
  const bottom = Math.min(rows - 1, top + 1);
  const across = Math.min(1, Math.max(0, x - left));
  const down = Math.min(1, Math.max(0, y - top));
  const upper = values[top * columns + left] * (1 - across) + values[top * columns + right] * across;
  const lower = values[bottom * columns + left] * (1 - across) + values[bottom * columns + right] * across;
  return upper * (1 - down) + lower * down;
}

/** Points that decide how large the relief is on the screen: the misses and the scale of heights. */
export function outline(surface, size, unit) {
  const scale = Math.max(2, Math.floor(surface.highest)) * unit;
  const points = [[0, scale, size.depth], [size.width, scale, size.depth]];
  for (let row = 0; row < surface.rows; row += 1) {
    for (let column = 0; column < surface.columns; column += 1) {
      const height = Math.abs(surface.values[row * surface.columns + column]);
      if (height <= 1) continue;
      points.push([((column + 0.5) / surface.columns) * size.width, height * unit, ((row + 0.5) / surface.rows) * size.depth]);
    }
  }
  return points;
}
