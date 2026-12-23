// The checks that similar periods have to pass, with their outcome in words and as an icon.

import { h } from "../dom.js";
import { icon } from "./icons.js";

/** `checks` as checkList() in words.js gives them. */
export function createChecks(checks) {
  return h("ul", { class: "checks" }, checks.map(({ label, text, passed }) => h("li", { "data-passed": String(passed) },
    icon(passed ? "pass" : "fail"),
    h("p", {}, h("b", {}, `${label}: ${passed ? "passed" : "failed"}.`), " ", h("span", { class: "check-text" }, text)))));
}
