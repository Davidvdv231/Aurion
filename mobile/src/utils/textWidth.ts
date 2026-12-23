// How wide a line of the estimate typeface is. The app has to know before it draws: a price that is
// one letter too wide would otherwise break in the middle of the number.

/** Widths in thousandths of the type size, measured in Averia Serif Libre Light. */
const ADVANCES: Readonly<Record<string, number>> = {
  "0": 588, "1": 417, "2": 539, "3": 528, "4": 550, "5": 528, "6": 559, "7": 509, "8": 554, "9": 559,
  ".": 245, ",": 250, "$": 538, "€": 647, "£": 571, "¥": 656, " ": 253,
  a: 513, b: 561, c: 475, d: 574, e: 496, f: 360, g: 530, h: 594, i: 307, j: 286, k: 556, l: 299, m: 878,
  n: 602, o: 543, p: 579, q: 567, r: 429, s: 437, t: 363, u: 587, v: 535, w: 787, x: 540, y: 539, z: 480,
  A: 701, B: 642, C: 665, D: 739, E: 621, F: 583, G: 718, H: 785, I: 369, J: 396, K: 704, L: 592, M: 929,
  N: 777, O: 749, P: 619, Q: 759, R: 676, S: 562, T: 637, U: 745, V: 695, W: 998, X: 697, Y: 654, Z: 622,
};
/** Any other character counts as a wide one, so a line can turn out smaller than needed, never cut. */
const UNKNOWN = 900;
/** Room for rounding, and for a fallback font that runs a little wider. */
const SLACK = 0.97;

/** The width of a line in units of its type size. */
export function widthInEm(line: string): number {
  return [...line].reduce((sum, letter) => sum + (ADVANCES[letter] ?? UNKNOWN), 0) / 1000;
}

/** The largest type size at which every line fits, up to `largest`. */
export function fittingSize(lines: readonly string[], width: number, largest: number): number {
  return Math.min(largest, Math.floor((width * SLACK) / Math.max(...lines.map(widthInEm))));
}
