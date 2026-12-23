// Draws one moment of the opening on a canvas. Reads the timeline, and keeps only what it can draw again.

import { FAMILIES } from "../figures/measure.js";
import { change } from "../format.js";
import { clamp, easeBoth, easeOut, lerp } from "../numbers.js";
import { cutAtEdge } from "../past-tests/crossing.js";
import { css, mix } from "../past-tests/inks.js";
import { drawName, drawSymbol } from "./mark.js";
import { replay } from "./replay.js";
import {
  LABEL_GAP, MOMENTS, NAME, SYMBOL, cameraAt, cameras, dashes, developed, penDay, priceDay, progress, restAt, toneOfPart,
} from "./timeline.js";

const LEVELS = ["50", "80", "95"];
/** The part of all days between one level and the next. */
const SHARES = [0.5, 0.3, 0.15];
const DYE = 4.6;
/** Labels, in pixels on a screen of 1440 by 900. */
const SMALL = 14;
// How tall a column is when its ink appears, as a part of its final height.
const FIRST_HEIGHT = 0.12;
const TODAY = replay.past.length - 1;
const TODAY_SHOWN = [MOMENTS.pull[0] + 500, 400];

const EDGE = replay.edges["80"];
const PIECES = cutAtEdge(replay.after, EDGE.lower, EDGE.upper);
const REACH = {
  up: replay.edges["95"].upper.at(-1),
  down: replay.edges["95"].lower.at(-1),
  low: replay.low.move,
};

/**
 * For each day, how far every level reaches and how strong its own ink is.
 * The widest comes first, so the narrower ones are drawn on top of it.
 */
const INK = Array.from({ length: replay.horizon }, (_, index) => {
  const spans = LEVELS.map((level) => ({ up: replay.edges[level].upper[index], down: -replay.edges[level].lower[index] }));
  return spans
    .map(({ up, down }, at) => {
      const inner = at ? spans[at - 1].up + spans[at - 1].down : 0;
      const height = up + down - inner;
      return { up, down, height, share: SHARES[at], tone: toneOfPart(SHARES[at], height, DYE) };
    })
    .reverse();
});

const pastMove = (day) => {
  const from = Math.floor(day);
  const start = replay.past[TODAY + from];
  return from === day ? start : lerp(start, replay.past[TODAY + from + 1], day - from);
};

/** Everything that depends on the screen and not on the moment. */
export function stage(screen) {
  const { width, height, wide } = screen;
  const scale = wide ? clamp(Math.min(width / 1440, height / 900), 0.72, 1.9) : clamp(width / 430, 0.78, 1.5);
  const sized = { ...screen, scale };
  const views = cameras(sized, REACH, replay.horizon);
  const seen = Math.ceil(views.close.x0 / views.close.kx) + 8;
  return { ...sized, views, firstDay: -Math.max(18, seen) };
}

const at = (camera, day, move) => [camera.x0 + day * camera.kx, camera.y0 - move * camera.ky];

