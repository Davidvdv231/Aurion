// Labels on the plate that have to find a free place. Pure functions.

import { change, estimate, price, shortDay } from "../format.js";

export const FINE = { size: 14 };
export const STRONG = { size: 14, weight: 700 };

const LINE = 19;
/** Clear space between the price line and the label of the last close. */
const CLOSE_GAP = 14;
const DOT_GAP = 10;
/** Between the label of the last close and the line that ties it to its dot. */
const FINDER_GAP = 8;
/** From the last column to the names of the ends. */
const LEADER = 34;
const PUSHES = 40;
/** Between the reading line, or the columns, and the panel with its numbers. */
const PANEL_GAP = 14;

const estimateFont = (size) => ({ size, weight: 300, family: "estimate" });
const LARGE = estimateFont(32);
const MIDDLE = estimateFont(20);
const NARROW_SIZES = [25, 21, 18];
const LONG_NAMES = ["top of the range", "bottom of the range"];
const SHORT_NAMES = ["top", "bottom"];

/** Whether two boxes touch. */
export function touches(first, second) {
  return first.x < second.x + second.width && second.x < first.x + first.width
    && first.y < second.y + second.height && second.y < first.y + first.height;
}

/**
 * Where labels go so that none overlap: each is pushed as little as possible and all stay between
 * `top` and `bottom`. Labels are { y, height } with y in their middle. Returns the new y of each.
 */
export function spread(labels, top, bottom) {
  const order = labels.map((label, index) => index).sort((a, b) => labels[a].y - labels[b].y);
  const heights = order.map((index) => labels[index].height);
  const ys = order.map((index) => labels[index].y);
  const need = (index) => (heights[index] + heights[index - 1]) / 2 - (ys[index] - ys[index - 1]);
  for (let round = 0; round < PUSHES; round += 1) {
    for (let index = 1; index < ys.length; index += 1) {
      const push = Math.max(0, need(index)) / 2;
      ys[index - 1] -= push;
      ys[index] += push;
    }
  }
  for (let index = 0; index < ys.length; index += 1) {
    ys[index] = Math.max(ys[index], index ? ys[index - 1] + (heights[index] + heights[index - 1]) / 2 : top + heights[0] / 2);
  }
  for (let index = ys.length - 1; index >= 0; index -= 1) {
    const next = index + 1;
    ys[index] = Math.min(ys[index], next < ys.length ? ys[next] - (heights[index] + heights[next]) / 2 : bottom - heights[index] / 2);
  }
  return labels.map((_, index) => ys[order.indexOf(index)]);
}

/** The label of the last close: left of the dot, clear of the price line, near the dot. */
export function placeClose({ texts, x, y, past, top, bottom, wide, measure }) {
  const heading = wide ? `Last close ${texts.price}` : texts.price;
  const width = Math.max(measure(heading, STRONG), measure(texts.date, FINE));
  const height = 2 * LINE;
  const right = x - FINDER_GAP;
  const near = past.filter((point) => point.x >= right - width - 6).map((point) => point.y);
  const above = Math.min(y, ...near) - CLOSE_GAP - height;
  const below = Math.max(y, ...near) + CLOSE_GAP;
  const options = [
    { y: above, room: above - (top - 12), away: y - above - height },
    { y: below, room: bottom - below - height, away: below - y },
  ];
  const fitting = options.filter((option) => option.room >= 0).sort((a, b) => a.away - b.away)[0];
  const chosen = fitting ?? [...options].sort((a, b) => b.room - a.room)[0];
  const boxTop = Math.min(bottom - height, Math.max(top - 12, chosen.y));
  const isAbove = chosen === options[0];
  return {
    heading, date: texts.date, x: right,
    lines: [boxTop + 14, boxTop + 14 + LINE],
    box: { x: right - width - 4, y: boxTop, width: width + 8, height },
    finder: isAbove ? [y - DOT_GAP, boxTop + 3] : [y + DOT_GAP, boxTop + height - 2],
  };
}

/**
 * The top left corner for the panel with the numbers of one day. A forecast day is read next to the
 * columns and not on top of them, in a place that stays the same from day to day.
 */
