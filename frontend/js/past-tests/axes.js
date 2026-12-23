// Axes for the flat map and for the relief. Both are the same block seen by another camera, so the
// labels stay on the same points while the map turns into a relief.

import { FAMILIES } from "../figures/measure.js";
import { monthStarts } from "../figures/scale.js";
import { month } from "../format.js";
import { clamp } from "../numbers.js";
import { project } from "./camera.js";
import { css } from "./inks.js";

const SIZE = 14;
const TICK = 6;
// From the edge of the block down to the top of the letters under it.
const CLEAR = 10;
const HEIGHTS = ["last price", "edge of the range", "twice as far"];
const SHORT_HEIGHTS = ["last price", "edge", "2 times"];
const NARROW = 560;

/** The first test of every month, as { index, text }. The first label carries its year. */
export function monthTicks(origins) {
  return monthStarts(origins).map(({ date, index }, order) => {
    const text = month(date);
    return { index, text: order === 0 && !/\d/.test(text) ? `${text} ${date.slice(0, 4)}` : text };
  });
}

/** Round days to label: the first, the last, and a few in between. */
export function dayTicks(horizon) {
  const step = horizon >= 25 ? 10 : horizon >= 10 ? 7 : 3;
  const between = Array.from({ length: horizon }, (_, index) => index + 1).filter((day) => day % step === 0 && day < horizon - step / 2);
  return [1, ...between, horizon];
}

/** Keeps the labels that do not touch one before them in the list. Each is { left, right, y }. */
export function withoutOverlap(labels, gap = 10, line = 18) {
  return labels.reduce((kept, label) => {
    const touches = kept.some(
      (other) => Math.abs(other.y - label.y) < line && label.left < other.right + gap && other.left < label.right + gap,
    );
    return touches ? kept : [...kept, label];
  }, []);
}

function measured(ctx, text, x, y, align) {
  const { width } = ctx.measureText(text);
  const left = align === "left" ? x : align === "right" ? x - width : x - width / 2;
  return { text, x, y, align, left, right: left + width };
}

/** How far a centred label under a sloping edge has to move aside so that it does not touch it. */
export function aside(width, slope) {
  return slope === 0 ? 0 : -Math.sign(slope) * Math.max(0, width / 2 - CLEAR / Math.abs(slope));
}

/** Writes the labels that fit and returns those. */
function write(ctx, labels, screen) {
  const kept = withoutOverlap(labels.filter(({ left, right }) => left >= 0 && right <= screen.width));
  for (const { text, x, y, align } of kept) {
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
  }
  return kept;
}