function line(ctx, points, width, color) {
  ctx.beginPath();
  points.forEach(([x, y], index) => (index ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

/** Separate straight strokes. A browser draws these much faster than one bent or dashed path. */
function strokes(ctx, pieces, width, color) {
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  for (const [from, to] of pieces) {
    ctx.beginPath();
    ctx.moveTo(...from);
    ctx.lineTo(...to);
    ctx.stroke();
  }
}

/** The same as `line`, for a solid colour. */
function bentLine(ctx, points, width, color) {
  ctx.lineCap = "round";
  strokes(ctx, points.slice(1).map((point, index) => [points[index], point]), width, color);
  ctx.lineCap = "butt";
}

function text(ctx, words, x, y, { size, family = FAMILIES.measured, weight = 400, align = "left", color }) {
  ctx.font = `${weight} ${size}px ${family}`;
  ctx.textAlign = align;
  ctx.fillStyle = color;
  ctx.fillText(words, x, y);
}

/** Small crosses, every ten days and ten percent. They show how far the camera moves. */
function drawCrosses(ctx, view, camera, inks) {
  const { width, height, scale } = view;
  const isUnderWords = (x, y) => y > view.textTop - 8 * scale && (!view.wide || x < view.textRight + 8 * scale);
  const arm = 4 * scale;
  const firstDay = Math.ceil(-camera.x0 / camera.kx / 10) * 10;
  ctx.beginPath();
  for (let day = firstDay; camera.x0 + day * camera.kx < width; day += 10) {
    for (let move = 20; move >= -40; move -= 10) {
      const [x, y] = at(camera, day, move).map((value) => Math.round(value) + 0.5);
      if (y < 0 || y > height || day > replay.horizon || isUnderWords(x, y)) continue;
      ctx.moveTo(x - arm, y);
      ctx.lineTo(x + arm, y);
      ctx.moveTo(x, y - arm);
      ctx.lineTo(x, y + arm);
    }
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = css(inks.ink3, 0.55);
  ctx.stroke();
}

function drawPast(ctx, time, view, camera, inks, weight) {
  const pen = penDay(time, view.firstDay);
  const tracking = time < MOMENTS.track[1];
  const from = tracking ? view.firstDay - 1 : Math.max(-TODAY, Math.floor(-camera.x0 / camera.kx) - 1);
  const points = [];
  for (let day = from; day < pen; day += 1) points.push(at(camera, day, pastMove(day)));
  points.push(at(camera, pen, pastMove(pen)));
  // Until the camera has pulled back this is the symbol's own line, which has a straight end.
  const isSettled = progress(time, MOMENTS.pull) === 1;
  (isSettled ? bentLine : line)(ctx, points, weight, css(inks.ink));
}

const greys = new WeakMap();

/** The plate with this much ink. Mixed here: a canvas rounds see-through greys to other hues. */
function grey(inks, tone) {
  if (!greys.has(inks)) greys.set(inks, new Map());
  const known = greys.get(inks);
  const level = Math.round(tone * 255);
  if (!known.has(level)) known.set(level, css(mix(inks.plate, inks.ink, level / 255)));
  return known.get(level);
}

/** One bar of the symbol, on its way to being the column of its day. */
function symbolBar(day, view, shown) {
  const { unit, close } = view.views;
  const [left, width, height] = SYMBOL.bars[day - 1];
  return { left: close.x0 + (left - SYMBOL.lineEnd) * unit, width: width * unit, half: (height * unit * shown) / 2 };
}

function drawColumn(ctx, time, day, view, camera, inks, slot) {
  const grown = developed(time, day);
  const isBar = day <= SYMBOL.bars.length;
  const shown = isBar ? easeOut(progress(time, [MOMENTS.bars[0] + (day - 1) * MOMENTS.barStep, MOMENTS.bars[1]])) : grown;
  if (shown === 0) return;

  const bar = isBar ? symbolBar(day, view, shown) : null;
  const size = bar ? 1 : lerp(FIRST_HEIGHT, 1, grown);
  const left = bar ? lerp(bar.left, slot.left, grown) : slot.left;
  const right = left + (bar ? lerp(bar.width, slot.width, grown) : slot.width);
  const place = (extent) => (bar ? lerp(bar.half, extent, grown) : extent * size);
  const x = Math.round(left);
  const width = Math.max(1, Math.round(right) - x);

  for (const { up, down, height, share, tone } of INK[day - 1]) {
    const top = Math.round(camera.y0 - place(up * camera.ky));
    const bottom = Math.round(camera.y0 + place(down * camera.ky));
    const settled = size === 1 ? tone : toneOfPart(share, height * size, DYE);
    ctx.fillStyle = grey(inks, bar ? lerp(1, settled, grown) : settled);
    ctx.fillRect(x, top, width, bottom - top);
  }
}

function drawColumns(ctx, time, view, camera, inks) {
  const gap = Math.max(1, camera.kx * 0.07);
  for (let day = 1; day <= replay.horizon; day += 1) {
    const slot = { left: camera.x0 + (day - 0.5) * camera.kx + gap / 2, width: camera.kx - gap };
    drawColumn(ctx, time, day, view, camera, inks, slot);
  }
}

/** The edge of the 80% range, drawn for the share of its length that it had held until then. */
function drawEdges(ctx, time, { scale }, camera, inks, weight) {
  const shown = progress(time, MOMENTS.edges);
  if (shown === 0) return;
  const dash = 11 * scale;
  ctx.globalAlpha = shown;
  for (const edge of [EDGE.upper, EDGE.lower]) {
    const points = [
      at(camera, 0.5, edge[0]),
      ...edge.map((move, index) => at(camera, index + 1, move)),
      at(camera, replay.horizon + 0.5, edge.at(-1)),
    ];
    line(ctx, points, weight + 2.5 * scale, css(inks.plate, 0.85));
    strokes(ctx, dashes(points, dash * replay.heldBefore.share, dash * (1 - replay.heldBefore.share)), weight, css(inks.ink));
  }
  ctx.globalAlpha = 1;
}

function drawPrice(ctx, time, { scale }, camera, inks, weight) {
  const until = priceDay(time);
  const drawn = PIECES.filter((piece) => piece.from[0] < until).map((piece) => {
    const share = clamp((until - piece.from[0]) / (piece.to[0] - piece.from[0]));
    const end = piece.from.map((value, axis) => lerp(value, piece.to[axis], share));
    return { outside: piece.outside, points: [at(camera, ...piece.from), at(camera, ...end)] };
  });
  if (!drawn.length) return;
  const path = (parts) => parts.flatMap(({ points }, index) => (index ? points.slice(1) : points));
  bentLine(ctx, path(drawn), weight * 1.7 + 2.5 * scale, css(inks.plate));
  bentLine(ctx, path(drawn.filter(({ outside }) => outside)), weight * 1.7, css(inks.miss));
  bentLine(ctx, path(drawn.filter(({ outside }) => !outside)), weight, css(inks.ink));
}

function drawToday(ctx, time, { scale, wide }, camera, inks) {
  const shown = easeBoth(progress(time, TODAY_SHOWN));
  const [x, y] = at(camera, 0, 0);
  ctx.globalAlpha = shown;
  ctx.fillStyle = css(inks.ink);
  const top = y - 58 * scale;
  ctx.fillRect(Math.round(x - scale), top, Math.max(1, Math.round(2 * scale)), 44 * scale);
  const size = SMALL * Math.max(scale, 1);
  text(ctx, wide ? "19 February 2020" : "19 Feb", x - 10 * scale, top + 12 * scale, {
    size, weight: 600, align: "right", color: css(inks.ink),
  });
  text(ctx, "set to 0%", x - 10 * scale, top + 12 * scale + size * 1.4, { size, align: "right", color: css(inks.ink2) });
  ctx.globalAlpha = 1;
}

/** The last close before the forecast. It lies on top of the price that leaves from it. */
function drawLastClose(ctx, time, { scale }, camera, inks) {
  ctx.globalAlpha = easeBoth(progress(time, TODAY_SHOWN));
  ctx.fillStyle = css(inks.ink);
  ctx.beginPath();
  ctx.arc(...at(camera, 0, 0), 4.2 * scale, 0, 2 * Math.PI);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function drawAxis(ctx, time, view, camera, inks) {
  const { scale, wide, height } = view;
  const shown = easeBoth(progress(time, MOMENTS.edges));
  if (shown === 0) return;
  const left = camera.x0 + (replay.horizon + 0.5) * camera.kx + LABEL_GAP * scale;
  const small = SMALL * Math.max(scale, 1);
  const estimate = { size: (wide ? 30 : 23) * scale, family: FAMILIES.estimate, weight: 300, color: css(inks.ink) };
  const note = { size: small, color: css(inks.ink2) };
  ctx.globalAlpha = shown;
  for (const [edge, words] of [[EDGE.upper, "top of the range"], [EDGE.lower, "bottom of the range"]]) {
    const y = at(camera, 0, edge.at(-1))[1];
    text(ctx, change(edge.at(-1)), left, y + 9 * scale, estimate);
    if (wide) text(ctx, words, left, y + 30 * scale, note);
  }
  const floor = view.wide ? height : view.textTop;
  for (const move of [-10, -20, -30]) {
    const y = at(camera, 0, move)[1];
    ctx.globalAlpha = shown * clamp((floor - 30 * scale - y) / (40 * scale));
    text(ctx, change(move, 0), left, y + 5 * scale, note);
  }
  ctx.globalAlpha = 1;
}

/** The first close outside, and the lowest close so far with its date once it is final. */
function drawNotes(ctx, time, { scale, wide }, camera, inks) {
  const until = priceDay(time);
  const first = replay.firstOutside["80"];
  const small = SMALL * Math.max(scale, 1);
  if (until > first) {
    const [x, y] = at(camera, first, replay.after[first - 1]);
    const foot = y + (wide ? 62 : 44) * scale;
    ctx.globalAlpha = clamp((until - first) * 2);
    ctx.fillStyle = css(inks.ink);
    ctx.fillRect(Math.round(x - scale / 2), y + 9 * scale, Math.max(1, Math.round(scale)), foot - y - 9 * scale);
    text(ctx, `Day ${first}`, x - 8 * scale, foot, { size: small, weight: 600, align: "right", color: css(inks.ink) });
  }
  if (until > 3) {
    const whole = Math.min(Math.floor(until), replay.low.day);
    const closes = replay.after.slice(0, whole);
    const low = Math.min(...closes);
    const [x, y] = at(camera, closes.indexOf(low) + 1, low);
    const done = clamp(until - replay.low.day);
    ctx.globalAlpha = clamp(until - 3);
    text(ctx, change(low), x - 14 * scale, y + 14 * scale, {
      size: (wide ? 26 : 23) * scale, weight: 600, align: "right", color: css(inks.ink),
    });
    ctx.globalAlpha = done;
    text(ctx, "23 March", x - 14 * scale, y + 34 * scale, { size: small, align: "right", color: css(inks.ink2) });
  }
  ctx.globalAlpha = 1;
}

function drawBrand(ctx, time, view, inks) {
  const { unit, close } = view.views;
  ctx.fillStyle = css(inks.ink);
  ctx.strokeStyle = css(inks.ink);
  const leaving = 1 - progress(time, MOMENTS.wordOut);
  if (leaving > 0) {
    ctx.globalAlpha = leaving;
    const elapsed = progress(time, MOMENTS.word);
    const left = close.x0 + (NAME.left - SYMBOL.lineEnd) * unit;
    drawName(ctx, left, close.y0, unit, (index, count) => clamp(elapsed * (count + 1) - index));
  }
  const arriving = easeBoth(progress(time, [MOMENTS.pull[0] + 400, 500]));
  if (arriving > 0) {
    const y = view.brandMiddle;
    ctx.globalAlpha = arriving;
    drawSymbol(ctx, view.textLeft, y, 1);
    drawName(ctx, view.textLeft + NAME.left, y, 1, () => 1);
  }
  ctx.globalAlpha = 1;
}

/** Everything but the price and its notes. */
function drawGround(ctx, time, view, camera, inks) {
  const settled = 2.2 * view.scale;
  const weight = lerp(SYMBOL.lineWeight * view.views.unit * 0.72, settled, easeBoth(progress(time, MOMENTS.pull)));
  ctx.lineJoin = "round";
  ctx.fillStyle = css(inks.plate);
  ctx.fillRect(0, 0, view.width, view.height);
  drawCrosses(ctx, view, camera, inks);
  drawColumns(ctx, time, view, camera, inks);
  drawEdges(ctx, time, view, camera, inks, 2 * view.scale);
  drawPast(ctx, time, view, camera, inks, weight);
  drawToday(ctx, time, view, camera, inks);
  drawAxis(ctx, time, view, camera, inks);
  drawBrand(ctx, time, view, inks);
}

const grounds = new WeakMap();

/** While the camera rests the ground stays the same, so it is drawn once and copied after that. */
function copyGround(ctx, time, view, camera, inks) {
  const rest = restAt(time);
  const known = grounds.get(view);
  const canvas = known?.canvas ?? document.createElement("canvas");
  if (known?.rest !== rest || known.inks !== inks) {
    canvas.width = ctx.canvas.width;
    canvas.height = ctx.canvas.height;
    const ground = canvas.getContext("2d");
    ground.setTransform(ctx.getTransform());
    drawGround(ground, time, view, camera, inks);
    grounds.set(view, { rest, inks, canvas });
  }
  ctx.save();
  ctx.resetTransform();
  ctx.drawImage(canvas, 0, 0);
  ctx.restore();
}

export function drawScene(ctx, time, view, inks) {
  const camera = cameraAt(time, view.views, penDay(time, view.firstDay));
  (restAt(time) ? copyGround : drawGround)(ctx, time, view, camera, inks);
  ctx.lineJoin = "round";
  drawPrice(ctx, time, view, camera, inks, 2.2 * view.scale);
  drawLastClose(ctx, time, view, camera, inks);
  drawNotes(ctx, time, view, camera, inks);
}
