// The few icons Aurion uses. All are decoration next to a text or an accessible name.

import { s } from "../dom.js";

const PATHS = {
  bookmark: "M5 3.75h10v13l-5-3.6-5 3.6z",
  notice: "M1 1h18v18H1zM10 5v6M10 13.4v1.9",
  pass: "m4.5 10.6 3.6 3.6 7.4-8.4",
  fail: "m5.5 5.5 9 9M14.5 5.5l-9 9",
};

export function icon(name) {
  return s("svg", { viewBox: "0 0 20 20", class: `icon icon-${name}`, "aria-hidden": "true", focusable: "false" },
    s("path", { d: PATHS[name] }));
}

/** The Aurion symbol, whose bars develop one by one while something loads. */
export function symbol(className) {
  return s("svg", { viewBox: "0 0 26 26", class: className, "aria-hidden": "true", focusable: "false" },
    ["M1.6 12h7v2h-7z", "M10.2 9h4.25v8H10.2z", "M15.85 6.5h2.615v13H15.85z", "M19.865 3.5h1.789v19h-1.789z", "M23.054 0h1.308v26h-1.308z"]
      .map((d) => s("path", { d })));
}
