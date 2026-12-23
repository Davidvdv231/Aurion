// Starts Aurion: shows the view for the address, and moves focus and scroll along with it.

import { announce } from "./announce.js";
import { ApiError } from "./api.js";
import { createFailure } from "./components/failure.js";
import { startSearch } from "./components/search.js";
import { h, put } from "./dom.js";
import { dropEarly } from "./early.js";
import { playOnFirstVisit } from "./opening-moment.js";
import { assetLink, formatRoute, parseRoute } from "./router.js";
import { startUpdates } from "./updates.js";

const VIEWS = {
  market: async () => (await import("./views/market.js")).createMarketView,
  asset: async () => (await import("./views/asset.js")).createAssetView,
  how: async () => (await import("./views/how.js")).createHowView,
  missing: async () => (await import("./views/missing.js")).createMissingView,
};

/** What the first view will ask for, so that its data and its code can travel at the same time. */
async function askForData(route) {
  if (route.view === "market") (await import("./market-data.js")).expectSuggestions();
  if (route.view === "asset") (await import("./forecast-data.js")).expectForecast(route);
}

/** Too small for the opening, as in a window at 400% zoom. The same as in opening.js and opening.css. */
const NO_ROOM_FOR_OPENING = "(max-width: 480px) and (max-height: 350px)";

const root = document.getElementById("main");
/** Part of the page itself, so that it is there before any script has run. */
const marketTitle = document.getElementById("market-title");
const positions = new Map();
let view = null;
let entry = null;
let asked = 0;
/** The search field gave up its focus for the address that is about to come. */
let isFromSearch = false;

/** Every history entry gets a number of its own, so Back can find its scroll position. */
function enter() {
  const known = history.state?.entry;
  entry = known ?? crypto.randomUUID();
  if (!known) history.replaceState({ entry }, "");
  return Boolean(known);
}

function rewrite(route) {
  const address = formatRoute(route);
  if (address !== window.location.hash) history.replaceState(history.state, "", address);
}

function setTitle() {
  document.title = view.title === "Aurion" ? "Aurion" : `${view.title} - Aurion`;
}

function markNavigation(route) {
  for (const link of document.querySelectorAll(".top-nav a")) {
    if (link.dataset.view === route.view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

/** The browser may keep a module that failed to load, so only a reload tries again for certain. */
function showUnreachable() {
  const failure = createFailure(new ApiError("offline"), { retry: () => window.location.reload() });
  put(root, h("div", { class: "wrap missing" }, h("h1", { tabindex: "-1" }, "Aurion"), failure.element));
  view = { title: "Aurion", ready: Promise.resolve(), accepts: () => false, destroy() {} };
}

/** Shows the view of an address. False when another address was asked for in the meantime. */
async function open(route) {
  const own = ++asked;
  const createView = await VIEWS[route.view]().catch(() => null);
  if (own !== asked) return false;
  view?.destroy();
  view = null;
  root.removeAttribute("aria-busy");
  document.documentElement.dataset.view = route.view;
  // `view` is not set yet when the asset view shows a forecast from memory at once.
  if (createView) view = createView(root, route, { rewrite, marketTitle, onTitle: () => view && setTitle() });
  else showUnreachable();
  setTitle();
  markNavigation(route);
  return true;
}

const focusTitle = () => root.querySelector("h1")?.focus({ preventScroll: true });
const goToTitle = () => root.querySelector("h1")?.focus();

/** Back returns to where the reader was. If the rows are still loading, once they are there. */
async function restoreScroll(target) {
  const own = entry;
  window.scrollTo(0, target);
  if (Math.abs(window.scrollY - target) < 2) return;
  const before = window.scrollY;
  await view.ready;
  if (entry === own && Math.abs(window.scrollY - before) < 2) window.scrollTo(0, target);
}

async function navigate() {
  const route = parseRoute(window.location.hash);
  const isReturn = enter();
  const wantsTitle = isFromSearch;
  isFromSearch = false;
  if (view?.accepts(route)) {
    // Whatever other view was on its way is no longer wanted.
    asked += 1;
    view.update(route);
    if (wantsTitle) goToTitle();
    return;
  }
  if (!await open(route)) return;
  focusTitle();
  announce(view.title);
  restoreScroll(isReturn ? positions.get(entry) ?? 0 : 0);
}

function startTheme() {
  const button = document.getElementById("theme");
  const label = () => {
    const text = window.aurionTheme.current() === "dark" ? "Use the light theme" : "Use the dark theme";
    button.setAttribute("aria-label", text);
    button.title = text;
  };
  button.addEventListener("click", () => window.aurionTheme.toggle());
  window.addEventListener("aurion:theme", label);
  label();
}

/** The router reads what follows "#", so a plain jump to #main would leave the page. */
function startSkipLink() {
  document.querySelector(".skip").addEventListener("click", (event) => {
    event.preventDefault();
    root.focus();
  });
}

/** The views a reader is likely to open next, once the first one has everything it needs. */
async function prepareNext() {
  await view.ready;
  const idle = window.requestIdleCallback ?? ((task) => setTimeout(task, 200));
  idle(() => ["asset", "market"].forEach(window.aurionPreload));
}

async function start() {
  history.scrollRestoration = "manual";
  const route = parseRoute(window.location.hash);
  enter();
  startTheme();
  startSkipLink();
  startSearch(document.getElementById("search"), ({ assetType, symbol }) => {
    const address = assetLink(assetType, symbol);
    // Already here: no navigation follows, so focus would be left nowhere.
    if (address === window.location.hash) return goToTitle();
    isFromSearch = true;
    window.location.hash = address;
  });
  if (!window.matchMedia(NO_ROOM_FOR_OPENING).matches) playOnFirstVisit(route, focusTitle);
  window.addEventListener("scroll", () => positions.set(entry, window.scrollY), { passive: true });
  window.addEventListener("hashchange", navigate);
  startUpdates();
  // When this fails the view asks for itself. The figures come after the numbers.
  askForData(route).catch(() => {}).then(() => window.aurionPreload(route.view));
  const isShown = await open(route);
  dropEarly();
  if (isShown) prepareNext();
}

start();
