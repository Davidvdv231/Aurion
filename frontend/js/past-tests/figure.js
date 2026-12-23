// The figure: the flat map, the relief and the change between them. Draws only when something moved.

import { reducedMotion } from "../dom.js";
import { clamp } from "../numbers.js";
import { drawAxes } from "./axes.js";
import { CHANGE, START, limit, pick } from "./camera.js";
import { frameOf, heightOf, viewAt } from "./frame.js";
import { readInks } from "./inks.js";
import { mapColors, paintMap } from "./map.js";
import { outline, valueAt } from "./surface.js";
import { listen } from "./turning.js";

const MAX_RATIO = 2;
/** Below this there is no room for a map. A browser reports such widths while it lays out for paper. */
const LEAST_WIDTH = 120;

/** Whether this browser gives out a WebGL2 context at all. */
export function hasWebGL2() {
  const context = document.createElement("canvas").getContext("webgl2");
  context?.getExtension("WEBGL_lose_context")?.loseContext();
  return context !== null;
}

function sizeCanvas(canvas, { width, height }, ratio) {
  Object.assign(canvas, { width: Math.round(width * ratio), height: Math.round(height * ratio) });
  const ctx = canvas.getContext("2d");
  ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  return ctx;
}

export class Figure {
  #canvases;
  #events;
  #data = null;
  #frame = null;
  #inks = null;
  #picked = { test: 0, day: null, isChosen: false };
  #pose = START;
  // The point that stays in its place while zooming, as [x, y, z] in the block.
  #focus = [0, 0, 0];
  // 0 is flat, 1 is the relief. `#change` holds the running change, if any.
  #share = 0;
  #change = null;
  #relief = null;
  #request = 0;
  #stop;

