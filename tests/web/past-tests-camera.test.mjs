import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CHANGE, FROM_ABOVE, LIMITS, START, camera, changeAt, limit, pick, project, unproject, zoomed,
} from "../../frontend/js/past-tests/camera.js";
import { flatView, frameOf, heightOf, reliefBox, viewAt } from "../../frontend/js/past-tests/frame.js";
import { outline, surfaceOf, valueAt } from "../../frontend/js/past-tests/surface.js";
import { fixture } from "./helpers/fixtures.mjs";

const WIDTHS = [288, 343, 680, 800, 853, 1280, 1800];
const POSES = [START, { yaw: -50, tilt: 26, zoom: 1 }, { yaw: 0, tilt: 72, zoom: 1 }, { yaw: 50, tilt: 72, zoom: 1 }];
const surface = surfaceOf(fixture("range-history").moves);
const near = (actual, expected, slack = 1e-6) => assert.ok(Math.abs(actual - expected) <= slack, `${actual} is not ${expected}`);

function cornersOf({ width, depth }) {
  return [[0, 0, 0], [width, 0, 0], [0, 0, depth], [width, 0, depth]];
}

test("seen from above the camera gives exactly the flat map", () => {
  for (const width of WIDTHS) {
    const frame = frameOf(width);
    const { pose, place } = flatView(frame);
    const view = camera(pose, frame.flat, place);
    const [x, y] = project(view, 12, 40, 34);
    near(x, frame.flat.left + 12);
    near(y, frame.flat.top + 34);
  }
});

test("unproject is the opposite of project at any height", () => {
  for (const pose of POSES) {
    const view = camera(pose, { width: 700, depth: 300 }, { x: 400, y: 200, scale: 0.8 });
    const { x, z } = unproject(view, ...project(view, 123, 45, 210), 45);
    near(x, 123);
    near(z, 210);
  }
});

test("the relief stays inside its box from every side", () => {
  for (const width of WIDTHS) {
    const frame = frameOf(width);
    const height = heightOf(frame, surface);
    const tops = outline(surface, frame.flat, height);
    for (const pose of POSES) {
      const box = reliefBox(frame, pose.yaw);
      const { camera: view } = viewAt(frame, pose, 1, tops, [0, 0, 0]);
      for (const point of [...cornersOf(frame.flat), ...tops]) {
        const [x, y] = project(view, ...point);
        assert.ok(x >= box.left - 0.01 && x <= box.right + 0.01, `x ${x} at ${width}`);
        assert.ok(y >= box.top - 0.01 && y <= box.bottom + 0.01, `y ${y} at ${width}`);
      }
    }
  }
});

test("nothing leaves the screen while the map turns into the relief", () => {
  for (const width of WIDTHS) {
    const frame = frameOf(width);
    const height = heightOf(frame, surface);
    const tops = outline(surface, frame.flat, height);
    for (let share = 0; share <= 1; share += 0.05) {
      const { camera: view, rise } = viewAt(frame, START, share, tops, [0, 0, 0]);
      for (const [x, y, z] of [...cornersOf(frame.flat), ...tops]) {
        const [left, top] = project(view, x, y * rise, z);
        assert.ok(left >= -0.5 && left <= width + 0.5 && top >= -0.5 && top <= frame.screen.height + 0.5, `${width} at ${share}`);
      }
    }
  }
});

test("the change starts flat, ends raised, and shows labels only near its end", () => {
  assert.deepEqual(changeAt(0), { turn: 0, rise: 0, labels: 0 });
  assert.deepEqual(changeAt(1), { turn: 1, rise: 1, labels: 1 });
  assert.equal(changeAt(CHANGE.turn[1]).labels, 0);
});

test("the room beside the relief changes sides without a jump", () => {
  const frame = frameOf(800);
  let last = reliefBox(frame, -20);
  for (let yaw = -20; yaw <= 20; yaw += 0.5) {
    const box = reliefBox(frame, yaw);
    assert.ok(Math.abs(box.left - last.left) < 3 && Math.abs(box.right - last.right) < 3);
    last = box;
  }
  assert.ok(reliefBox(frame, 20).left > reliefBox(frame, -20).left);
});

test("turning stops at its limits", () => {
  assert.deepEqual(limit({ yaw: 400, tilt: -9, zoom: 9 }), { yaw: LIMITS.yaw[1], tilt: LIMITS.tilt[0], zoom: LIMITS.zoom[1] });
  assert.deepEqual(limit(START), START);
  assert.ok(FROM_ABOVE.tilt < LIMITS.tilt[0]);
});

test("zooming keeps its point in place", () => {
  const size = { width: 700, depth: 300 };
  const place = { x: 400, y: 200, scale: 0.8 };
  const at = project(camera(START, size, place), 500, 20, 100);
  const after = project(camera(START, size, zoomed(place, 2.5, at)), 500, 20, 100);
  near(after[0], at[0]);
  near(after[1], at[1]);
});

test("pointing finds the cell that is drawn there", () => {
  const frame = frameOf(1280);
  const height = heightOf(frame, surface);
  const { flat } = frame;
  const heightAt = (x, z) => Math.abs(valueAt(surface, (x / flat.width) * surface.columns, (z / flat.depth) * surface.rows)) * height;
  const { camera: view } = viewAt(frame, START, 1, outline(surface, flat, height), [0, 0, 0]);
  const highest = surface.highest * height;

  // Nothing stands before the front wall, so pointing at it finds the test that ends there.
  for (let column = 0; column < surface.columns; column += 7) {
    const x = ((column + 0.5) / surface.columns) * flat.width;
    const middle = heightAt(x, flat.depth) / 2;
    if (middle < 4) continue;
    const found = pick(view, heightAt, highest, ...project(view, x, middle, flat.depth - 0.01));
    near(found.x, x, flat.width / surface.columns);
    near(found.z, flat.depth, (2 * flat.depth) / surface.rows);
  }
  assert.equal(pick(view, heightAt, highest, 2, 2), null);
});
