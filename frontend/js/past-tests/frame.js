// Sizes of the figure for a given width, and the cameras that belong to it. Pure functions.

import { clamp, lerp } from "../numbers.js";
import { FROM_ABOVE, betweenViews, camera, changeAt, fit, project, zoomed } from "./camera.js";

const NARROW = 560;
// Below this width the turning buttons do not fit beside the legend and lie over the relief.
const TIGHT = 1360;
// Room beside the relief: the heights have the longer names and stand on the side that is nearer.
const WIDE_ROOM = { heights: 132, days: 104 };
const NARROW_ROOM = { heights: 72, days: 26 };
const ROOM_ABOVE = 12;
const ROOM_FOR_BUTTONS = 60;
const ROOM_BELOW = 34;
// The labels change sides at 0 degrees, and the room for them moves over within these degrees.
const SIDE_CHANGE = 12;
const FLAT_MARGIN = { left: 30, right: 2, top: 26, bottom: 36 };

/** The screen in pixels, and the box of the flat map. */
export function frameOf(width) {
  const isNarrow = width < NARROW;
  const height = isNarrow ? 380 : Math.round(clamp(width * 0.5, 360, 540));
  const flat = {
    left: FLAT_MARGIN.left,
    top: FLAT_MARGIN.top,
    width: width - FLAT_MARGIN.left - FLAT_MARGIN.right,
    depth: height - FLAT_MARGIN.top - FLAT_MARGIN.bottom,
  };
  return { screen: { width, height }, isNarrow, isTight: width < TIGHT, flat };
}

/** The box the relief has to fit in when it is turned by `yaw` degrees. */
export function reliefBox({ screen, isNarrow, isTight }, yaw) {
  const { heights, days } = isNarrow ? NARROW_ROOM : WIDE_ROOM;
  const share = clamp(0.5 + yaw / (2 * SIDE_CHANGE));
  return {
    left: lerp(days, heights, share),
    right: screen.width - lerp(heights, days, share),
    top: isTight ? ROOM_FOR_BUTTONS : ROOM_ABOVE,
    bottom: screen.height - ROOM_BELOW,
  };
}

/** Pixels from the last price to the edge of the range: low enough for the highest miss to fit. */
export function heightOf({ flat }, { highest }) {
  return clamp((0.62 * flat.depth) / highest, 0.12 * flat.depth, 0.26 * flat.depth);
}

export function flatView({ flat }) {
  return { pose: FROM_ABOVE, place: { x: flat.left + flat.width / 2, y: flat.top + flat.depth / 2, scale: 1 } };
}

/**
 * The camera at one moment. `share` is 0 for the flat map and 1 for the relief, `tops` are points
 * along the surface, and zooming keeps `focus`, a point [x, y, z] of the block, in its place.
 */
export function viewAt(frame, pose, share, tops, focus) {
  const { turn, rise, labels } = changeAt(share);
  const settled = { pose, place: fit(pose, frame.flat, tops, reliefBox(frame, pose.yaw)) };
  const { pose: now, place } = turn < 1 ? betweenViews(flatView(frame), settled, turn) : settled;
  const plain = camera(now, frame.flat, place);
  const zoom = 1 + (pose.zoom - 1) * turn;
  const view = zoom === 1 ? plain : camera(now, frame.flat, zoomed(place, zoom, project(plain, ...focus)));
  return { camera: view, rise, labels };
}
