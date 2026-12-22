// Writes the labels of the plate where the layout put them.

import { put, s } from "../dom.js";

const text = (x, y, words, name = "", anchor = "start") =>
  s("text", { x: x.toFixed(1), y: y.toFixed(1), class: name || null, "text-anchor": anchor }, words);
const fine = (d) => s("path", { class: "plate-fine", d });
const crisp = (value) => Math.round(value) + 0.5;

function bracket({ from, to, text: words }) {
  const [left, right, y] = [crisp(from), crisp(to) - 1, 28.5];
  return [
    fine(`M${left} ${y - 5}v10M${right} ${y - 5}v10M${left} ${y}H${right}`),
    text((left + right) / 2, y - 11, words, "", "middle"),
  ];
}

function dates({ dates: { labels, until }, height }) {
  const base = height - 30;
  return [
    fine(labels.map(({ x }) => `M${crisp(x)} ${base}v5`).join("")),
    ...labels.map(({ x, text: words }) => text(x, height - 8, words, "", "middle")),
    text(until.x, height - 8, until.text, "plate-strong", "middle"),
  ];
}

function close({ close: { heading, date, x, lines, finder }, today }) {
  return [
    s("path", { class: "plate-finder", d: `M${today.x} ${finder[0].toFixed(1)}V${finder[1].toFixed(1)}` }),
    text(x, lines[0], heading, "plate-strong", "end"),
    text(x, lines[1], date, "", "end"),
  ];
}

const VALUE_STYLE = { high: "plate-estimate", low: "plate-estimate", middle: "plate-estimate-small", last: "plate-strong", pick: "plate-strong" };

function wideEnd({ key, at, y, x, main: [value], note, stacked, leader }) {
  const isPicked = key === "pick";
  return s("g", { class: `plate-end plate-end-${key}` },
    fine(`M${leader.from} ${at.toFixed(1)}H${leader.from + 10}L${leader.to - 6} ${y.toFixed(1)}H${leader.to}`),
    stacked
      ? [text(x, y + (isPicked ? -3 : 6), value, VALUE_STYLE[key]), text(x, y + (isPicked ? 15 : 25), note)]
      : s("text", { x, y: (y + 5).toFixed(1) },
        s("tspan", { class: VALUE_STYLE[key] }, value), s("tspan", { dx: 7 }, note)));
}

function narrowEnd({ key, at, x, main: [value, { size }], note, baseline, width, more }) {
  const isHigh = key === "high";
  const rail = x + 5.5;
  return s("g", { class: `plate-end plate-end-${key}` },
    fine(`M${x + 1} ${at.toFixed(1)}H${rail}V${(baseline - (isHigh ? -5 : size)).toFixed(1)}`),
    s("text", { x, y: baseline.toFixed(1), class: "plate-estimate", "text-anchor": "end", style: { "font-size": `${size}px` } }, value),
    text(x - width - 7, baseline, note, "", "end"),
    more && s("text", { x, y: (baseline + 23).toFixed(1), "text-anchor": "end" },
      more[0], more[1] && s("tspan", { class: "plate-estimate-small", dx: 7 }, more[1])));
}

export function drawLabels(group, layout) {
  const { bracket: { ahead, past }, ticks, ends, wide } = layout;
  put(group,
    ticks.filter((tick) => tick.shown).map((tick) => text(0, tick.y + 5, tick.text)),
    dates(layout),
    past && bracket(past),
    bracket(ahead),
    close(layout),
    ends.map(wide ? wideEnd : narrowEnd));
}
