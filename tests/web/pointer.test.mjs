import assert from "node:assert/strict";
import { test } from "node:test";

import { followPointer } from "../../frontend/js/pointer.js";

/** A figure at (100, 50) on the page, and a log of what was read on it. */
function figure() {
  const element = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 100, top: 50 }) });
  const log = [];
  const stop = followPointer(element, {
    read: ({ x, y }, { isChosen }) => log.push(`${x},${y}${isChosen ? " chosen" : ""}`),
    leave: () => log.push("left"),
  });
  const send = (type, pointerType, more = {}) =>
    element.dispatchEvent(Object.assign(new Event(type), { pointerType, clientX: 130, clientY: 60, buttons: 0, ...more }));
  return { log, send, stop };
}

test("a mouse reads where it is, chooses with a press, and stops when it leaves", () => {
  const { log, send } = figure();
  send("pointermove", "mouse");
  send("pointerdown", "mouse", { buttons: 1 });
  send("pointerleave", "mouse");
  assert.deepEqual(log, ["30,10", "30,10 chosen", "left"]);
});

test("a finger keeps its reading when it is lifted", () => {
  const { log, send } = figure();
  send("pointerdown", "touch");
  send("pointerup", "touch");
  send("pointerleave", "touch");
  assert.deepEqual(log, ["30,10", "30,10 chosen"]);
});

test("the reading goes when the browser takes a touch over to scroll", () => {
  const { log, send } = figure();
  send("pointerdown", "touch");
  send("pointercancel", "touch");
  assert.deepEqual(log, ["30,10", "left"]);
});

test("nothing is read after it was stopped", () => {
  const { log, send, stop } = figure();
  stop();
  send("pointermove", "mouse");
  assert.deepEqual(log, []);
});
