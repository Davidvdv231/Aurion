// The opening: a real forecast that failed, replayed in about seven seconds on the first visit.
// A modal dialog covers the page while the app loads behind it.

import { h, reducedMotion } from "../dom.js";
import { onThemeChange, readInks } from "../past-tests/inks.js";
import { replay } from "./replay.js";
import { drawScene, stage } from "./scene.js";
import { CAPTIONS, MOMENTS, advance, progress } from "./timeline.js";

// More pixels than this cost time that nobody can see.
const MAX_PIXELS = 6e6;
const FADE = 240;
/** Too small for words and figure together, as in a window at 400% zoom. The same as in opening.css and main.js. */
const NO_ROOM = "(max-width: 480px) and (max-height: 350px)";
/** Moments that together use every font, shape and dash of the film. */
const REHEARSAL = [MOMENTS.price, MOMENTS.retreat[0] + 1, MOMENTS.end];
const CANVAS_FONTS = ['600 16px "Overpass"', '300 30px "Averia Serif Libre"'];

const SCRIPT = [
  { kind: "measured", title: "19 February 2020", note: "The S&P 500 fund, after its close." },
  {
    kind: "estimated",
    title: "A range built to hold 8 days in 10.",
    note: `Aurion would have drawn this one for the next ${replay.horizon} trading days.`,
  },
  {
    kind: "estimated",
    title: "It holds for one day.",
    note: `On day ${replay.firstOutside["80"]} the price closes below it.`,
  },
];

function captions() {
  return SCRIPT.map(({ kind, title, note }) =>
    h("div", { class: `opening-caption opening-${kind}`, "aria-hidden": "true" }, h("p", {}, title), h("p", { class: "opening-note" }, note)),
  );
}

function build(skip, playAgain) {
  const parts = {
    canvas: h("canvas", { class: "opening-figure", "aria-hidden": "true" }),
    skip: h("button", { class: "button opening-skip", type: "button", autofocus: true, onclick: skip }, "Skip"),
    enter: h("button", { class: "button opening-enter", type: "button", onclick: skip }, "See today's ranges"),
    again: h("button", { class: "button", type: "button", onclick: playAgain }, "Play again"),
    captions: captions(),
  };
  const held = Math.round(replay.heldBefore.share * 100);
  parts.still = h(
    "div",
    { class: "opening-still" },
    h("h2", { id: "opening-still-title" }, "A range can be wrong. ", h("span", {}, "Aurion shows how often.")),
    h(
      "p",
      { id: "opening-still-story", class: "opening-note" },
      `Until 19 February 2020 this range had held on ${held}% of test days. `,
      `Two days later the price fell out of it, and stayed out for the rest of the ${replay.horizon} trading days.`,
    ),
    h("div", { class: "opening-actions" }, parts.enter, parts.again),
  );
  parts.stage = h("div", { class: "opening-stage" }, parts.canvas, parts.skip, h("div", { class: "opening-words" }, ...parts.captions, parts.still));
  parts.dialog = h("dialog", { class: "opening", "aria-labelledby": "opening-still-title", "aria-describedby": "opening-still-story" }, parts.stage);
  return parts;
}

/** The sizes to draw with, or null where the figure is not shown. */
function measure({ canvas, still, skip }) {
  const wide = window.matchMedia("(min-aspect-ratio: 1/1)").matches;
  const [box, words, button] = [canvas, still, skip].map((node) => node.getBoundingClientRect());
  if (!box.width || !box.height) return null;
  return stage({
    width: box.width,
    height: box.height,
    wide,
    textTop: words.top - box.top,
    textLeft: words.left - box.left,
    textRight: words.right - box.left,
    margin: box.right - button.right,
    brandMiddle: button.top - box.top + button.height / 2,
  });
}

function fit(canvas, { width, height }) {
  const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_PIXELS / (width * height)));
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  canvas.getContext("2d").setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
}

/** Opens the replay. Returns `{ close() }`. `onClose` runs once, when the dialog is gone. */
export function playOpening({ onClose = () => {} } = {}) {
  const parts = build(() => close(), () => play());
  const { canvas, dialog, skip, still } = parts;
  /** Whenever one of these holds there is no film, only its last words. */
  const limits = ["(prefers-reduced-motion: reduce)", NO_ROOM].map((query) => window.matchMedia(query));
  const stops = [];
  let clock = { last: null, time: 0 };
  let frame = 0;
  let view = null;
  let inks = null;
  let isOpen = true;

  const draw = () => view && drawScene(canvas.getContext("2d"), clock.time, view, inks);

  /** The first use of a font or a shape is slow, so it happens before the film and out of sight. */
  function rehearse() {
    if (!view) return;
    view = { ...view };
    for (const time of REHEARSAL) drawScene(canvas.getContext("2d"), time, view, inks);
    draw();
  }

  function showWords() {
    const { time } = clock;
    const isStill = time >= MOMENTS.end;
    parts.captions.forEach((caption, index) => {
      const [from, until] = CAPTIONS[index];
      caption.classList.toggle("is-shown", !isStill && time >= from && time < until);
    });
    if (isStill === still.classList.contains("is-shown")) return;
    still.classList.toggle("is-shown", isStill);
    const hadFocus = dialog.contains(document.activeElement);
    skip.classList.toggle("is-gone", isStill);
    if (hadFocus) (isStill ? parts.enter : skip).focus({ preventScroll: true });
  }

  function tick(now) {
    clock = advance(clock, now);
    draw();
    showWords();
    frame = progress(clock.time, [0, MOMENTS.end]) < 1 ? requestAnimationFrame(tick) : 0;
  }

  function play() {
    cancelAnimationFrame(frame);
    const hasFilm = !limits.some(({ matches }) => matches);
    clock = { last: null, time: hasFilm ? 0 : MOMENTS.end };
    parts.again.hidden = !hasFilm;
    frame = requestAnimationFrame(tick);
  }

  function resize() {
    view = measure(parts);
    if (!view) return;
    fit(canvas, view);
    draw();
  }

  function remove() {
    if (!dialog.isConnected) return;
    dialog.close();
    dialog.remove();
    onClose();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    cancelAnimationFrame(frame);
    for (const stop of stops) stop();
    if (reducedMotion()) return remove();
    dialog.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE, easing: "ease-out", fill: "forwards" }).finished.then(remove, remove);
  }

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  document.body.append(dialog);
  dialog.showModal();
  inks = readInks(dialog);
  const observer = new ResizeObserver(resize);
  observer.observe(parts.stage);
  const changed = () => {
    inks = readInks(dialog);
    draw();
  };
  for (const limit of limits) limit.addEventListener("change", play);
  stops.push(() => observer.disconnect(), onThemeChange(changed), () => limits.forEach((limit) => limit.removeEventListener("change", play)));
  for (const font of CANVAS_FONTS) document.fonts.load(font).then(() => isOpen && rehearse(), () => {});
  resize();
  rehearse();
  play();
  return { close };
}
