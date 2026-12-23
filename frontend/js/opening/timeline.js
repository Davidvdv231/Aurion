// The opening as pure functions of time and screen size: what is where at which moment.
//
// A camera maps the figure to the screen. x0 and y0 are where the replay day and its close sit, kx
// is pixels per trading day and ky is pixels per percent.

import { toneOf } from "../figures/density.js";
import { clamp, easeBoth, easeOut, lerp } from "../numbers.js";

/** Moments in milliseconds. */
export const MOMENTS = {
  track: [0, 1500],
  bars: [1380, 330],
  barStep: 90,
  word: [1560, 420],
  wordOut: [2480, 220],
  pull: [2500, 1050],
  develop: [2520, 460],
  columnStep: 24,
  edges: [3420, 260],
  price: 4250,
  retreat: [4840, 1640],
  end: 6640,
};

/** Which caption is up, and from when until when. */
export const CAPTIONS = [
  [260, 2360],
  [2760, 4560],
  [4740, 6480],
];

/** [time, trading day]: the price waits at the edge, then falls. */
const PRICE_PACE = [
  [0, 0],
  [260, 1],
  [640, 2],
  [980, 3],
  [2060, 23],
  [2380, 30],
];

/** The symbol, in its own 26-unit square: the bars as [left, width, height], all of equal area. */
export const SYMBOL = {
  size: 26,
  lineEnd: 8.6,
  lineWeight: 2,
  bars: [
    [10.2, 4.25, 8],
    [15.85, 2.615, 13],
    [19.865, 1.789, 19],
    [23.054, 1.308, 26],
  ],
};
/** Where the name starts, and how wide it is, next to a symbol of 26 units. */
export const NAME = { left: 37, width: 86, height: 24 };

// The first camera shows one day of the line about as long as the symbol's own line.
const CLOSE_DAY = 8;
const LONGEST_STEP = 400;

export const progress = (time, [start, duration]) => clamp((time - start) / duration);

/** The trading day the pen has reached. Negative before the replay day. */
export function penDay(time, firstDay) {
  return lerp(firstDay, 0, easeOut(progress(time, MOMENTS.track)));
}

/** How many trading days of what really happened are drawn. */
export function priceDay(time) {
  const elapsed = time - MOMENTS.price;
  if (elapsed <= 0) return 0;
  const next = PRICE_PACE.findIndex(([at]) => at > elapsed);
  if (next === -1) return PRICE_PACE.at(-1)[1];
  const [fromTime, fromDay] = PRICE_PACE[next - 1];
  const [toTime, toDay] = PRICE_PACE[next];
  return lerp(fromDay, toDay, (elapsed - fromTime) / (toTime - fromTime));
}

function nameCamera({ width, height, wide }) {
  const unit = Math.min((width * (wide ? 0.6 : 0.84)) / (NAME.left + NAME.width), (height * 0.3) / SYMBOL.size);
  const left = (width - (NAME.left + NAME.width) * unit) / 2;
  const y0 = height * (wide ? 0.42 : 0.36);
  // One percent is drawn so that the first bar of the symbol is the first day of the real range.
  return { unit, camera: { x0: left + SYMBOL.lineEnd * unit, y0, kx: CLOSE_DAY * unit, ky: 4.6 * unit } };
}

/** From the last column to its labels, in pixels on a screen of 1440 by 900. */
export const LABEL_GAP = 12;

/** Room for the widest label, in the sizes that scene.js uses: "+4.8%" and "bottom of the range". */
const labelRoom = ({ wide, scale }) => LABEL_GAP * scale + (wide ? Math.max(78 * scale, 126 * Math.max(scale, 1)) : 58 * scale);

/** Screen room for the whole figure. The labels at its right end at the margin of the page. */
function room(screen) {
  const { width, height, wide, textTop, margin, scale } = screen;
  const right = width - margin - labelRoom(screen);
  return wide
    ? { left: width * 0.46, right, top: 84 * scale, bottom: height - 76 * scale }
    : { left: width * 0.27, right, top: 84 * scale, bottom: textTop - 62 * scale };
}

/**
 * The three cameras for one screen.
 *
 * `reach` holds how far the figure goes, in percent: the widest range up and down, and the lowest
 * close. The second camera fills the screen with the range. The last one has to step back until the
 * price fits too, so the range that filled the screen turns out to be small.
 */
export function cameras(screen, reach, horizon) {
  const area = room(screen);
  const { unit, camera: close } = nameCamera(screen);
  const kx = (area.right - area.left) / (horizon + 0.5);
  const fit = (up, down) => {
    const ky = (area.bottom - area.top) / (up - down);
    return { x0: area.left, y0: area.top + up * ky, kx, ky };
  };
  const range = fit(reach.up * 1.12, reach.down * (screen.wide ? 1.35 : 1.12));
  return { unit, close, range, whole: fit(reach.up, reach.low) };
}

/** Scales change by equal ratios, so the zoom has an even speed. */
export function between(from, to, share) {
  return {
    x0: lerp(from.x0, to.x0, share),
    y0: lerp(from.y0, to.y0, share),
    kx: from.kx * (to.kx / from.kx) ** share,
    ky: from.ky * (to.ky / from.ky) ** share,
  };
}

export function cameraAt(time, { close, range, whole }, pen = 0) {
  // While the line is drawn the camera travels with the pen.
  if (pen < 0) return { ...close, x0: close.x0 - pen * close.kx };
  if (time < MOMENTS.retreat[0]) return between(close, range, easeBoth(progress(time, MOMENTS.pull)));
  return between(range, whole, easeBoth(progress(time, MOMENTS.retreat)));
}

/** 1 while the camera rests on the range, 2 once it has stepped back, 0 while the ground changes. */
export function restAt(time) {
  if (progress(time, MOMENTS.retreat) === 1) return 2;
  return progress(time, MOMENTS.edges) === 1 && time <= MOMENTS.retreat[0] ? 1 : 0;
}

/** How far one column has developed, from 0 to 1. The symbol's bars are there before the rest. */
export function developed(time, day) {
  const delay = Math.max(0, day - SYMBOL.bars.length) * MOMENTS.columnStep;
  return easeOut(progress(time - delay, MOMENTS.develop));
}

/** The tone of a part of a column that holds this much of a day's probability. As on the plate. */
export function toneOfPart(probability, height, dye) {
  return height <= 0 ? 0 : toneOf(probability / height, dye);
}

/** The inked pieces of a dashed line, as [from, to]. A dash that goes round a corner is two pieces. */
export function dashes(points, on, off) {
  const pieces = [];
  let walked = 0;
  for (let index = 1; index < points.length; index += 1) {
    const [from, to] = [points[index - 1], points[index]];
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const along = (distance) => [0, 1].map((axis) => lerp(from[axis], to[axis], distance / length));
    for (let start = Math.floor(walked / (on + off)) * (on + off); start < walked + length; start += on + off) {
      const [begin, end] = [clamp(start - walked, 0, length), clamp(start + on - walked, 0, length)];
      if (end > begin) pieces.push([along(begin), along(end)]);
    }
    walked += length;
  }
  return pieces;
}

/** Advances the clock. After a long stall it skips a part, but not the whole film. */
export function advance(clock, now) {
  const step = clock.last === null ? 0 : Math.min(LONGEST_STEP, now - clock.last);
  return { last: now, time: Math.min(MOMENTS.end, clock.time + step) };
}
