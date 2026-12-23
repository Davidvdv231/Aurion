// The product's colours as numbers, for drawing on a canvas.

import { h } from "../dom.js";

const NAMES = ["page", "plate", "ink", "ink2", "ink3", "rule", "miss", "mark"];

/** "rgb(18, 27, 23)" as [18, 27, 23]. */
function parseColor(text) {
  return (text.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
}

export function mix(from, to, share) {
  return from.map((channel, index) => channel + (to[index] - channel) * share);
}

export function css(color, alpha = 1) {
  // A canvas reads "#121b17" faster, and solid colours are set many times in one frame.
  if (alpha === 1) return `#${color.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
  return `rgb(${color.map((channel) => Math.round(channel)).join(" ")} / ${alpha})`;
}

/** Every ink as it looks inside `element` now: a canvas cannot resolve light-dark() itself. */
export function readInks(element) {
  const probe = h("span", { hidden: true });
  element.append(probe);
  const inks = Object.fromEntries(
    NAMES.map((name) => {
      probe.style.color = `var(--${name})`;
      return [name, parseColor(getComputedStyle(probe).color)];
    }),
  );
  probe.remove();
  return inks;
}

/** Calls `listener` after the theme changes, by choice or with the system. Returns a stop function. */
export function onThemeChange(listener) {
  window.addEventListener("aurion:theme", listener);
  return () => window.removeEventListener("aurion:theme", listener);
}
