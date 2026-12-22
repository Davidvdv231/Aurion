// Moves numbers from where they are now to where they should be, one frame at a time.
//
// The plate is scaled so strongly that a browser blurs it when it animates a CSS transform.
// Setting the transform on every frame keeps the lines sharp.

import { reducedMotion } from "../dom.js";

/** The same curve as --ease-out. */
export const easeOut = (progress) => 1 - (1 - Math.min(1, Math.max(0, progress))) ** 5;

const between = (from, to, share) => from + (to - from) * share;

/** Every number and list of numbers in `to`, part of the way from `from`. New list items start in place. */
export function blend(from, to, share) {
  return Object.fromEntries(Object.entries(to).map(([key, value]) => [key, Array.isArray(value)
    ? value.map((item, index) => between(from[key][index] ?? item, item, share))
    : between(from[key], value, share)]));
}

export const mayMove = () => !reducedMotion() && !document.hidden;

/** Calls `draw(milliseconds since start)` on every frame until it returns false. */
export function createTicker(draw) {
  let frame = 0;
  const tick = (now) => { frame = draw(now) ? requestAnimationFrame(tick) : 0; };
  return {
    start() { frame ||= requestAnimationFrame(tick); },
    stop() {
      cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
