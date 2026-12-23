// Every past test of the range on one asset: a flat map, the same map as a relief, and a table.

import { h, put, s } from "../dom.js";
import { dayTicks, monthTicks } from "./axes.js";
import { Figure, hasWebGL2 } from "./figure.js";
import { onThemeChange } from "./inks.js";
import { CUT, PALE, TONES } from "./map.js";
import { endedOutside, firstExample, stepDay, storyOf } from "./measures.js";
import { createStory } from "./story.js";
import { surfaceOf } from "./surface.js";
import { createTable } from "./table.js";
import { DEGREES_PER_KEY } from "./turning.js";
import {
  HOW_TO_READ_A_DAY, HOW_TO_READ_RELIEF, finding, howToRead, howToTurn, madeOn, overlap, tell, tellDay,
} from "./words.js";

const THUMB = 14;
const TIME_HEIGHT = 44;
// About as wide as a sheet of A4 between its margins, so the labels keep their size on paper.
const PAPER_WIDTH = 720;
const SHOW_RELIEF = "Show as a relief";
const SHOW_FLAT = "Back to the flat map";
/** Why there is a flat map although the reader asked for a relief. */
const WITHOUT_RELIEF = {
  failed: "This browser cannot draw the relief. The flat map shows the same tests.",
  // A browser does not ask again for a module that failed to load.
  missing: "The relief did not load. Reload the page to try again.",
  stopped: "The browser stopped the relief. You can show it again.",
};
const IDLE_WAIT = 1500;
const KEYS_ID = "past-tests-keys";
const DAY_STEPS = { ArrowDown: 1, ArrowUp: -1 };

const button = (text, onclick, attributes = {}) => h("button", { type: "button", class: "button", onclick, ...attributes }, text);

/** A button with a shorter text for a phone, which is a part of the longer one. */
const turnButton = (text, short, onclick) => h("button", { type: "button", class: "button", "aria-label": text, onclick },
  h("span", { class: "past-tests-long" }, text), h("span", { class: "past-tests-short" }, short));

const swatch = (name, share) => h("span", { class: `past-tests-swatch is-${name}`, "aria-hidden": "true", style: { "--share": `${share * 100}%` } });

function legend() {
  return h(
    "ul",
    { class: "past-tests-legend" },
    h("li", {}, "Last price", h("span", { class: "past-tests-tones" }, TONES.map((share) => swatch("tone", share))), "edge of the range"),
    h("li", {}, swatch("above", CUT), "Above the range"),
    h("li", {}, swatch("below", PALE), "Below the range"),
  );
}

function buildTurns({ turn, reset }) {
  return h("div", { class: "past-tests-turns" },
    turnButton("Turn left", "Left", () => turn({ yaw: 3 * DEGREES_PER_KEY })),
    turnButton("Turn right", "Right", () => turn({ yaw: -3 * DEGREES_PER_KEY })),
    turnButton("View higher", "Higher", () => turn({ tilt: -2 * DEGREES_PER_KEY })),
    turnButton("View lower", "Lower", () => turn({ tilt: 2 * DEGREES_PER_KEY })),
    turnButton("Reset view", "Reset", reset));
}

function buildSlider({ slide, step, refresh }) {
  return h("input", {
    class: "past-tests-slider",
    type: "range",
    min: 0,
    step: 1,
    "aria-label": "Forecast, by the day it was made",
    "aria-describedby": KEYS_ID,
    oninput: slide,
    onkeydown: (event) => {
      if (!(event.key in DAY_STEPS)) return;
      event.preventDefault();
      step(DAY_STEPS[event.key]);
    },
    onfocus: refresh,
    onblur: refresh,
  });
}

