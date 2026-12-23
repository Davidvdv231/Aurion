// Reading a figure with a mouse or a finger, the same way on every figure.
//
// A mouse reads wherever it is, and stops when it leaves. A finger reads where it touches and keeps
// its reading when it is lifted. When the browser takes the touch over to scroll, the reading goes.

const isMouse = (event) => event.pointerType === "mouse";

export function placeIn(element, event) {
  const box = element.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}

/**
 * `read({ x, y }, { isChosen, isMouse })` gets a place in `element`. It is chosen when it was
 * pressed or dragged to, and not when a mouse only passes. Returns a function that stops reading.
 */
export function followPointer(element, { read, leave }) {
  const follow = (isChosen) => (event) => read(placeIn(element, event), { isChosen: isChosen(event), isMouse: isMouse(event) });
  const handlers = {
    // The start of a scroll looks like a touch, so a finger has chosen only once it moves or lifts.
    pointerdown: follow(isMouse),
    pointermove: follow((event) => !isMouse(event) || event.buttons > 0),
    pointerup: follow(() => true),
    pointerleave: (event) => isMouse(event) && leave(),
    pointercancel: () => leave(),
  };
  for (const [name, handler] of Object.entries(handlers)) element.addEventListener(name, handler);
  return () => {
    for (const [name, handler] of Object.entries(handlers)) element.removeEventListener(name, handler);
  };
}
