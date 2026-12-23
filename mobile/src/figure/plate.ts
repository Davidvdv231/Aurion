// Where everything on the plate goes. Pure geometry: prices in, coordinates and SVG paths out.

import type { ForecastPoint, HistoryPoint, PredictionEvaluation } from "@/api/types";
import { halfWidth, plateExposure, shapeOf } from "@/figure/density";
import { inkLayers, type InkLayer } from "@/figure/layers";
import { dashFor, lengthOf, priceTicks, type Dash, type Point } from "@/figure/scale";

const MIN_DAYS_BACK = 21;
const MAX_DAYS_BACK = 40;
/** Close enough together to look like one smooth gradient. */
const TONES = Array.from({ length: 22 }, (_, index) => (index + 1) * 0.043);
const PADDING_SHARE = 0.03;
/** Keeps a price that never moved in the middle of the plate. */
const LEAST_MOVE = 0.004;
const TICK_GAP = 38;
const DASH_PERIOD = 14;
const THINNEST_COLUMN = 0.5;
const CROSS_EVERY = 10;
const CROSS_ARM = 2.5;

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PlateInput {
  history: readonly HistoryPoint[];
  forecast: readonly ForecastPoint[];
  lastClose: number;
  /** The share of tests that ended inside the range, or null when it was not tested. */
  held: number | null;
  /** Prices of a picked period: its lead-in up to the last close, then what followed. */
  overlay?: Overlay | null;
  width: number;
  height: number;
  margins: Margins;
}

export interface Overlay {
  /** Ends on the last close. */
  before: readonly number[];
  after: readonly number[];
}

export interface Edge {
  path: string;
  dash: Dash;
}

export interface PlateLayout {
  width: number;
  height: number;
  margins: Margins;
  /** Days shown up to and including the last close. */
  daysBack: number;
  daysAhead: number;
  step: number;
  columnWidth: number;
  low: number;
  high: number;
  ticks: number[];
  /** Left side of the first forecast column and right side of the last. */
  inkLeft: number;
  inkRight: number;
  ink: InkLayer[];
  line: string;
  edges: Edge[];
  crosses: string;
  overlay: string | null;
}

const at = (value: number): string => value.toFixed(1);

/** Day 0 is the last close, 1 the first forecast day, -1 the day before the last close. */
export function xOf(layout: Pick<PlateLayout, "margins" | "daysBack" | "step">, day: number): number {
  return layout.margins.left + (day + layout.daysBack - 0.5) * layout.step;
}

/** Equal percentages get equal heights. */
export function yOf(layout: Pick<PlateLayout, "margins" | "height" | "low" | "high">, price: number): number {
  const { margins, height, low, high } = layout;
  return margins.top + (Math.log(high / price) / Math.log(high / low)) * (height - margins.top - margins.bottom);
}

/** The day under a finger, kept within what is drawn. */
export function dayAt(layout: PlateLayout, x: number): number {
  const day = Math.round((x - layout.margins.left) / layout.step - layout.daysBack + 0.5);
  return Math.max(1 - layout.daysBack, Math.min(layout.daysAhead, day));
}

/** As many days back as ahead, within limits, so both halves can be read. */
export function daysToShow(daysAhead: number, available: number): number {
  return Math.min(available, Math.max(MIN_DAYS_BACK, Math.min(MAX_DAYS_BACK, daysAhead)));
}

export function linePath(points: readonly Point[]): string {
  return points.map(([x, y], index) => `${index === 0 ? "M" : "L"}${at(x)} ${at(y)}`).join("");
}

function priceLimits({ history, forecast, overlay, lastClose }: PlateInput, daysBack: number): { low: number; high: number } {
  const moves = [
    ...history.slice(-daysBack).map((point) => point.close),
    ...forecast.flatMap((point) => [point.lower_95, point.upper_95]),
    ...(overlay?.before.slice(-daysBack) ?? []), ...(overlay?.after ?? []),
  ].filter((price) => price > 0).map((price) => Math.log(price / lastClose));
  const [low, high] = [Math.min(-LEAST_MOVE, ...moves), Math.max(LEAST_MOVE, ...moves)];
  const padding = (high - low) * PADDING_SHARE;
  return { low: lastClose * Math.exp(low - padding), high: lastClose * Math.exp(high + padding) };
}

type Frame = Pick<PlateLayout, "margins" | "height" | "low" | "high" | "daysBack" | "step" | "columnWidth">;