function build({ toggle, ...actions }) {
  const parts = {
    finding: h("p", { class: "past-tests-finding" }),
    reading: h("p", { class: "past-tests-for-map" }),
    toggle: button(SHOW_RELIEF, toggle, { class: "button is-waiting" }),
    turns: buildTurns(actions),
    map: h("canvas", { class: "past-tests-map" }),
    relief: h("canvas", { class: "past-tests-relief", hidden: true }),
    axes: h("canvas", { class: "past-tests-axes" }),
    blocks: s("svg", { class: "past-tests-blocks", "aria-hidden": "true" }),
    slider: buildSlider(actions),
    overlap: h("p", { class: "past-tests-overlap" }),
    status: h("p", { class: "past-tests-status", role: "status" }),
    story: createStory(),
    table: h("div", { class: "past-tests-numbers" }),
  };
  parts.stage = h("div", { class: "past-tests-stage" }, parts.map, parts.relief, parts.axes);
  const hasKeys = window.matchMedia("(any-pointer: fine)").matches;
  parts.root = h(
    "div",
    { class: "past-tests" },
    parts.finding,
    // Both texts keep their place, so the figure under them stays where it is.
    h("div", { class: "past-tests-reading" }, parts.reading, h("p", { class: "past-tests-for-relief" }, `${HOW_TO_READ_RELIEF} ${howToTurn(hasKeys)}`)),
    h("div", { class: "past-tests-bar" }, legend(), h("div", { class: "past-tests-controls" }, parts.turns, parts.toggle)),
    parts.stage,
    h("div", { class: "past-tests-time" }, parts.blocks, parts.slider),
    h("p", { id: KEYS_ID, hidden: true }, HOW_TO_READ_A_DAY),
    parts.overlap,
    parts.status,
    parts.story.element,
    parts.table,
  );
  return parts;
}

function prepare(history) {
  const { moves, origins, horizon_days: horizon } = history;
  const surface = surfaceOf(moves);
  const ended = endedOutside(moves);
  const axes = {
    ticks: monthTicks(origins),
    days: dayTicks(horizon),
    columns: moves.length,
    rows: horizon,
    longest: ended.longest,
    highest: surface.highest,
  };
  return { history, surface, ended, axes };
}

/** The scale bar under the map: one block for each test that shares no days with the others. */
function drawBlocks(svg, { screen, flat: { left, width } }, { moves, horizon_days: horizon }, test) {
  svg.setAttribute("viewBox", `0 0 ${screen.width} ${TIME_HEIGHT}`);
  // On paper the map stretches to the width of the sheet, and the blocks have to stay under it.
  svg.setAttribute("preserveAspectRatio", "none");
  const cell = width / moves.length;
  const count = Math.ceil(moves.length / horizon);
  const blocks = Array.from({ length: count }, (_, index) => {
    const from = index * horizon;
    const to = Math.min(from + horizon, moves.length);
    return s("rect", { class: index % 2 ? "is-open" : "is-filled", x: left + from * cell, y: 18.5, width: (to - from) * cell, height: 7 });
  });
  const reach = s("rect", { class: "is-reach", x: left + test * cell, y: 29, width: Math.min(horizon, moves.length - test) * cell, height: 3 });
  put(svg, ...blocks, reach);
}

/**
 * Fills `container` with the past tests in `history`, the answer of /api/range-history. `name` is
 * the asset in plain words. Returns `{ update(history), destroy() }`.
 */
