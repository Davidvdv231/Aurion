// One test in words and as a small plate: the range as it was drawn, and the price that followed.

import { h, put, s } from "../dom.js";
import { createColumn, setTones } from "../figures/column.js";
import { FITTED_SHAPE, plateExposure, toneStops } from "../figures/density.js";
import { dashes, lengthOf } from "../figures/scale.js";
import { cutAtEdge } from "./crossing.js";
import { EDGE, storyOf } from "./measures.js";
import { madeOn, tell, tellDay } from "./words.js";

const WIDTH = 300;
const HEIGHT = 132;
const PAD = 8;
const DASH = 12;
/** Height of the picture against the range. The pale ends of the last columns run off it. */
const ROOM = 1.3;

let pictures = 0;

/** The range widens with the square root of the days, so a move of 100 lies on a widening edge. */
export function pathOf(test) {
  const edge = test.map((_, index) => Math.sqrt(index + 1));
  return {
    edge,
    path: test.map((move, index) => (move / EDGE) * edge[index]),
  };
}

const lineThrough = (points) => points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");

class Picture {
  #id = `past-test-${++pictures}`;
  #step = 1;
  #held = 1;
  #defs = s("defs");
  #days = s("g");
  #lines = Object.fromEntries(["halo", "edge", "casing", "inside", "outside"]
    .map((name) => [name, s("path", { class: `past-tests-${name}` })]));
  #dot = s("circle", { class: "past-tests-dot", r: 4.5 });
  element = s("svg", { class: "past-tests-picture", viewBox: `0 0 ${WIDTH} ${HEIGHT}`, "aria-hidden": "true" },
    this.#defs, this.#days, Object.values(this.#lines),
    this.#dot);

  /** The columns stay the same from test to test; only their height changes. */
  setRange(horizon, held) {
    const exposure = plateExposure(FITTED_SHAPE);
    this.#step = (WIDTH - 2 * PAD) / (horizon + 0.5);
    this.#held = held;
    const columns = Array.from({ length: horizon }, (_, index) => {
      const width = Math.sqrt(index + 1);
      const column = createColumn(`${this.#id}-${index}`);
      setTones(column.ink, toneStops(FITTED_SHAPE, width, exposure));
      column.group.setAttribute("transform", `translate(${this.#x(index + 0.55)} 0) scale(${this.#step * 0.9} ${width * FITTED_SHAPE.outer})`);
      return column;
    });
    put(this.#defs, columns.map(({ ink }) => ink));
    put(this.#days, columns.map(({ group }) => group));
  }

  show(test, day) {
    const { edge, path } = pathOf(test);
    const reach = Math.max(edge.at(-1) * ROOM, ...path.map((value) => Math.abs(value) * 1.1));
    const perMove = (HEIGHT / 2) / reach;
    const place = ([at, value]) => [this.#x(at), HEIGHT / 2 - value * perMove];
    this.#days.setAttribute("transform", `translate(0 ${HEIGHT / 2}) scale(1 ${perMove})`);
    this.#drawEdges(edge, place);
    const pieces = cutAtEdge(path, edge.map((value) => -value), edge)
      .map(({ from, to, outside }) => ({ outside, d: lineThrough([place(from), place(to)]) }));
    const joined = (some) => some.map(({ d }) => d).join("");
    this.#lines.casing.setAttribute("d", joined(pieces));
    this.#lines.inside.setAttribute("d", joined(pieces.filter(({ outside }) => !outside)));
    this.#lines.outside.setAttribute("d", joined(pieces.filter(({ outside }) => outside)));
    const [x, y] = day === null ? [0, 0] : place([day + 1, path[day]]);
    this.#dot.setAttribute("visibility", day === null ? "hidden" : "visible");
    this.#dot.setAttribute("cx", x);
    this.#dot.setAttribute("cy", y);
  }

  #x(day) {
    return PAD + day * this.#step;
  }

  /** Inked for the share of tests that held, as on the plate. */
  #drawEdges(edge, place) {
    const sides = [1, -1].map((side) => edge.map((value, index) => place([index + 1, side * value])));
    const { drawn, open, offset } = dashes(lengthOf(sides[0]), this.#held, DASH);
    const { halo, edge: line } = this.#lines;
    for (const element of [halo, line]) element.setAttribute("d", sides.map(lineThrough).join(""));
    line.style.strokeDasharray = `${drawn} ${open}`;
    line.style.strokeDashoffset = offset;
  }
}

/** The part of the page that tells about one test. */
export function createStory() {
  const picture = new Picture();
  const title = h("h3", {});
  const words = h("p", {});
  const single = h("p", { class: "past-tests-day" });
  return {
    element: h("div", { class: "past-tests-story" }, picture.element, h("div", {}, title, words, single)),
    setRange: (horizon, held) => picture.setRange(horizon, held),
    /** `hint` stands where the reading of a day comes, as long as no day is chosen. */
    show(test, iso, day, hint = "") {
      picture.show(test, day);
      title.textContent = madeOn(iso);
      words.textContent = tell(storyOf(test));
      single.textContent = day === null ? hint : tellDay(test, day);
    },
  };
}