function strokePath(ctx, points, width) {
  ctx.beginPath();
  points.forEach(([x, y], index) => (index ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.lineWidth = width;
  ctx.stroke();
}

/** Months and the longest stretch of misses, along the edge nearest to the reader. */
function drawTime(ctx, view, screen, { ticks, columns, longest }) {
  const at = (test) => project(view, (test / columns) * view.width, 0, view.depth);
  const slope = (view.sinYaw * view.cosTilt) / view.cosYaw;
  const under = (text, x, y) => measured(ctx, text, x + aside(ctx.measureText(text).width, slope), y + TICK + 19, "center");
  const labels = [];
  if (longest?.length > 1) {
    const [from, to] = [at(longest.from), at(longest.to + 1)].map(([x, y]) => [x, y + 5]);
    strokePath(ctx, [from, to], 3);
    const middle = clamp((from[0] + to[0]) / 2, 60, screen.width - 60);
    labels.push(under(`${longest.length} in a row`, middle, (from[1] + to[1]) / 2 - 5));
  }
  for (const { index, text } of ticks) {
    const [x, y] = at(index);
    labels.push({ ...under(text, x, y), tick: [[x, y + 1], [x, y + TICK + 2]] });
  }
  for (const { tick } of write(ctx, labels, screen)) if (tick) strokePath(ctx, tick, 1);
}

/** Days ahead: at the left of the flat map, and at the nearer side of the relief. */
function drawDays(ctx, view, screen, { days, rows }, isFlat) {
  const isRight = !isFlat && view.sinYaw >= 0;
  // Beside an edge that runs nearly level, the letters have to go down a little to stay clear.
  const fall = (view.cosYaw * view.cosTilt) / Math.max(Math.abs(view.sinYaw), 0.01);
  const lower = Math.max(0, CLEAR - (TICK + 5) * fall);
  const labels = days.map((day) => {
    const [x, y] = project(view, isRight ? view.width : 0, 0, ((day - 0.5) / rows) * view.depth);
    const side = isRight ? 1 : -1;
    strokePath(ctx, [[x + side, y], [x + side * TICK, y]], 1);
    const unit = screen.width < NARROW ? "days" : "days ahead";
    const text = !isFlat && day === days.at(-1) ? `${day} ${unit}` : String(day);
    return measured(ctx, text, x + side * (TICK + 5), y + 5 + lower, isRight ? "left" : "right");
  });
  if (isFlat) labels.push(measured(ctx, "Days ahead", 0, project(view, 0, 0, 0)[1] - 10, "left"));
  // The first and the last day matter most when there is little room.
  write(ctx, [labels[0], labels.at(-1), ...labels.slice(1, -1)], screen);
}

/** The scale of the heights, on the corner that has nothing in front of it. */
function drawHeights(ctx, view, screen, height, highest) {
  const isLeft = view.sinYaw >= 0;
  const corner = isLeft ? 0 : view.width;
  const side = isLeft ? -1 : 1;
  const levels = Array.from({ length: Math.max(2, Math.floor(highest)) + 1 }, (_, level) => level);
  const at = (level) => project(view, corner, level * height, view.depth);
  strokePath(ctx, [at(0), at(levels.at(-1))].map(([x, y]) => [x + side, y]), 1);
  const names = screen.width < NARROW ? SHORT_HEIGHTS : HEIGHTS;
  const labels = levels.map((level) => {
    const [x, y] = at(level);
    strokePath(ctx, [[x + side, y], [x + side * TICK, y]], 1);
    return measured(ctx, names[level] ?? `${level} times`, x + side * (TICK + 5), y + 5, isLeft ? "right" : "left");
  });
  write(ctx, [labels[1], labels[0], ...labels.slice(2)], screen);
}

/** The path of the picked test over the block, thin where the relief itself hides it. */
function drawPicked(ctx, view, { points, day }, color, isFlat) {
  if (!points) return;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  const path = points.map((point) => project(view, ...point));
  const [first, last] = [points[0], points.at(-1)];
  if (isFlat) strokePath(ctx, [project(view, first[0], 0, 0), project(view, last[0], 0, view.depth)], 2);
  else strokePath(ctx, path, 1.25);
  if (day === null) return;
  const [x, y] = path[day];
  ctx.beginPath();
  ctx.arc(x, y, 4.5, 0, 2 * Math.PI);
  ctx.fill();
}

/**
 * Draws everything around the block on an empty canvas. `flat` and `raised` say how visible the labels of the flat map
 * and of the relief are, from 0 to 1.
 */
export function drawAxes(ctx, view, screen, figure, { inks, flat, raised, height }) {
  ctx.font = `400 ${SIZE}px ${FAMILIES.measured}`;
  ctx.lineJoin = "round";
  const plain = () => {
    ctx.fillStyle = css(inks.ink2);
    ctx.strokeStyle = css(inks.ink2);
  };
  const shown = Math.max(flat, raised);
  // The example shown before anyone picked a test is marked on the flat map only.
  if (flat > 0 || figure.picked.isChosen) {
    drawPicked(ctx, view, figure.picked, css(figure.picked.isChosen ? inks.mark : inks.ink), flat > 0);
  }
  if (shown === 0) return;
  plain();
  ctx.globalAlpha = shown;
  drawTime(ctx, view, screen, figure);
  drawDays(ctx, view, screen, figure, flat > 0);
  if (raised > 0) drawHeights(ctx, view, screen, height, figure.highest);
  ctx.globalAlpha = 1;
}