/** One column per day. They all hold the same ink, so a wider range prints lighter. */
function ink(frame: Frame, forecast: readonly ForecastPoint[]): InkLayer[] {
  const { margins, height, columnWidth } = frame;
  const shape = shapeOf(forecast[forecast.length - 1]);
  const exposure = plateExposure(shape);
  const dayOne = halfWidth(forecast[0].lower, forecast[0].upper);
  const perLog = (height - margins.top - margins.bottom) / Math.log(frame.high / frame.low);
  const columns = forecast.map((point, index) => {
    const half = halfWidth(point.lower, point.upper);
    return {
      left: xOf(frame, index + 1) - columnWidth / 2,
      width: columnWidth,
      middle: yOf(frame, Math.sqrt(point.lower * point.upper)),
      half: Math.max(THINNEST_COLUMN, half * perLog),
      exposure: (exposure * dayOne) / half,
    };
  });
  return inkLayers(columns, shape, TONES, margins.top, height - margins.bottom);
}

function edgeOf(frame: Frame, forecast: readonly ForecastPoint[], name: "lower" | "upper", held: number | null): Edge {
  const half = frame.columnWidth / 2;
  const middles = forecast.map((point, index): Point => [xOf(frame, index + 1), yOf(frame, point[name])]);
  const [first, last] = [middles[0], middles[middles.length - 1]];
  const points: Point[] = [[first[0] - half, first[1]], ...middles, [last[0] + half, last[1]]];
  return { path: linePath(points), dash: dashFor(lengthOf(points), held, DASH_PERIOD) };
}

function crossPath(frame: Frame, ticks: readonly number[], daysAhead: number): string {
  const days: number[] = [];
  for (let day = daysAhead; day > -frame.daysBack; day -= CROSS_EVERY) days.push(day);
  return days.flatMap((day) => ticks.map((price) => {
    const [x, y] = [Math.round(xOf(frame, day)) + 0.5, Math.round(yOf(frame, price)) + 0.5];
    return `M${x - CROSS_ARM} ${y}h${CROSS_ARM * 2}M${x} ${y - CROSS_ARM}v${CROSS_ARM * 2}`;
  })).join("");
}

function overlayPath(frame: Frame, overlay: Overlay): string {
  const before = overlay.before.slice(-frame.daysBack);
  const lead = before.map((price, index) => [xOf(frame, index - before.length + 1), yOf(frame, price)] as const);
  return linePath([...lead, ...overlay.after.map((price, index) => [xOf(frame, index + 1), yOf(frame, price)] as const)]);
}

/** The share of tests that ended inside. Null without a verdict, also when a few tests did run. */
export const testedShare = ({ range_verdict: verdict, range_held_last_day: held }: PredictionEvaluation): number | null =>
  verdict === "untested" ? null : held;

export function layoutPlate(input: PlateInput): PlateLayout {
  const { history, forecast, held, overlay, width, height, margins } = input;
  const daysAhead = forecast.length;
  const daysBack = daysToShow(daysAhead, history.length);
  const { low, high } = priceLimits(input, daysBack);
  const step = (width - margins.left - margins.right) / (daysBack + daysAhead);
  const columnWidth = step - (step >= 4 ? 1 : 0.5);
  const frame: Frame = { margins, height, low, high, daysBack, step, columnWidth };
  const ticks = priceTicks(low, high, height - margins.top - margins.bottom, TICK_GAP);
  const closes = history.slice(-daysBack);
  return {
    ...frame,
    width,
    daysAhead,
    ticks,
    inkLeft: xOf(frame, 1) - columnWidth / 2,
    inkRight: xOf(frame, daysAhead) + columnWidth / 2,
    ink: ink(frame, forecast),
    line: linePath(closes.map((point, index) => [xOf(frame, index - closes.length + 1), yOf(frame, point.close)])),
    edges: [edgeOf(frame, forecast, "upper", held), edgeOf(frame, forecast, "lower", held)],
    crosses: crossPath(frame, ticks, daysAhead),
    overlay: overlay ? overlayPath(frame, overlay) : null,
  };
}

/** A past period moved to today: its last close becomes the last close now. */
export function overlayOf(
  period: { start: string; end: string; path: readonly number[] },
  history: readonly HistoryPoint[],
  lastClose: number,
): Overlay {
  const stretch = history.filter(({ date }) => date >= period.start && date <= period.end);
  const base = stretch.length > 0 ? stretch[stretch.length - 1].close : lastClose;
  return {
    before: stretch.length > 0 ? stretch.map(({ close }) => (close / base) * lastClose) : [lastClose],
    after: period.path.map((move) => lastClose * (1 + move)),
  };
}
