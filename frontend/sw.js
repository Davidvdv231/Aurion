// Keeps Aurion usable without a connection: the newest files when there is one, else the copies.

// CI replaces what follows "aurion-v" with the commit it deploys.
const CACHE_VERSION = "aurion-v0.7.0";

// Every file the page can ask for. tests/web/offline.test.mjs fails when one is missing here.
const ASSETS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icon.svg",
  "/css/app.css",
  "/css/base.css",
  "/css/figures.css",
  "/css/opening.css",
  "/css/past-tests.css",
  "/css/print.css",
  "/css/tokens.css",
  "/fonts/averia-serif-libre-light.woff2",
  "/fonts/overpass-latin-ext.woff2",
  "/fonts/overpass-latin.woff2",
  "/icons/symbol-180.png",
  "/icons/symbol-192.png",
  "/icons/symbol-512-maskable.png",
  "/icons/symbol-512.png",
  "/js/announce.js",
  "/js/api.js",
  "/js/components/asset-list.js",
  "/js/components/asset-row.js",
  "/js/components/checks.js",
  "/js/components/choice.js",
  "/js/components/failure.js",
  "/js/components/figure-slot.js",
  "/js/components/icons.js",
  "/js/components/lazy.js",
  "/js/components/notice.js",
  "/js/components/search.js",
  "/js/components/watch-button.js",
  "/js/contract.js",
  "/js/dom.js",
  "/js/early.js",
  "/js/failures.js",
  "/js/figures/column.js",
  "/js/figures/compare.js",
  "/js/figures/density.js",
  "/js/figures/drivers.js",
  "/js/figures/measure.js",
  "/js/figures/mini.js",
  "/js/figures/motion.js",
  "/js/figures/plate-labels.js",
  "/js/figures/plate-layout.js",
  "/js/figures/plate-reader.js",
  "/js/figures/plate-text.js",
  "/js/figures/plate.js",
  "/js/figures/scale.js",
  "/js/figures/similar.js",
  "/js/figures/table.js",
  "/js/figures/tally.js",
  "/js/forecast-data.js",
  "/js/format.js",
  "/js/library.js",
  "/js/main.js",
  "/js/market-data.js",
  "/js/matching.js",
  "/js/messages.js",
  "/js/numbers.js",
  "/js/opening-moment.js",
  "/js/opening/mark.js",
  "/js/opening/opening.js",
  "/js/opening/replay.js",
  "/js/opening/scene.js",
  "/js/opening/timeline.js",
  "/js/past-tests/axes.js",
  "/js/past-tests/camera.js",
  "/js/past-tests/crossing.js",
  "/js/past-tests/example.js",
  "/js/past-tests/figure.js",
  "/js/past-tests/frame.js",
  "/js/past-tests/inks.js",
  "/js/past-tests/map.js",
  "/js/past-tests/measures.js",
  "/js/past-tests/past-tests.js",
  "/js/past-tests/relief.js",
  "/js/past-tests/shaders.js",
  "/js/past-tests/story.js",
  "/js/past-tests/surface.js",
  "/js/past-tests/table.js",
  "/js/past-tests/turning.js",
  "/js/past-tests/words.js",
  "/js/pointer.js",
  "/js/router.js",
  "/js/storage.js",
  "/js/styles.js",
  "/js/theme.js",
  "/js/updates.js",
  "/js/views/asset-details.js",
  "/js/views/asset-lead.js",
  "/js/views/asset-sources.js",
  "/js/views/asset-tests.js",
  "/js/views/asset.js",
  "/js/views/how.js",
  "/js/views/market.js",
  "/js/views/missing.js",
  "/js/words.js",
];

self.addEventListener("install", (event) => {
  // "reload" goes past the browser's own cache, so one version never mixes files of two.
  const requests = ASSETS.map((path) => new Request(path, { cache: "reload" }));
  event.waitUntil(caches.open(CACHE_VERSION).then((cache) => cache.addAll(requests)));
  // No skipWaiting: a new version waits until the reader presses Reload, so the page never
  // changes while someone is reading a forecast.
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  const isOld = (key) => key.startsWith("aurion-") && key !== CACHE_VERSION;
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter(isOld).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

/** The API's own error shape, so the page can tell "no connection" from a failing server. */
function offlineAnswer() {
  const error = { code: "offline", message: "There is no connection.", retryable: true };
  return new Response(JSON.stringify({ error }), { status: 503, headers: { "Content-Type": "application/json" } });
}

/** What a proxy answers while no server stands behind it, as during a deploy. */
const GATEWAY_FAILURES = [502, 503, 504];

async function copyOf(path, isNavigation) {
  const cache = await caches.open(CACHE_VERSION);
  return await cache.match(path) ?? (isNavigation ? cache.match("/index.html") : undefined);
}

async function networkFirst(event, path, isAsset) {
  const { request } = event;
  const isNavigation = request.mode === "navigate";
  let response;
  try {
    // "no-cache" asks the server whether its copy changed, so all modules are of one version.
    response = await fetch(request, isNavigation ? undefined : { cache: "no-cache" });
  } catch {
    return await copyOf(path, isNavigation) ?? Response.error();
  }
  if (GATEWAY_FAILURES.includes(response.status)) return await copyOf(path, isNavigation) ?? response;
  if (response.ok && isAsset) {
    const copy = response.clone();
    // Stored under the bare path, so added queries cannot fill the cache. A full disk only
    // costs the copy.
    event.waitUntil(caches.open(CACHE_VERSION).then((cache) => cache.put(path, copy)).catch(() => {}));
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== self.location.origin) return;
  if (pathname.startsWith("/api/")) {
    event.respondWith(fetch(request).catch(offlineAnswer));
    return;
  }
  const isAsset = ASSETS.includes(pathname);
  if (isAsset || request.mode === "navigate") event.respondWith(networkFirst(event, pathname, isAsset));
});
