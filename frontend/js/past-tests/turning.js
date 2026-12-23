// Turning the relief by dragging, pinching and the keyboard, and telling a click from a drag.

import { followPointer, placeIn } from "../pointer.js";

const DEGREES_PER_PIXEL = 0.28;
export const DEGREES_PER_KEY = 5;
const ZOOM_PER_KEY = 1.2;
// A finger or mouse that moves less than this has clicked.
const CLICK_DISTANCE = 6;

const KEYS = {
  ArrowLeft: { yaw: DEGREES_PER_KEY },
  ArrowRight: { yaw: -DEGREES_PER_KEY },
  ArrowUp: { tilt: -DEGREES_PER_KEY },
  ArrowDown: { tilt: DEGREES_PER_KEY },
  "+": { zoom: ZOOM_PER_KEY },
  "=": { zoom: ZOOM_PER_KEY },
  "-": { zoom: 1 / ZOOM_PER_KEY },
};

const apart = ([first, second]) => Math.hypot(first.x - second.x, first.y - second.y);

/**
 * Listens on `element`. `turn({ yaw, tilt, zoom })` gets steps in degrees and a zoom factor,
 * `point(x, y, isClick)` a place to read, and `leave()` that the mouse has gone. `isTurnable()`
 * says whether there is something to turn. Returns a function that stops listening.
 */
export function listen(element, { turn, point, leave, isTurnable }) {
  const down = new Map();
  let travelled = 0;
  let span = 0;

  // On the relief a press or a finger turns, so there only a passing mouse reads.
  const stopReading = followPointer(element, {
    read: ({ x, y }, { isChosen, isMouse }) => (isTurnable() && (isChosen || !isMouse) ? undefined : point(x, y, isChosen)),
    leave,
  });

  const handlers = {
    pointerdown(event) {
      if (event.button > 0 || !isTurnable()) return;
      down.set(event.pointerId, placeIn(element, event));
      travelled = down.size > 1 ? CLICK_DISTANCE : 0;
      if (down.size === 2) span = apart([...down.values()]);
      element.setPointerCapture(event.pointerId);
    },
    pointermove(event) {
      const before = down.get(event.pointerId);
      if (!before) return;
      const now = placeIn(element, event);
      down.set(event.pointerId, now);
      travelled += Math.hypot(now.x - before.x, now.y - before.y);
      if (down.size === 2) {
        const next = apart([...down.values()]);
        if (span > 0) turn({ zoom: next / span });
        span = next;
      } else if (travelled >= CLICK_DISTANCE) {
        turn({ yaw: (before.x - now.x) * DEGREES_PER_PIXEL, tilt: (before.y - now.y) * DEGREES_PER_PIXEL });
      }
    },
    pointerup(event) {
      const { x, y } = placeIn(element, event);
      if (down.delete(event.pointerId) && travelled < CLICK_DISTANCE) point(x, y, true);
    },
    pointercancel: (event) => down.delete(event.pointerId),
    wheel(event) {
      // A pinch on a touchpad arrives as a wheel with ctrl. Plain scrolling stays with the page.
      if (!event.ctrlKey || !isTurnable()) return;
      event.preventDefault();
      turn({ zoom: Math.exp(-event.deltaY / 150) });
    },
    keydown(event) {
      const step = KEYS[event.key];
      if (!step || !isTurnable() || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      turn(step);
    },
  };
  for (const [name, handler] of Object.entries(handlers)) element.addEventListener(name, handler, { passive: false });
  return () => {
    stopReading();
    for (const [name, handler] of Object.entries(handlers)) element.removeEventListener(name, handler);
  };
}
