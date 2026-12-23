// Where everything on the plate goes. Pure: a forecast and a size in, positions out.
//
// Days ahead are 1, 2, 3...; the last close is 0 and earlier closes are negative.
// Moves are log(price / last close), so "up 5%" is equally high everywhere.

import { days, month, price, shortDay } from "../format.js";
import { clamp } from "../numbers.js";
import { rangeEnds } from "../words.js";
import { FITTED_SHAPE, halfWidth, shapeOf } from "./density.js";
import { FINE, STRONG, moreWords, placeClose, placeEnds, touches } from "./plate-labels.js";
import { dashes, lengthOf, logScale, monthStarts, priceTicks, thinMonths, tickLabels } from "./scale.js";

const SHOWN = { close: 60, half: 126, all: Infinity };
/** From this width on, the ends of the range are named to the right of the chart. */
const WIDE = 640;
const FORECAST_SHARE = { wide: 1 / 3, narrow: 1 / 2 };
const MARGINS = {
  wide: { top: 48, bottom: 36, left: 28, plot: 10 },
  narrow: { top: 66, bottom: 66, left: 12, plot: 8 },
};
/** For a second line under the bottom of the range. */
const MORE_LINE = 22;
const TICK_GAP = { wide: 46, narrow: 38 };
const DASH = { wide: 17, narrow: 12 };
/** Room between the dot at the last close and the first column. */
const LEAD = { least: 8, most: 14 };
const SAME = 1e-9;
/** Above this the past and the days ahead are drawn on visibly different time scales. */
const DIFFERENT_PACE = 1.15;
const LEAST_REACH = 0.004;
/** Before the last day. Closer, "Feb" and "5 Feb" read as one label. */
const DATE_GAP = 26;

/** Everything about the forecast that does not depend on the size of the figure. */
export function readForecast(forecast) {
  const last = forecast.stats.last_close;
  const move = (value) => Math.log(value / last);
  const ahead = forecast.forecast;
  const first = ahead[0];
  const unit = first ? halfWidth(first.lower, first.upper) : 1;
  return {
    last,
    currency: forecast.display_currency,
    assetType: forecast.asset_type,
    past: forecast.history.map((point) => ({ date: point.date, close: point.close, move: move(point.close) })),
    ahead: ahead.map((point) => ({
      ...point,
      middle: move(point.predicted),
      low: move(point.lower),
      high: move(point.upper),
      center: move(Math.sqrt(point.lower * point.upper)),
      width: halfWidth(point.lower, point.upper) / unit,
      reach: halfWidth(point.lower_95, point.upper_95),
    })),
    shape: ahead.length ? shapeOf(ahead.at(-1)) : FITTED_SHAPE,
    hasMiddle: ahead.some((point) => Math.abs(move(point.predicted)) > SAME) && forecast.engine_used === "ml",
    held: forecast.evaluation.range_verdict === "untested" ? null : forecast.evaluation.range_held_last_day,
  };
}

function movesInView(data, shown, overlay) {
  const past = data.past.slice(-shown).map((point) => point.move);
  const ahead = data.ahead.flatMap((day) => [day.center - day.reach, day.center + day.reach]);
  const others = (overlay?.path ?? []).slice(0, data.ahead.length).filter((value) => value > -1).map(Math.log1p);
  const moves = [0, ...past, ...ahead, ...others].filter(Number.isFinite);
  return [Math.min(-LEAST_REACH, ...moves), Math.max(LEAST_REACH, ...moves)];
}

/** Columns on whole device pixels, so that every gap is equally sharp. */
function placeDays({ width, left, right, dpr, count, past, wide }) {
  const plot = width - left - right;
  const steady = (plot * count) / (count + past - 1);
  const least = wide ? plot * FORECAST_SHARE.wide : width * FORECAST_SHARE.narrow;
  const exact = Math.max(steady, least) / count;
  const step = Math.max(1, wide ? Math.floor(exact * dpr) : Math.ceil(exact * dpr)) / dpr;
  const gap = clamp(Math.round(step * 0.08 * dpr) / dpr, 1 / dpr, 3);
  const lead = clamp(Math.round(step / 2), LEAD.least, LEAD.most);
  const end = Math.round(width - right);
  const start = end - count * step;
  const today = start - lead;
  const pastStep = past > 1 ? (today - left) / (past - 1) : 0;
  return {
    step, gap, start, end, today, pastStep,
    column: step - gap,
    x: (day) => (day > 0 ? start + (day - 0.5) * step - gap / 2 : today + day * pastStep),
  };
}

function monthLabels(points, x, measure) {
  const months = monthStarts(points.map((point) => point.date))
    .map(({ index, date }) => ({ date, x: x(points[index].day), text: month(date) }));
  const width = ({ text }) => measure(text, FINE);
  return thinMonths(months, (some) => some.every((item, index) => index === 0
    || item.x - width(item) / 2 - (some[index - 1].x + width(some[index - 1]) / 2) >= 12));
}

