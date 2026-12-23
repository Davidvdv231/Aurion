// Runs before the first paint. A classic script, because modules wait for the page.

// The theme: the page never flashes in the wrong one. Follows the system until the reader chooses.
(() => {
  const KEY = "aurion-theme";
  const root = document.documentElement;
  const system = window.matchMedia("(prefers-color-scheme: dark)");

  function saved() {
    try {
      const value = localStorage.getItem(KEY);
      return value === "light" || value === "dark" ? value : null;
    } catch {
      return null;
    }
  }

  function current() {
    return root.dataset.theme ?? (system.matches ? "dark" : "light");
  }

  /** The browser's own bars follow the page, not the system. */
  function colourBars() {
    for (const meta of document.querySelectorAll("meta[name='theme-color']")) {
      meta.media = meta.dataset.scheme === current() ? "all" : "not all";
    }
  }

  function changed() {
    colourBars();
    window.dispatchEvent(new CustomEvent("aurion:theme", { detail: current() }));
  }

  function toggle() {
    root.dataset.theme = current() === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(KEY, root.dataset.theme);
    } catch {
      // The choice then lasts for this visit.
    }
    changed();
  }

  const choice = saved();
  if (choice) root.dataset.theme = choice;
  colourBars();
  system.addEventListener("change", () => {
    if (!root.dataset.theme) changed();
  });
  window.aurionTheme = { current, toggle };
})();

// The files of the view in the address, asked for at once. Without this the browser finds each
// module only after it has read the one that imports it, and on a phone every step takes long.
// tests/web/preload.test.mjs fails when these lists and the imports differ.
(() => {
  // In the order in which they are needed. `later` is for main.js to ask, once the numbers are on
  // their way: a browser loads six files at a time, so figures would hold them up.
  const DATA = ["format", "library", "words"];
  const COMMON = ["components/figure-slot", "components/watch-button", "components/choice", "messages"];
  const FILES = {
    market: {
      first: ["market-data", ...DATA, "views/market", "components/asset-list", "components/asset-row", ...COMMON],
      later: ["figures/mini", "figures/density"],
    },
    asset: {
      first: [
        "forecast-data", ...DATA, "views/asset", "views/asset-lead", "views/asset-details", "views/asset-tests",
        "views/asset-sources", "components/checks", "components/lazy", ...COMMON,
      ],
      later: [
        "figures/tally", "figures/plate", "figures/plate-layout", "figures/plate-labels", "figures/plate-text",
        "figures/plate-reader", "figures/column", "figures/density", "figures/measure", "figures/motion", "figures/scale", "numbers", "pointer",
      ],
    },
    how: { first: ["views/how", "components/figure-slot", "components/lazy", "messages"], later: ["figures/tally"] },
    missing: { first: ["views/missing"], later: [] },
    opening: {
      first: [
        "opening.css", "opening/opening", "opening/scene", "opening/timeline", "opening/replay", "opening/mark",
        "past-tests/inks", "past-tests/crossing", "figures/density", "figures/measure", "format", "numbers",
      ],
      later: [],
    },
  };
  const asked = new Set();

  function ask(file) {
    if (asked.has(file)) return;
    asked.add(file);
    const link = document.createElement("link");
    if (file.endsWith(".css")) Object.assign(link, { rel: "preload", as: "style", href: `/css/${file}` });
    else Object.assign(link, { rel: "modulepreload", href: `/js/${file}.js` });
    document.head.append(link);
  }

  function preload(name) {
    [...FILES[name].first, ...FILES[name].later].forEach(ask);
  }

  function viewOf(hash) {
    if (/^#?\/?$/.test(hash)) return "market";
    if (/^#\/how\/?$/.test(hash)) return "how";
    return /^#\/(stock|crypto)\/./.test(hash) ? "asset" : "missing";
  }

  /** The same questions as in main.js and opening-moment.js, which have the last word. */
  function isFirstVisit() {
    const reasonsNotTo = ["(prefers-reduced-motion: reduce)", "(max-width: 480px) and (max-height: 350px)"];
    try {
      return !reasonsNotTo.some((query) => window.matchMedia(query).matches) && !localStorage.getItem("aurion-opening-seen");
    } catch {
      return false;
    }
  }

  const view = viewOf(window.location.hash);
  document.documentElement.dataset.view = view;
  // The opening covers the market, so its files go first.
  if (view === "market" && isFirstVisit()) FILES.opening.first.forEach(ask);
  FILES[view].first.forEach(ask);
  window.aurionPreload = preload;
})();
