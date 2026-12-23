import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const JS = new URL("../../frontend/js/", import.meta.url);
const HTML = readFileSync(new URL("../index.html", JS), "utf8");
const read = (name) => readFileSync(new URL(`${name}.js`, JS), "utf8");

/** Names of the modules that a module imports: always, or only when it runs. */
function importsOf(name, pattern) {
  const base = new URL(`${name}.js`, JS);
  return [...read(name).matchAll(pattern)].map(([, path]) => new URL(path, base).href.slice(JS.href.length, -3));
}

/** Everything the browser has to load before `name` can run, itself included. */
function neededBy(name, seen = new Set()) {
  if (seen.has(name)) return seen;
  seen.add(name);
  importsOf(name, /^(?:import|\} from|export .* from)\s[^;]*?"(\.[^"]+)"/gm).forEach((next) => neededBy(next, seen));
  return seen;
}

const drawnBy = (name) => importsOf(name, /import\("(\.[^"]+)"\)/g);

/** Runs theme.js at an address and reports the view it saw and the modules it asked for. */
function firstRequests(hash, { hasSeenOpening = true, reducesMotion = false, isTiny = false } = {}) {
  const links = [];
  const root = { dataset: {} };
  const window = {
    location: { hash }, addEventListener() {}, dispatchEvent() {},
    matchMedia: (query) => ({ matches: (reducesMotion && query.includes("reduced-motion")) || (isTiny && query.includes("max-height")), addEventListener() {} }),
  };
  const document = {
    documentElement: root, querySelectorAll: () => [], createElement: () => ({}),
    head: { append: (link) => links.push(link.href) },
  };
  const localStorage = { getItem: (key) => (key === "aurion-opening-seen" && hasSeenOpening ? "true" : null) };
  runInNewContext(read("theme"), { window, document, localStorage, CustomEvent: class {} });
  const modules = (from) => links.slice(from).filter((href) => href.endsWith(".js")).map((href) => href.slice("/js/".length, -3));
  const asked = (from) => modules(from).sort();
  return { view: root.dataset.view, files: asked(0), order: modules(0), styles: () => links.filter((href) => href.endsWith(".css")), more(name) {
    const from = links.length;
    window.aurionPreload(name);
    return asked(from);
  } };
}

const page = [...HTML.matchAll(/modulepreload" href="\/js\/([^"]+)\.js"/g)].map(([, name]) => name);
const inPage = new Set([...page, "main"]);

/** The modules a view cannot start without, and the figures it draws as soon as its data is there. */
const VIEWS = {
  market: { address: "", entries: ["views/market", "market-data"], figures: drawnBy("components/asset-row") },
  asset: { address: "#/stock/AAPL?days=14", entries: ["views/asset", "forecast-data"], figures: ["figures/plate", "figures/tally"] },
  how: { address: "#/how", entries: ["views/how"], figures: ["figures/tally"] },
  missing: { address: "#/nowhere", entries: ["views/missing"], figures: [] },
};

test("the page asks at once for everything its main module needs", () => {
  assert.deepEqual([...inPage].sort(), [...neededBy("main")].sort());
});

for (const [view, { address, entries, figures }] of Object.entries(VIEWS)) {
  test(`the ${view} view asks at once for everything it needs, then for its figures, and for nothing else`, () => {
    const neededFor = (names) => [...new Set(names.flatMap((name) => [...neededBy(name)]))].filter((name) => !inPage.has(name)).sort();
    const first = firstRequests(address);
    const needed = neededFor(entries);
    assert.equal(first.view, view);
    assert.deepEqual(first.files, needed);
    assert.deepEqual(first.more(view), neededFor(figures).filter((name) => !needed.includes(name)));
  });
}

test("the opening asks at once for everything it needs", () => {
  const market = firstRequests("");
  const needed = [...neededBy("opening/opening")].filter((name) => !inPage.has(name) && !market.files.includes(name));
  assert.deepEqual(market.more("opening"), needed.sort());
  assert.deepEqual(market.styles(), ["/css/opening.css"]);
});

test("on a first visit the opening goes before the market that it covers", () => {
  const { order, styles } = firstRequests("", { hasSeenOpening: false });
  assert.deepEqual(styles(), ["/css/opening.css"]);
  assert.ok(order.indexOf("opening/opening") >= 0 && order.indexOf("opening/opening") < order.indexOf("views/market"));
  assert.ok(order.includes("market-data"));
});

test("theme.js and main.js agree on the windows that are too small for the opening", () => {
  const [, query] = read("main").match(/NO_ROOM_FOR_OPENING = "([^"]+)"/);
  assert.ok(read("theme").includes(`"${query}"`));
});

test("nobody loads an opening that will not play", () => {
  const plays = (hash, options) => firstRequests(hash, options).files.includes("opening/opening");
  assert.equal(plays("", { hasSeenOpening: true }), false);
  assert.equal(plays("", { hasSeenOpening: false, reducesMotion: true }), false);
  assert.equal(plays("", { hasSeenOpening: false, isTiny: true }), false);
  assert.equal(plays("#/stock/AAPL", { hasSeenOpening: false }), false);
});
