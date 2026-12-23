// The plate: the past as one sharp line, then one column of ink per forecast day.
//
// Marks are drawn once, in days and log moves, inside groups that carry the scale as a transform.
// So other days ahead, another span of history or a picked period move the same marks.

import { h, put, s } from "../dom.js";
import { count, day as longDay } from "../format.js";
import { easeOut } from "../numbers.js";
import { record, statement } from "../words.js";
import { createColumn, setTones } from "./column.js";
import { plateExposure, toneStops } from "./density.js";
import { measureText, textScale, whenFontsArrive } from "./measure.js";
import { blend, createTicker, mayMove } from "./motion.js";
import { edgePoints, layoutPlate, middleOf, readForecast } from "./plate-layout.js";
import { createReader } from "./plate-reader.js";
import { drawLabels } from "./plate-text.js";

/** Times from design/tokens.json: moving marks settle, new ink develops. */
const SETTLE = 240;
const DEVELOP = 700;
const DEVELOP_ONE = 300;
/** Part of its height a column has when its ink arrives. */
const FIRST_HEIGHT = 0.15;
const CROSS = 3.5;

/** On paper the plate gets its own layout, so that its words can be read there. */
const PAPER = { width: 690, height: 430, scale: 1 };
/** The narrowest layout in which all labels have a place. */
const NARROWEST = 280;

let plates = 0;

const round = (value) => Number(value.toFixed(6));
/** Lines hold moves in thousandths. Browsers drop paths that are only a few ten-thousandths high. */
const PARTS = 1000;
const line = (points) => points.map(([x, move], index) => `${index ? "L" : "M"}${round(x)} ${round(-move * PARTS)}`).join("");
const put2d = (element, x, y, scaleX = 1, scaleY = 1) =>
  element.setAttribute("transform", `translate(${round(x)} ${round(y)}) scale(${round(scaleX)} ${round(scaleY)})`);
const steady = (name) => s("path", { class: name, "vector-effect": "non-scaling-stroke" });

function crosses({ ticks, dates, width }) {
  return dates.months.filter(({ x }) => x < width).flatMap(({ x }) => ticks.map(({ y }) => {
    const [cx, cy] = [Math.round(x) + 0.5, Math.round(y) + 0.5];
    return `M${cx - CROSS} ${cy}h${2 * CROSS}M${cx} ${cy - CROSS}v${2 * CROSS}`;
  })).join("");
}

/** What the figure shows, for those who cannot see it. */
function describe(forecast) {
  const { history } = forecast;
  const { text } = statement(forecast);
  if (history.length === 0) return `${text}. ${record(forecast.evaluation).title}.`;
  return `A chart of ${count(history.length)} daily closes up to ${longDay(history.at(-1).date)}, then a range that gets wider every day. ${text}. ${record(forecast.evaluation).title}.`;
}

/** The few numbers that decide where every mark is. */
function viewOf({ place, today, perLog }, ahead) {
  return {
    today: today.x, zero: today.y, perLog, pastStep: place.pastStep || 1,
    start: place.start, step: place.step, column: place.column,
    centers: ahead.map(({ center }) => center),
  };
}

class Plate {
  #id = `plate-${++plates}`;
  #container;
  #forecast;
  #data;
  #span;
  #overlay = null;
  #layout = null;
  #drawnAt = null;
  #columns = [];
  #size;
  #reader;
  #forgetFonts;
  #toPaper = () => this.#draw(false, PAPER);
  #toScreen = () => this.#draw(false);

  #view = null;
  #move = null;
  #ticker = createTicker((now) => this.#tick(now));

