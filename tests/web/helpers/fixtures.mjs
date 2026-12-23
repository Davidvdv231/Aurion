import { readFileSync } from "node:fs";

/** A fresh copy of a recorded API answer, so a test may change it. */
export function fixture(name) {
  return JSON.parse(readFileSync(new URL(`../../fixtures/api/${name}.json`, import.meta.url), "utf8"));
}
