// A block that has to be read before the rest: a fallback, old prices, a failure.

import { h } from "../dom.js";
import { icon } from "./icons.js";

/**
 * Strong notices are printed in reverse: the numbers below are not the ones that were asked for.
 * `aside` stands next to the text where there is room.
 */
export function createNotice({ title, strong = false, testId = null, aside = null }, ...content) {
  return h("section", { class: `notice${strong ? " notice-strong" : ""}`, "data-testid": testId },
    icon("notice"),
    h("div", { class: "notice-body" }, h("h2", { class: "notice-title" }, title), ...content),
    aside && h("div", { class: "notice-aside" }, aside));
}
