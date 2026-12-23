// The camera of the relief, as pure functions.
//
// The block has x to the right (when a forecast was made), z towards the reader (days ahead) and y
// up (distance from the last price), all in the pixels of the flat map. The projection is parallel:
// nothing gets smaller with distance, so heights can be compared anywhere on the figure, and the
// view from straight above is exactly the flat map.

import { clamp, easeBoth, lerp } from "../numbers.js";

const RADIANS = Math.PI / 180;
const PICK_STEPS = 160;
const PICK_REFINEMENTS = 12;

/** Turning stays within these angles, in degrees, so the near edge stays near and labels fit. */
export const LIMITS = { yaw: [-50, 50], tilt: [26, 72], zoom: [1, 3] };
export const FROM_ABOVE = { yaw: 0, tilt: 0, zoom: 1 };
export const START = { yaw: 17, tilt: 54, zoom: 1 };
/** The change from the flat map to the relief: first it tilts, then the heights rise. */
export const CHANGE = { duration: 1400, turn: [0, 0.68], rise: [0.34, 1], labels: [0.72, 1] };

const within = (share, [from, to]) => clamp((share - from) / (to - from));

export function limit(pose) {
  return Object.fromEntries(Object.entries(LIMITS).map(([name, [low, high]]) => [name, clamp(pose[name], low, high)]));
}

/** A camera for a block of `size` {width, depth}, placed on the screen by `place` {x, y, scale}. */
export function camera({ yaw, tilt }, size, place) {
  return {
    ...size,
    ...place,
    cosYaw: Math.cos(yaw * RADIANS),
    sinYaw: Math.sin(yaw * RADIANS),
    cosTilt: Math.cos(tilt * RADIANS),
    sinTilt: Math.sin(tilt * RADIANS),
  };
}

/** A point of the block on the screen: [x, y]. */
export function project(view, x, y, z) {
  const across = x - view.width / 2;
  const near = z - view.depth / 2;
  const right = across * view.cosYaw - near * view.sinYaw;
  const forward = across * view.sinYaw + near * view.cosYaw;
  return [view.x + view.scale * right, view.y + view.scale * (forward * view.cosTilt - y * view.sinTilt)];
}

/** Where a screen point is when it lies at height y: the opposite of project(). */
export function unproject(view, screenX, screenY, y) {
  const right = (screenX - view.x) / view.scale;
  const forward = ((screenY - view.y) / view.scale + y * view.sinTilt) / view.cosTilt;
  return {
    x: right * view.cosYaw + forward * view.sinYaw + view.width / 2,
    z: forward * view.cosYaw - right * view.sinYaw + view.depth / 2,
  };
}

/** The place where the whole block just fits in `box`. `tops` are [x, y, z] along its surface. */
export function fit(pose, size, tops, box) {
  const plain = camera(pose, size, { x: 0, y: 0, scale: 1 });
  const base = [[0, 0, 0], [size.width, 0, 0], [0, 0, size.depth], [size.width, 0, size.depth]];
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const point of [...base, ...tops]) {
    const [x, y] = project(plain, ...point);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const scale = Math.min((box.right - box.left) / (right - left), (box.bottom - box.top) / (bottom - top));
  return {
    scale,
    x: (box.left + box.right) / 2 - (scale * (left + right)) / 2,
    y: (box.top + box.bottom) / 2 - (scale * (top + bottom)) / 2,
  };
}

/** Zoom around a point that stays where it is on the screen. */
export function zoomed(place, zoom, [screenX, screenY]) {
  return {
    scale: place.scale * zoom,
    x: screenX + (place.x - screenX) * zoom,
    y: screenY + (place.y - screenY) * zoom,
  };
}

/** One moment of the change between flat (0) and relief (1). */
export function changeAt(share) {
  const turn = easeBoth(within(share, CHANGE.turn));
  return { turn, rise: easeBoth(within(share, CHANGE.rise)), labels: within(share, CHANGE.labels) };
}

/** Between two poses with their places. Scales change by equal ratios. */
export function betweenViews(from, to, share) {
  return {
    pose: {
      // Tilting makes room above and below, and only then is there room to turn.
      yaw: lerp(from.pose.yaw, to.pose.yaw, share ** 2),
      tilt: lerp(from.pose.tilt, to.pose.tilt, share),
    },
    place: {
      x: lerp(from.place.x, to.place.x, share),
      y: lerp(from.place.y, to.place.y, share),
      scale: from.place.scale * (to.place.scale / from.place.scale) ** share,
    },
  };
}

/**
 * The point of the surface under a screen point, or null beside the block. Walks along the line of
 * sight from the reader into the block until it goes under the surface.
 */
export function pick(view, heightAt, highest, screenX, screenY) {
  const isUnder = (y) => {
    const { x, z } = unproject(view, screenX, screenY, y);
    return contains(view, x, z) && heightAt(x, z) >= y;
  };
  let above = highest;
  for (let step = 0; step <= PICK_STEPS; step += 1) {
    const y = highest * (1 - step / PICK_STEPS);
    if (isUnder(y)) return unproject(view, screenX, screenY, refine(isUnder, y, above));
    above = y;
  }
  return null;
}

function contains({ width, depth }, x, z) {
  return x >= 0 && x <= width && z >= 0 && z <= depth;
}

function refine(isUnder, under, above) {
  let [low, high] = [under, above];
  for (let step = 0; step < PICK_REFINEMENTS; step += 1) {
    const middle = (low + high) / 2;
    if (isUnder(middle)) low = middle;
    else high = middle;
  }
  return low;
}