  /** `events.point(test, day, isClick)`, `events.leave()` and `events.mode(isRelief, failed)`. */
  constructor(canvases, events) {
    this.#canvases = canvases;
    this.#events = events;
    this.#stop = listen(canvases.axes, {
      turn: (step) => this.turn(step),
      point: (x, y, isClick) => this.#point(x, y, isClick),
      leave: () => events.leave(),
      isTurnable: () => this.isRelief,
    });
  }

  /** True from the moment the reader asks for the relief until they ask for the map again. */
  get isRelief() {
    return this.#change ? this.#change.to === 1 : this.#share === 1;
  }

  /** `picked` is { test, day, isChosen } in the new data: an older pick may not exist any more. */
  setData(data, picked) {
    this.#data = data;
    this.#picked = picked;
    this.#pose = { ...this.#pose, zoom: 1 };
    this.#relief?.setSurface(data.surface);
    if (this.#frame) this.#paint();
  }

  resize(width) {
    if (width < LEAST_WIDTH || width === this.#frame?.screen.width) return;
    this.#frame = frameOf(width);
    this.recolor();
  }

  recolor() {
    if (!this.#frame) return;
    this.#inks = readInks(this.#canvases.stage);
    this.#relief?.setColors(mapColors(this.#inks));
    this.#paint();
  }

  /** The sizes from frameOf(), or null before the page gave the figure a width. */
  get frame() {
    return this.#frame;
  }

  select(test, day, isChosen) {
    this.#picked = { test, day, isChosen };
    this.#redraw();
  }

  turn({ yaw = 0, tilt = 0, zoom = 1 }) {
    if (!this.isRelief) return;
    const { yaw: oldYaw, tilt: oldTilt, zoom: oldZoom } = this.#pose;
    if (zoom !== 1 && oldZoom === 1) this.#focus = this.#pointToKeep();
    this.#pose = limit({ yaw: oldYaw + yaw, tilt: oldTilt + tilt, zoom: oldZoom * zoom });
    this.#redraw();
  }

  reset() {
    this.#pose = START;
    this.#redraw();
  }

  async toggle() {
    if (this.isRelief) return this.#changeTo(0);
    const problem = await this.#prepareRelief();
    return problem ? this.#dropRelief(problem) : this.#changeTo(1);
  }

  /** The flat map with the inks that hold now, at once: for printing. */
  flatten() {
    this.#share = 0;
    this.#change = null;
    this.#showCanvases();
    this.recolor();
    this.#events.mode(false);
  }

  destroy() {
    cancelAnimationFrame(this.#request);
    this.#stop();
    this.#release();
    this.#data = null;
  }

  /** Null when the relief is ready, otherwise what #dropRelief has to say. */
  async #prepareRelief() {
    if (this.#relief) return null;
    const file = await import("./relief.js").catch(() => null);
    if (!file) return "missing";
    if (this.#relief) return null;
    // The page went on to something else, so nobody will read this.
    if (!this.#data) return "failed";
    try {
      this.#relief = file.createRelief(this.#canvases.relief, () => this.#dropRelief(this.isRelief ? "stopped" : null));
      this.#relief?.setSurface(this.#data.surface);
      this.#relief?.setColors(mapColors(this.#inks));
      return this.#relief ? null : "failed";
    } catch {
      return "failed";
    }
  }

  #release() {
    this.#relief?.destroy();
    this.#relief = null;
  }

  /**
   * Back to the flat map, which holds the same tests. `reason` is "failed" when this browser cannot draw a
   * relief, "missing" when the file for it did not come, and "stopped" when the browser took this one back: then
   * the reader can ask for another. Null when the reader was looking at the map already.
   */
  #dropRelief(reason) {
    if (!this.#data) return;
    this.#release();
    // A canvas that lost its context cannot get another one.
    const fresh = this.#canvases.relief.cloneNode();
    this.#canvases.relief.replaceWith(fresh);
    this.#canvases = { ...this.#canvases, relief: fresh };
    this.#share = 0;
    this.#change = null;
    this.#showCanvases();
    this.#redraw();
    this.#events.mode(false, reason);
  }

  #changeTo(to) {
    this.#events.mode(to === 1);
    if (reducedMotion()) {
      this.#share = to;
      this.#change = null;
    } else this.#change = { from: this.#share, to, start: null };
    this.#redraw();
  }

  #redraw() {
    if (!this.#request) this.#request = requestAnimationFrame((now) => this.#tick(now));
  }

  #tick(now) {
    this.#request = 0;
    if (this.#change) {
      this.#change.start ??= now;
      const { from, to, start } = this.#change;
      const share = clamp((now - start) / (CHANGE.duration * Math.abs(to - from) || 1));
      this.#share = from + (to - from) * share;
      if (share === 1) this.#change = null;
    }
    this.#clearAxes();
    this.#draw();
    if (this.#change) this.#redraw();
  }

  /** Not part of #draw(): on paper, clearing the upper canvas would wipe out the map under it. */
  #clearAxes() {
    const { width, height } = this.#frame?.screen ?? {};
    if (width) this.#canvases.axes.getContext("2d").clearRect(0, 0, width, height);
  }

  /** The map itself changes only with its size, its data or the theme. */
  #paint() {
    if (!this.#data || !this.#frame) return;
    const { screen, flat } = this.#frame;
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_RATIO);
    const ctx = sizeCanvas(this.#canvases.map, screen, ratio);
    paintMap(ctx, this.#data.history.moves, mapColors(this.#inks), flat, ratio);
    sizeCanvas(this.#canvases.axes, screen, ratio);
    this.#draw();
  }

  #view() {
    const { surface } = this.#data;
    const height = heightOf(this.#frame, surface);
    const tops = this.#share > 0 ? outline(surface, this.#frame.flat, height) : [];
    const view = viewAt(this.#frame, this.#pose, this.#share, tops, this.#focus);
    return { ...view, height: height * view.rise };
  }

  #draw() {
    if (!this.#data || !this.#frame) return;
    const { screen } = this.#frame;
    const { camera, rise, labels, height } = this.#view();
    if (this.#share > 0) {
      const ratio = Math.min(window.devicePixelRatio || 1, MAX_RATIO);
      const { test, isChosen } = this.#picked;
      this.#relief?.draw({ view: camera, screen, ratio, height, blend: rise, picked: isChosen ? test : -1 });
    }
    this.#showCanvases();
    const figure = { ...this.#data.axes, picked: { ...this.#picked, points: this.#pointsOf(this.#picked.test, height) } };
    drawAxes(this.#canvases.axes.getContext("2d"), camera, screen, figure, {
      inks: this.#inks,
      flat: clamp(1 - this.#share * 8),
      raised: labels,
      height,
    });
  }

  #showCanvases() {
    this.#canvases.relief.hidden = this.#share === 0;
    this.#canvases.map.hidden = this.#share > 0;
  }

  /** What the reader looks at: the picked point, or the middle of the block. */
  #pointToKeep() {
    const { flat } = this.#frame;
    const { test, day, isChosen } = this.#picked;
    if (!isChosen) return [flat.width / 2, 0, flat.depth / 2];
    const points = this.#pointsOf(test, heightOf(this.#frame, this.#data.surface));
    return points[day ?? Math.floor(points.length / 2)];
  }

  /** One test as points on the surface. */
  #pointsOf(test, height) {
    const { flat } = this.#frame;
    const { columns, rows, values } = this.#data.surface;
    const x = ((test + 0.5) / columns) * flat.width;
    return Array.from({ length: rows }, (_, row) => [
      x,
      Math.abs(values[row * columns + test]) * height,
      ((row + 0.5) / rows) * flat.depth,
    ]);
  }

  #point(x, y, isClick) {
    if (!this.#data || this.#change) return;
    const { columns, rows, highest } = this.#data.surface;
    const { flat } = this.#frame;
    const { camera, height } = this.#view();
    const heightAt = (across, down) =>
      Math.abs(valueAt(this.#data.surface, (across / flat.width) * columns, (down / flat.depth) * rows)) * height;
    const hit = pick(camera, heightAt, highest * height, x, y);
    if (!hit) return isClick ? undefined : this.#events.leave();
    const test = clamp(Math.floor((hit.x / flat.width) * columns), 0, columns - 1);
    const day = clamp(Math.floor((hit.z / flat.depth) * rows), 0, rows - 1);
    this.#events.point(test, day, isClick);
  }
}