/** Names of months under the past and under the days ahead, and the last day itself. */
function placeDates(data, shown, place, { measure, left, width }) {
  const last = data.ahead.at(-1);
  const text = shortDay(last.date).replace(/ \d{4}$/, "");
  const half = measure(text, STRONG) / 2;
  const until = { text, x: Math.min(place.x(data.ahead.length), width - half), half };
  const past = data.past.slice(-shown);
  const before = past.map((point, index) => ({ date: point.date, day: index - past.length + 1 }));
  const after = [before.at(-1) ?? { date: last.date, day: 0 }, ...data.ahead.map(({ date }, index) => ({ date, day: index + 1 }))];
  const months = [...monthLabels(before, place.x, measure), ...monthLabels(after, place.x, measure)];
  const clear = months.filter((item, index) => {
    const half = measure(item.text, FINE) / 2;
    const next = months[index + 1];
    const touchesNext = next && item.x < place.today && next.x > place.today
      && next.x - measure(next.text, FINE) / 2 - item.x - half < 12;
    return !touchesNext && item.x + half < until.x - until.half - DATE_GAP && item.x - half > left - 24;
  });
  return { months, labels: clear, until };
}

function bracket(data, shown, place, wide) {
  const count = data.ahead.length;
  const isPaced = place.pastStep > 0 && place.step / place.pastStep > DIFFERENT_PACE;
  return {
    ahead: { from: place.start, to: place.end - place.gap, text: days(count, data.assetType) },
    // Said only when the past is drawn narrower than the days ahead.
    past: isPaced ? { from: place.x(1 - shown), to: place.today - 8, text: `${wide ? days(shown, data.assetType) : shown} before` } : null,
  };
}

function edgeDashes(data, perLog, place, period) {
  if (data.held === null || data.held === undefined) return null;
  const pattern = (key) => {
    const points = edgePoints(data.ahead, key, place.gap / place.step).map(([x, move]) => [x * place.step, move * perLog]);
    return dashes(lengthOf(points), data.held, period);
  };
  return { high: pattern("high"), low: pattern("low") };
}

/** The middle of a column, in days from the start. `gap` is the space between columns as a part of a day. */
export const middleOf = (index, gap) => index + (1 - gap) / 2;

/** An edge from the left of the first column to the right of the last: [days from the start, move]. */
export function edgePoints(ahead, key, gap = 0) {
  if (ahead.length === 0) return [];
  return [[0, ahead[0][key]], ...ahead.map((day, index) => [middleOf(index, gap), day[key]]), [ahead.length - gap, ahead.at(-1)[key]]];
}

/**
 * `measure(text, { size, weight, family })` gives the width of a text in pixels.
 * `overlay` is one similar period, or null.
 */
export function layoutPlate(data, { span, width, height, dpr = 1, overlay = null, measure }) {
  const wide = width >= WIDE;
  const kind = wide ? "wide" : "narrow";
  const margin = MARGINS[kind];
  const shown = Math.max(1, Math.min(SHOWN[span] ?? SHOWN.close, data.past.length));
  const [lowest, highest] = movesInView(data, shown, overlay);
  const [top, bottom] = [margin.top, height - margin.bottom - (!wide && moreWords(data) ? MORE_LINE : 0)];
  const scale = logScale(data.last * Math.exp(lowest), data.last * Math.exp(highest), top + margin.plot, bottom - margin.plot);
  const rim = margin.plot / scale.perLog;
  const ticks = priceTicks(data.last * Math.exp(lowest - rim), data.last * Math.exp(highest + rim), bottom - top, TICK_GAP[kind]);
  const labels = tickLabels(ticks, data.currency);
  const left = Math.ceil(Math.max(0, ...labels.map((text) => measure(text, FINE)))) + margin.left;

  const until = data.ahead.at(-1);
  const [lowEnd, highEnd] = rangeEnds(until.lower, until.upper, data.currency);
  const ends = placeEnds(data, { lowEnd, highEnd, wide, overlay, measure, y: scale.y, top, bottom });
  const place = placeDays({ width, left, right: ends.room, dpr, count: data.ahead.length, past: shown, wide });
  const y = (move) => scale.y(data.last * Math.exp(move));
  const past = data.past.slice(-shown).map((point, index) => ({ ...point, x: place.x(index - shown + 1), y: y(point.move) }));
  const close = placeClose({
    texts: { price: price(data.last, data.currency), date: shortDay(data.past.at(-1)?.date) },
    x: place.today, y: y(0), past, top, bottom, left, wide, measure,
  });
  const marks = ticks.map((tick, index) => ({ y: scale.y(tick), text: labels[index], width: measure(labels[index], FINE) }));
  return {
    wide, width, height, top, bottom, left, shown, place, y, past, close,
    perLog: scale.perLog,
    today: { x: place.today, y: y(0) },
    ticks: marks.map((mark) => ({ ...mark, shown: !touches({ x: 0, y: mark.y - 9, width: mark.width, height: 18 }, close.box) })),
    dates: placeDates(data, shown, place, { measure, left, width }),
    bracket: bracket(data, shown, place, wide),
    dashes: edgeDashes(data, scale.perLog, place, DASH[kind]),
    ends: ends.place(place),
  };
}