export function placeReadout({ x, isAhead, width, height, layout }) {
  const { wide, top, bottom, past, close, place, width: whole } = layout;
  if (!wide) return { x: Math.max(0, Math.min(whole - width, x - width / 2)), y: 0 };
  const beside = x - PANEL_GAP - width;
  const left = isAhead ? Math.max(0, place.start - PANEL_GAP - width) : beside >= 0 ? beside : x + PANEL_GAP;
  const covered = (y) => {
    const box = { x: left - 4, y: y - 4, width: width + 8, height: height + 8 };
    const points = past.filter((point) => touches({ x: point.x, y: point.y, width: 0.1, height: 0.1 }, box)).length;
    return points + (touches(close.box, box) ? past.length : 0);
  };
  const ys = [top, bottom - height];
  return { x: left, y: covered(ys[1]) < covered(ys[0]) ? ys[1] : ys[0] };
}

function wideEnds(data, { highEnd, lowEnd, overlay, measure, y, top, bottom }) {
  const until = data.ahead.at(-1);
  const note = data.held === null ? ", untested" : "";
  const followed = overlay?.path[data.ahead.length - 1];
  const items = [
    { key: "high", at: y(until.upper), height: 56, main: [highEnd, LARGE], note: `top of the range${note}`, stacked: true },
    { key: "low", at: y(until.lower), height: 56, main: [lowEnd, LARGE], note: `bottom of the range${note}`, stacked: true },
    { key: "last", at: y(data.last), height: 24, main: [price(data.last, data.currency), STRONG], note: "last price" },
    data.hasMiddle && { key: "middle", at: y(until.predicted), height: 28, main: [estimate(until.predicted, data.currency), MIDDLE], note: "middle of the range" },
    Number.isFinite(followed) && followed > -1 && {
      key: "pick", at: y(data.last * (1 + followed)), height: 42, main: [change(followed * 100), STRONG], note: `after ${shortDay(overlay.end)}`, stacked: true,
    },
  ].filter(Boolean);
  const widths = items.map(({ main, note: words, stacked }) => {
    const [first, second] = [measure(...main), measure(words, FINE)];
    return stacked ? Math.max(first, second) : first + 7 + second;
  });
  const ys = spread(items.map(({ at, height }) => ({ y: at, height })), top - 14, bottom + 14);
  return {
    room: Math.ceil(LEADER + Math.max(...widths)),
    place: ({ end, gap }) => items.map((item, index) => ({
      ...item, y: ys[index], x: end - gap + LEADER, leader: { from: end - gap + 6, to: end - gap + LEADER - 6 },
    })),
  };
}

/** A second line under the bottom of the range on a narrow plate: [words, estimate], or null. */
export function moreWords(data) {
  if (data.held === null) return ["This range is untested", null];
  return data.hasMiddle ? ["middle", estimate(data.ahead.at(-1).predicted, data.currency)] : null;
}

/** Above and below the last column, with a line to the height that is meant. */
function narrowEnds(data, { highEnd, lowEnd, measure, y }) {
  const until = data.ahead.at(-1);
  const place = ({ start, end, gap }) => {
    const [right, room] = [end - gap, end - gap - start];
    const widthOf = (value, size) => measure(value, estimateFont(size));
    const fits = (words, size) => [[words[0], highEnd], [words[1], lowEnd]]
      .every(([note, value]) => measure(note, FINE) + 7 + widthOf(value, size) <= room);
    const size = NARROW_SIZES.find((option) => fits(SHORT_NAMES, option)) ?? NARROW_SIZES.at(-1);
    const names = fits(LONG_NAMES, size) ? LONG_NAMES : SHORT_NAMES;
    const label = (key, note, value, at, baseline) =>
      ({ key, at, main: [value, estimateFont(size)], note, x: right, baseline, width: widthOf(value, size) });
    const low = label("low", names[1], lowEnd, y(until.lower), y(until.lower_95) + 27);
    return [
      label("high", names[0], highEnd, y(until.upper), y(until.upper_95) - 10),
      { ...low, more: moreWords(data) },
    ];
  };
  return { room: 0, place };
}

/** Names for the ends of the range: { room, place(days) }, where `room` is the width they need. */
export function placeEnds(data, options) {
  return options.wide ? wideEnds(data, options) : narrowEnds(data, options);
}
