// The similar periods as small figures that share one scale: what followed each of them, day by day.
// One can be picked. The buttons form one stop for the Tab key; arrow keys move between them.

import { createChoice } from "../components/choice.js";
import { h, put, reducedMotion, s } from "../dom.js";
import { change, days as daysText, shortDay } from "../format.js";

const WIDTH = 100;
const HEIGHT = 48;
const EDGE = 3;
const MOVE = { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
const LEAST_SCALE = 0.01;
const ORDERS = [{ value: "close", label: "Closest match" }, { value: "followed", label: "What followed" }];
const steady = { "vector-effect": "non-scaling-stroke" };

const usable = (path) => path.filter((move) => Number.isFinite(move) && move > -1);
export const outcomeOf = ({ path }) => usable(path).at(-1) ?? 0;

/** Indexes of the periods in the order asked for: as they came (closest first), or lowest outcome first. */
export function orderPeriods(periods, order) {
  const indexes = periods.map((_, index) => index);
  return order === "followed" ? indexes.sort((a, b) => outcomeOf(periods[a]) - outcomeOf(periods[b])) : indexes;
}

/** One scale for all periods, in log price: { y(move), zero }. */
export function sharedScale(periods) {
  const moves = periods.flatMap(({ path }) => usable(path).map(Math.log1p));
  const top = Math.max(LEAST_SCALE, ...moves);
  const bottom = Math.min(-LEAST_SCALE, ...moves);
  const y = (move) => EDGE + ((top - Math.log1p(move)) / (top - bottom)) * (HEIGHT - 2 * EDGE);
  return { y, zero: y(0) };
}

function drawPath(path, { y, zero }) {
  const moves = usable(path);
  const x = (day) => (day / Math.max(1, moves.length)) * WIDTH;
  const d = moves.map((move, index) => `L${x(index + 1).toFixed(1)} ${y(move).toFixed(1)}`).join("");
  return s("svg", { class: "similar-figure", viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: "none", "aria-hidden": "true", focusable: "false" },
    s("path", { class: "similar-zero", d: `M0 ${zero}H${WIDTH}`, ...steady }),
    s("path", { class: "similar-path", d: `M0 ${zero}${d}`, ...steady }));
}

function createPeriod(period, scale, assetType) {
  const outcome = change(outcomeOf(period) * 100);
  const after = daysText(period.path.length, assetType);
  return h("button", {
    class: "similar-pick", type: "button", "aria-pressed": "false", tabindex: -1,
    "aria-label": `${shortDay(period.start)} to ${shortDay(period.end)}. ${after} later: ${outcome}.`,
  },
  drawPath(period.path, scale),
  h("span", { class: "similar-outcome" }, outcome),
  h("span", { class: "similar-date" }, `after ${shortDay(period.end)}`));
}

/** The button an arrow key leads to. Up and down follow the rows as they are laid out. */
function neighbour(buttons, index, key) {
  const rowTop = buttons[index].offsetTop;
  const columns = buttons.filter((button) => button.offsetTop === buttons[0].offsetTop).length;
  const isOneRow = rowTop === buttons[0].offsetTop && columns === buttons.length;
  const steps = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: isOneRow ? 0 : columns, ArrowUp: isOneRow ? 0 : -columns };
  if (key === "Home") return 0;
  if (key === "End") return buttons.length - 1;
  if (!(key in steps)) return null;
  const next = index + steps[key];
  return next >= 0 && next < buttons.length ? next : index;
}

/** Let cells glide from their old place to the new one, so the eye can follow them. */
function glide(items, rearrange) {
  const before = items.map((item) => item.getBoundingClientRect());
  rearrange();
  if (reducedMotion()) return;
  items.forEach((item, index) => {
    const now = item.getBoundingClientRect();
    const [x, y] = [before[index].left - now.left, before[index].top - now.top];
    if (x || y) item.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], MOVE);
  });
}

/** What it is worth and what followed in words, and the choice of an order when there is something to order. */
function createBar(similar, limit, onOrder) {
  const choice = createChoice({ legend: "Order", options: ORDERS, value: "close", small: true, onChange: onOrder });
  return h("div", { class: "similar-bar" },
    h("p", {}, [limit, similar.narrative].filter(Boolean).join(" ")),
    similar.periods.length > 1 && choice.element);
}

/**
 * `similar` is explanation.similar of a forecast, `limit` says what similar periods are worth and
 * comes before what followed them. `onPick` gets the picked period, or null.
 * Returns { select(index | null), destroy() }; an index counts periods in the order of the API.
 */
export function createSimilar(container, { similar, limit, assetType, onPick = null }) {
  const { periods } = similar;
  const scale = sharedScale(periods);
  const buttons = periods.map((period) => createPeriod(period, scale, assetType));
  const items = buttons.map((button) => h("li", {}, button));
  const list = h("ul", { class: "similar-list" });
  let order = [];
  let picked = null;

  function stopAt(index) {
    buttons.forEach((button, other) => button.setAttribute("tabindex", other === index ? 0 : -1));
  }

  function arrange(name) {
    order = orderPeriods(periods, name);
    list.append(...order.map((index) => items[index]));
    stopAt(picked ?? order[0]);
  }

  function select(index) {
    picked = index !== null && periods[index] ? index : null;
    buttons.forEach((button, other) => button.setAttribute("aria-pressed", String(other === picked)));
    if (picked !== null) stopAt(picked);
  }

  function onClick(event) {
    const index = buttons.indexOf(event.target.closest("button"));
    if (index < 0) return;
    select(index === picked ? null : index);
    onPick?.(picked === null ? null : periods[picked]);
  }

  function onKey(event) {
    const shown = order.map((index) => buttons[index]);
    const index = shown.indexOf(event.target);
    const next = index < 0 || event.altKey || event.ctrlKey || event.metaKey ? null : neighbour(shown, index, event.key);
    if (next === null) return;
    event.preventDefault();
    stopAt(order[next]);
    shown[next].focus();
  }

  list.addEventListener("click", onClick);
  list.addEventListener("keydown", onKey);
  arrange("close");
  // One stop for the Tab key and arrow keys between the buttons: that is a toolbar.
  const toolbar = h("div", { role: "toolbar", "aria-label": "Similar periods and what followed" }, list);
  put(container, createBar(similar, limit, (name) => glide(items, () => arrange(name))), toolbar);
  return { select, destroy: () => put(container) };
}
