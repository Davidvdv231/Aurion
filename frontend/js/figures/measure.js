// How wide a text will be, before it is drawn.

export const FAMILIES = {
  measured: '"Overpass", "Segoe UI", system-ui, sans-serif',
  estimate: '"Averia Serif Libre", Georgia, serif',
};
const USED = ["400 14px Overpass", "700 14px Overpass", '300 32px "Averia Serif Libre"'];

const NORMAL_TEXT = 16;

let context = null;

/** How much larger than normal the reader wants text. A figure is never laid out narrower than `least`. */
export function textScale(width, least) {
  const wanted = parseFloat(getComputedStyle(document.documentElement).fontSize) / NORMAL_TEXT;
  return Math.max(1, Math.min(wanted, width / least));
}

export function measureText(text, { size, weight = 400, family = "measured" }) {
  context ??= document.createElement("canvas").getContext("2d");
  context.font = `${weight} ${size}px ${FAMILIES[family]}`;
  return context.measureText(text).width;
}

/** Runs `redraw` once if a font was still on its way. Returns a function that cancels it. */
export function whenFontsArrive(redraw) {
  if (USED.every((font) => document.fonts.check(font))) return () => {};
  let wanted = true;
  Promise.allSettled(USED.map((font) => document.fonts.load(font))).then(() => wanted && redraw());
  return () => { wanted = false; };
}