  #defs = s("defs");
  #window = s("rect");
  #crosses = s("path", { class: "plate-cross" });
  #past = steady("plate-past");
  #days = s("g");
  #lines = Object.fromEntries(["last", "high", "low", "middle", "pick"].map((key) => {
    const [halo, ink] = [steady(`plate-halo plate-halo-${key}`), steady(`plate-ink plate-${key}`)];
    return [key, { halo, ink, group: s("g", {}, halo, ink) }];
  }));
  #ahead = s("g", {}, Object.values(this.#lines).map(({ group }) => group));
  #dot = s("circle", { class: "plate-dot", r: 5 });
  #labels = s("g", { class: "plate-labels" });
  #reading = s("g");
  #svg = s("svg", { class: "plate-svg", "aria-hidden": "true", focusable: "false" },
    this.#defs, this.#crosses, s("g", { "clip-path": `url(#${this.#id}-window)` }, this.#past),
    this.#days, this.#ahead, this.#dot, this.#labels, this.#reading);
  #stage = h("div", { class: "plate-stage" }, this.#svg);
  #summary = h("p", { class: "visually-hidden" });

  constructor(container, forecast, { span = "close", animate = true, onRead = null } = {}) {
    this.#container = container;
    this.#span = span;
    this.#defs.append(s("clipPath", { id: `${this.#id}-window` }, this.#window));
    put(container, this.#summary, h("div", { class: "wrap" }, this.#stage));
    this.#reader = createReader(this.#stage, this.#reading, { onRead });
    this.update(forecast, { animate });
    this.#size = new ResizeObserver(() => this.#resize());
    this.#size.observe(this.#stage);
    this.#forgetFonts = whenFontsArrive(this.#toScreen);
    window.addEventListener("beforeprint", this.#toPaper);
    window.addEventListener("afterprint", this.#toScreen);
  }

  update(forecast, { animate = true } = {}) {
    const earlier = this.#forecast;
    const isSame = earlier?.symbol === forecast.symbol && earlier.asset_type === forecast.asset_type
      && earlier.source.as_of === forecast.source.as_of;
    this.#forecast = forecast;
    this.#data = readForecast(forecast);
    this.#overlay = null;
    this.#summary.textContent = describe(forecast);
    const { past } = this.#data;
    this.#past.setAttribute("d", line(past.map(({ move }, index) => [index - past.length + 1, move])));
    this.#setColumns(isSame ? this.#columns.length : 0, animate && mayMove());
    this.#draw(animate && isSame);
  }

  setSpan(span) {
    this.#span = span;
    this.#draw(true);
  }

  /** Lay what followed one similar period over the chart, or take it away with null. */
  overlay(period) {
    this.#overlay = period ?? null;
    this.#draw(true);
  }

  destroy() {
    this.#ticker.stop();
    this.#size.disconnect();
    this.#forgetFonts();
    window.removeEventListener("beforeprint", this.#toPaper);
    window.removeEventListener("afterprint", this.#toScreen);
    this.#reader.destroy();
    put(this.#container);
  }

  /** One column per day. The first `known` columns were there already and keep their element. */
  #setColumns(known, animate) {
    const { ahead, shape } = this.#data;
    const exposure = plateExposure(shape);
    const kept = this.#columns.slice(0, Math.min(known, ahead.length));
    for (const { group, ink } of this.#columns.slice(kept.length)) {
      group.remove();
      ink.remove();
    }
    const wait = (DEVELOP - DEVELOP_ONE) / Math.max(1, ahead.length - kept.length - 1);
    const now = performance.now();
    this.#columns = ahead.map((day, index) => {
      const column = kept[index] ?? this.#createColumn(index);
      setTones(column.ink, toneStops(shape, day.width, exposure));
      return kept[index] ?? { ...column, born: animate ? now + (index - kept.length) * wait : null };
    });
    this.#develop(now);
  }

  #createColumn(index) {
    const column = createColumn(`${this.#id}-day-${index + 1}`);
    this.#defs.append(column.ink);
    this.#days.append(column.group);
    return column;
  }

  /** The size of the figure, in units that grow with the text size of the reader. */
  #sizeOnScreen() {
    const { clientWidth, clientHeight } = this.#stage;
    const scale = textScale(clientWidth, NARROWEST);
    return { width: clientWidth / scale, height: clientHeight / scale, scale };
  }

  #resize() {
    const now = this.#sizeOnScreen();
    if (Object.keys(now).some((key) => now[key] !== this.#drawnAt?.[key])) this.#draw(false);
  }

  #draw(animate, size = this.#sizeOnScreen()) {
    const { ahead } = this.#data;
    const { width, height, scale } = size;
    if (width === 0 || height === 0 || ahead.length === 0) return;
    const layout = layoutPlate(this.#data, {
      span: this.#span, width, height, dpr: (window.devicePixelRatio || 1) * scale, overlay: this.#overlay, measure: measureText,
    });
    this.#layout = layout;
    this.#drawnAt = size;
    this.#svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    for (const [name, value] of Object.entries({ x: layout.left, y: 0, width, height })) this.#window.setAttribute(name, value);
    this.#crosses.setAttribute("d", crosses(layout));
    this.#styleLines(layout);
    drawLabels(this.#labels, layout);
    this.#reader.show(layout, this.#data, scale);
    this.#moveTo(viewOf(layout, ahead), animate);
  }

  #moveTo(view, animate) {
    if (animate && this.#view && mayMove()) {
      this.#move = { from: this.#view, to: view, began: performance.now() };
      this.#show(blend(this.#view, view, 0));
    } else {
      this.#move = null;
      this.#show(view);
    }
    if (this.#move || this.#columns.some(({ born }) => born !== null)) this.#ticker.start();
  }

  /** One frame. Returns whether another one is needed. */
  #tick(now) {
    if (this.#move) {
      const { from, to, began } = this.#move;
      const share = (now - began) / SETTLE;
      this.#show(share >= 1 ? to : blend(from, to, easeOut(share)));
      if (share >= 1) this.#move = null;
    }
    return this.#develop(now) || this.#move !== null;
  }

  /** The ink arrives from today outward. */
  #develop(now) {
    this.#columns = this.#columns.map((column) => {
      if (column.born === null) return column;
      const share = (now - column.born) / DEVELOP_ONE;
      if (share >= 1) {
        column.bar.removeAttribute("opacity");
        column.bar.removeAttribute("transform");
        return { ...column, born: null };
      }
      const grown = easeOut(share);
      column.bar.setAttribute("opacity", round(grown));
      column.bar.setAttribute("transform", `scale(1 ${round(FIRST_HEIGHT + (1 - FIRST_HEIGHT) * grown)})`);
      return column;
    });
    return this.#columns.some(({ born }) => born !== null);
  }

  #show(view) {
    this.#view = view;
    const { today, zero, perLog, pastStep, start, step, column, centers } = view;
    put2d(this.#past, today, zero, pastStep, perLog / PARTS);
    put2d(this.#ahead, start, zero, step, perLog / PARTS);
    put2d(this.#dot, today, zero);
    this.#data.ahead.forEach((day, index) => put2d(this.#columns[index].group,
      start + index * step, zero - centers[index] * perLog, column, Math.max(1, day.reach * perLog)));
    this.#drawLines(centers);
  }

  /** The lines over the columns, in days from the first column and moves. */
  #drawLines(centers) {
    const { place } = this.#layout;
    const gap = place.gap / place.step;
    const lead = -(place.start - place.today) / place.step;
    const ahead = this.#data.ahead.map((day, index) => {
      const shift = centers[index] - day.center;
      return { high: day.high + shift, low: day.low + shift, middle: day.middle + shift };
    });
    const along = (moves) => line([[lead, 0], ...moves.map((move, index) => [middleOf(index, gap), move])]);
    const edge = (key) => line(edgePoints(ahead, key, gap));
    const paths = {
      last: `M0 0H${round(ahead.length - gap)}`,
      high: edge("high"),
      low: edge("low"),
      middle: this.#data.hasMiddle ? along(ahead.map(({ middle }) => middle)) : "",
      pick: this.#overlay ? along(this.#overlay.path.slice(0, ahead.length).map((move) => Math.log1p(Math.max(-0.99, move)))) : "",
    };
    for (const [key, d] of Object.entries(paths)) {
      this.#lines[key].halo.setAttribute("d", d);
      this.#lines[key].ink.setAttribute("d", d);
    }
  }

  #styleLines({ dashes, shown }) {
    this.#past.style.strokeWidth = shown > 260 ? 1.4 : shown > 90 ? 1.7 : 2;
    this.#svg.classList.toggle("plate-untested", dashes === null);
    // These strokes keep their width at any scale, and with it the unit of their dashes is a pixel.
    const { scale } = this.#drawnAt;
    for (const key of ["high", "low"]) {
      const { ink } = this.#lines[key];
      ink.style.strokeDasharray = dashes ? `${round(dashes[key].drawn * scale)} ${round(dashes[key].open * scale)}` : "none";
      ink.style.strokeDashoffset = dashes ? round(dashes[key].offset * scale) : 0;
    }
  }
}

/**
 * Draws `forecast`, a response of /api/predict. `span` is "close", "half" or "all"; `onRead` gets the
 * day someone reads, or null. Returns { update, setSpan, overlay, destroy }.
 */
export function createPlate(container, forecast, options) {
  return new Plate(container, forecast, options);
}
