// The same tests as numbers: how often the range held, by quarter and by days ahead.

import { h } from "../dom.js";
import { count } from "../format.js";
import { dayGroups, heldShare, quarterRows } from "./measures.js";
import { groupName, heldText, quarterName } from "./words.js";

function row(name, tests, shares, held) {
  return h(
    "tr",
    {},
    // Takes the place of the column with the number of tests where that does not fit.
    h("th", { scope: "row" }, name, h("span", { class: "past-tests-count" }, `${count(tests)} ${tests === 1 ? "test" : "tests"}`)),
    h("td", {}, count(tests)),
    ...shares.map((value) => h("td", {}, heldText(value))),
    h("td", {}, heldText(held)),
  );
}

/** Lets a quarter break in front of its year only: "Jul to Sep" over "2025". */
const joined = (text) => text.replace(/ to /g, "\u00a0to\u00a0");

export function createTable(history) {
  const groups = dayGroups(history.horizon_days);
  const rows = quarterRows(history, groups);
  const heads = ["Made in", "Tests", ...groups.map(groupName), "All days"];
  return h(
    "div",
    { class: "table-scroll past-tests-scroll", tabindex: "0", role: "group", "aria-label": "Table of past tests" },
    h(
      "table",
      { class: "past-tests-table" },
      h("caption", {}, h("span", {}, "How often the range held, by when the forecast was made and how many days ahead.")),
      h("thead", {}, h("tr", {}, ...heads.map((name) => h("th", { scope: "col" }, name)))),
      h("tbody", {}, ...rows.map(({ quarter, tests, shares, held }) => row(joined(quarterName(quarter)), tests, shares, held))),
      h(
        "tfoot",
        {},
        row("All tests", history.moves.length, groups.map((group) => heldShare(history.moves, group)), history.held),
      ),
    ),
  );
}
