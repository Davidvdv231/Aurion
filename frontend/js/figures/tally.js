// One hundred marks: tall where the range held, short where it missed, and a line at the number it
// was built for. A picture of a count, so it says the count in words as well.

import { put, s } from "../dom.js";

const MARKS = 100;
const TEN = 10;
const HEIGHT = 28;
/** The line at the target reaches this far past the marks. */
const REACH = 4;
const INK_SHARE = 0.62;
const LEAST_BREAK = 1;

const outOf100 = (share) => Math.round(share * MARKS);

/** Left edges of the marks on whole device pixels. What is left over goes between the tens. */
export function placeMarks(width, dpr = 1) {
  const snap = (value) => Math.floor(value * dpr) / dpr;
  const breaks = MARKS / TEN - 1;
  const step = Math.max(1 / dpr, snap((width - breaks * LEAST_BREAK) / MARKS));
  const wide = Math.max(0, snap((width - MARKS * step) / breaks));
  const mark = Math.max(1 / dpr, Math.round(step * INK_SHARE * dpr) / dpr);
  const left = (index) => index * step + Math.floor(index / TEN) * wide;
  return { mark, xs: Array.from({ length: MARKS }, (_, index) => left(index)), between: (count) => (left(count - 1) + mark + left(count)) / 2 };
}

/** { held, target }, where `held` is null for a range that was not tested. */
export function countOf(evaluation) {
  const isTested = evaluation.range_verdict !== "untested" && Number.isFinite(evaluation.range_held);
  return { held: isTested ? outOf100(evaluation.range_held) : null, target: outOf100(evaluation.range_level) };
}

function describe({ held, target }) {
  if (held === null) return `This range has not been tested. It is built to hold on ${target} of 100 days.`;
  return `The range held on ${held} of 100 test days and missed on ${MARKS - held}. It is built to hold on ${target}.`;
}

export function createTally(container, evaluation) {
  const marks = Array.from({ length: MARKS }, () => s("rect", { class: "tally-mark", y: 0, height: HEIGHT }));
  const gap = s("rect", { class: "tally-gap", y: -REACH, height: HEIGHT + 2 * REACH, width: 5 });
  const target = s("rect", { class: "tally-target", y: -REACH, height: HEIGHT + 2 * REACH, width: 2 });
  const svg = s("svg", { class: "tally", role: "img" }, marks, gap, target);
  let shown = countOf(evaluation);
  put(container, svg);

  function place() {
    const width = svg.clientWidth;
    if (width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const { mark, xs, between } = placeMarks(width, dpr);
    marks.forEach((element, index) => {
      element.setAttribute("x", xs[index]);
      element.setAttribute("width", mark);
    });
    const middle = Math.round((between(shown.target) - 1) * dpr) / dpr;
    target.setAttribute("x", middle);
    gap.setAttribute("x", middle - 1.5);
  }

  function count() {
    svg.setAttribute("aria-label", describe(shown));
    marks.forEach((element, index) => {
      element.dataset.day = shown.held === null ? "unknown" : index < shown.held ? "held" : "missed";
    });
  }

  const size = new ResizeObserver(place);
  count();
  place();
  size.observe(svg);
  return {
    update(next) {
      shown = countOf(next);
      count();
      place();
    },
    destroy() {
      size.disconnect();
      put(container);
    },
  };
}