export function createPastTests(container, { history, name }) {
  const parts = build({
    toggle: () => figure.toggle(),
    turn: (step) => figure.turn(step),
    reset: () => figure.reset(),
    slide: () => choose(Number(parts.slider.value), chosen.day),
    step: (step) => choose(chosen.test, stepDay(chosen.day, step, data.history.horizon_days)),
    refresh: () => show(chosen.test, chosen.day, chosen.isChosen),
  });
  const { map, relief, axes, stage, slider, story } = parts;
  let data = null;
  let chosen = { test: 0, day: null, isChosen: false };

  const figure = new Figure({ stage, map, relief, axes }, {
    point: (test, day, isClick) => (isClick ? choose(test, day) : show(test, day, true)),
    leave: () => show(chosen.test, chosen.day, chosen.isChosen),
    mode: showMode,
  });

  function show(test, day, isChosen) {
    const { moves, origins } = data.history;
    story.show(moves[test], origins[test], day, slider.matches(":focus-visible") ? HOW_TO_READ_A_DAY : "");
    slider.value = test;
    const reading = day === null ? "" : `${tellDay(moves[test], day)} `;
    slider.setAttribute("aria-valuetext", `${reading}${madeOn(origins[test])}. ${tell(storyOf(moves[test]))}`);
    parts.root.classList.toggle("has-choice", isChosen);
    if (figure.frame) drawBlocks(parts.blocks, figure.frame, data.history, test);
    figure.select(test, day, isChosen);
  }

  function choose(test, day) {
    chosen = { test, day, isChosen: true };
    show(test, day, true);
  }

  /** `reason` is a key of WITHOUT_RELIEF when the reader did not ask for the flat map. */
  function showMode(isRelief, reason = null) {
    const isOver = reason === "failed" || reason === "missing";
    const inUse = document.activeElement;
    const isGoing = !isRelief && (axes === inUse || parts.turns.contains(inUse) || (isOver && parts.toggle === inUse));
    parts.toggle.textContent = isRelief ? SHOW_FLAT : SHOW_RELIEF;
    parts.toggle.classList.toggle("is-waiting", isOver);
    // The controls of the relief go away with it, and take the focus along.
    if (isGoing) (isOver ? slider : parts.toggle).focus({ preventScroll: true });
    parts.root.classList.toggle("is-relief", isRelief);
    parts.status.textContent = WITHOUT_RELIEF[reason] ?? "";
    for (const [attribute, value] of [["tabindex", "0"], ["role", "group"]]) {
      if (isRelief) axes.setAttribute(attribute, value);
      else axes.removeAttribute(attribute);
    }
    axes.setAttribute("aria-label", `Past tests of ${name} as a ${isRelief ? "relief" : "map"}. The table below sums them up by quarter and by days ahead.`);
  }

  function layout(across) {
    figure.resize(across);
    if (!figure.frame) return;
    const { screen, isNarrow, isTight, flat: { left, width } } = figure.frame;
    const cell = width / data.history.moves.length;
    parts.root.classList.toggle("is-narrow", isNarrow);
    parts.root.classList.toggle("is-tight", isTight);
    stage.style.setProperty("aspect-ratio", `${screen.width} / ${screen.height}`);
    slider.style.setProperty("margin-left", `${left + cell / 2 - THUMB / 2}px`);
    slider.style.setProperty("width", `${width - cell + THUMB}px`);
    show(chosen.test, chosen.day, chosen.isChosen);
  }

  function update(next) {
    data = prepare(next);
    chosen = { test: firstExample(next.moves), day: null, isChosen: false };
    parts.finding.textContent = finding(data.ended, next);
    parts.reading.textContent = howToRead(next);
    parts.overlap.textContent = overlap(next);
    story.setRange(next.horizon_days, next.held);
    slider.max = next.moves.length - 1;
    put(parts.table, createTable(next));
    figure.setData(data, chosen);
    layout(stage.clientWidth);
  }

  put(container, parts.root);
  update(history);
  showMode(false, false);
  parts.toggle.classList.add("is-waiting");

  const observer = new ResizeObserver(() => layout(stage.clientWidth));
  observer.observe(stage);
  const idle = window.requestIdleCallback ?? ((task) => setTimeout(task, 200));
  idle(() => (hasWebGL2() ? parts.toggle.classList.remove("is-waiting") : (parts.toggle.hidden = true)), { timeout: IDLE_WAIT });
  const beforePrint = () => {
    parts.root.classList.add("is-printing");
    figure.flatten();
    layout(PAPER_WIDTH);
  };
  const afterPrint = () => {
    parts.root.classList.remove("is-printing");
    figure.recolor();
    layout(stage.clientWidth);
  };
  window.addEventListener("beforeprint", beforePrint);
  window.addEventListener("afterprint", afterPrint);
  const stopTheme = onThemeChange(() => figure.recolor());

  function destroy() {
    observer.disconnect();
    stopTheme();
    window.removeEventListener("beforeprint", beforePrint);
    window.removeEventListener("afterprint", afterPrint);
    figure.destroy();
    parts.root.remove();
  }

  return { update, destroy };
}
