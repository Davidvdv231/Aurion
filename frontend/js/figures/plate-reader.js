// Reading the plate day by day, with a mouse, a finger or the arrow keys.

import { h, put, s } from "../dom.js";
import { days as daysText, estimate, price, shortDay } from "../format.js";
import { followPointer } from "../pointer.js";
import { rangeEnds } from "../words.js";
import { placeReadout } from "./plate-labels.js";

const PAGE = 5;
const KEYS = {
  ArrowRight: (day) => day + 1,
  ArrowUp: (day) => day + 1,
  ArrowLeft: (day) => day - 1,
  ArrowDown: (day) => day - 1,
  PageUp: (day) => day + PAGE,
  PageDown: (day) => day - PAGE,
  Home: () => -Infinity,
  End: () => Infinity,
};

/** The day under a horizontal position: 0 is the last close, negative days are earlier. */
export function dayAt(x, { place, shown }, count) {
  if (x >= (place.today + place.start) / 2) {
    return Math.min(count, Math.max(1, Math.ceil((x - place.start) / place.step)));
  }
  if (place.pastStep === 0) return 0;
  return Math.max(1 - shown, Math.min(0, Math.round((x - place.today) / place.pastStep)));
}

/** What the figure shows on one day. */
export function readingOf(day, data) {
  if (day <= 0) {
    const point = data.past.at(day - 1);
    return { kind: "past", day, date: point.date, close: point.close };
  }
  const point = data.ahead[day - 1];
  return {
    kind: "forecast", day, date: point.date, middle: point.predicted,
    ranges: { 50: [point.lower_50, point.upper_50], 80: [point.lower, point.upper], 95: [point.lower_95, point.upper_95] },
  };
}

function rowsOf(reading, { currency, hasMiddle }) {
  if (reading.kind === "past") return [["Close", price(reading.close, currency), "measured"]];
  const rows = Object.entries(reading.ranges).map(([level, [lower, upper]]) =>
    [`${level}% range`, rangeEnds(lower, upper, currency).join(" to "), level === "80" ? "main" : ""]);
  return hasMiddle ? [...rows, ["Middle", estimate(reading.middle, currency), ""]] : rows;
}

const titleOf = (reading, { assetType }) => (reading.kind === "past"
  ? shortDay(reading.date)
  : `${shortDay(reading.date)}, ${daysText(reading.day, assetType)} ahead`);

const spokenText = (reading, data) =>
  `${titleOf(reading, data)}. ${rowsOf(reading, data).map(([name, value]) => `${name} ${value}`).join(". ")}.`;

/** The marks of one reading: a line on that day, with a tick at every end of its ranges. */
function drawReading(reading, layout, data) {
  const x = Math.round(layout.place.x(reading.day)) + 0.5;
  const y = (value) => layout.y(Math.log(value / data.last));
  const rule = `M${x} ${layout.top}V${layout.bottom}`;
  const ticks = Object.entries(reading.ranges ?? {}).flatMap(([level, ends]) => {
    const arm = level === "80" ? 7 : 4;
    return ends.map((value) => `M${x - arm} ${y(value).toFixed(1)}h${2 * arm}`);
  });
  return [
    s("path", { class: "plate-reading-halo", d: rule }),
    s("path", { class: "plate-reading-rule", d: rule + ticks.join("") }),
    reading.kind === "past" && s("circle", { class: "plate-reading-dot", cx: x, cy: y(reading.close), r: 4.5 }),
  ];
}

class Reader {
  #stage;
  #line;
  #onRead;
  #layout = null;
  #data = null;
  /** Pixels per unit of the layout. */
  #scale = 1;
  #day = null;
  #readout = h("div", { class: "plate-readout", "aria-hidden": "true", hidden: true });
  // A finger keeps its reading until the next touch outside the figure.
  #onOutside = (event) => !this.#stage.contains(event.target) && this.#clear();
  // On the document, because a mouse reads the figure without giving it focus.
  #onEscape = (event) => event.key === "Escape" && this.#clear();

  constructor(stage, line, { onRead }) {
    this.#stage = stage;
    this.#line = line;
    this.#onRead = onRead;
    stage.append(this.#readout);
    this.#setAttributes({ tabindex: 0, role: "slider", "aria-label": "Read the figure day by day", "aria-orientation": "horizontal" });
    followPointer(stage, { read: ({ x }) => this.#readPlace(x), leave: () => this.#clear() });
    stage.addEventListener("keydown", (event) => this.#onKey(event));
    stage.addEventListener("blur", () => this.#clear());
    document.addEventListener("pointerdown", this.#onOutside);
  }

  /** Read from this layout and these data from now on. */
  show(layout, data, scale = 1) {
    this.#scale = scale;
    this.#layout = layout;
    this.#data = data;
    this.#setAttributes({ "aria-valuemin": 1 - layout.shown, "aria-valuemax": data.ahead.length });
    this.#clear();
    if (this.#canRead()) this.#describe(0);
  }

  destroy() {
    document.removeEventListener("pointerdown", this.#onOutside);
    document.removeEventListener("keydown", this.#onEscape);
  }

  #setAttributes(attributes) {
    for (const [name, value] of Object.entries(attributes)) this.#stage.setAttribute(name, value);
  }

  #canRead() {
    return this.#layout !== null && this.#data.past.length > 0;
  }

  #describe(day) {
    this.#setAttributes({ "aria-valuenow": day, "aria-valuetext": spokenText(readingOf(day, this.#data), this.#data) });
  }

  #read(wanted) {
    const day = Math.max(1 - this.#layout.shown, Math.min(this.#data.ahead.length, wanted));
    if (day === this.#day) return;
    this.#day = day;
    const reading = readingOf(day, this.#data);
    put(this.#readout, h("p", { class: "plate-readout-day" }, titleOf(reading, this.#data)),
      h("dl", {}, rowsOf(reading, this.#data).map(([name, value, kind]) =>
        h("div", { "data-kind": kind || null }, h("dt", {}, name), h("dd", {}, value)))));
    this.#readout.hidden = false;
    document.addEventListener("keydown", this.#onEscape);
    put(this.#line, ...drawReading(reading, this.#layout, this.#data));
    this.#movePanel();
    this.#describe(day);
    this.#onRead?.(reading);
  }

  #movePanel() {
    const scale = this.#scale;
    const [width, height] = [this.#readout.offsetWidth / scale, this.#readout.offsetHeight / scale];
    const { x, y } = placeReadout({ x: this.#layout.place.x(this.#day), isAhead: this.#day > 0, width, height, layout: this.#layout });
    this.#readout.style.transform = `translate(${Math.round(x * scale)}px, ${Math.round(y * scale)}px)`;
  }

  #clear() {
    if (this.#day === null) return;
    this.#day = null;
    this.#readout.hidden = true;
    document.removeEventListener("keydown", this.#onEscape);
    put(this.#line);
    this.#describe(0);
    this.#onRead?.(null);
  }

  #readPlace(x) {
    if (this.#canRead()) this.#read(dayAt(x / this.#scale, this.#layout, this.#data.ahead.length));
  }

  #onKey(event) {
    const move = KEYS[event.key];
    if (!move || !this.#canRead() || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    this.#read(move(this.#day ?? 0));
  }
}

/** Makes `stage` readable; marks are drawn in the group `line`. Returns { show(layout, data, scale), destroy() }. */
export const createReader = (stage, line, options) => new Reader(stage, line, options);
