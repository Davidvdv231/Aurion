import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const FRONTEND = new URL("../../frontend/", import.meta.url);
const SOURCE = readFileSync(new URL("sw.js", FRONTEND), "utf8");

/** Runs sw.js with stand-ins for what a browser gives it. */
function startWorker({ cacheNames = [], network = () => Promise.reject(new TypeError("offline")) } = {}) {
  const listeners = {};
  const stored = new Map(cacheNames.map((name) => [name, new Map()]));
  const caches = {
    keys: async () => [...stored.keys()],
    delete: async (name) => stored.delete(name),
    async open(name) {
      if (!stored.has(name)) stored.set(name, new Map());
      const cache = stored.get(name);
      return {
        addAll: async (requests) => requests.forEach((request) => cache.set(new URL(request.url).pathname, new Response("copy"))),
        put: async (path, response) => cache.set(path, response),
        match: async (path) => cache.get(path)?.clone(),
      };
    },
  };
  class LocalRequest extends Request {
    constructor(path, options) {
      super(new URL(path, "http://aurion.test"), options);
    }
  }
  const self = {
    location: { origin: "http://aurion.test" },
    clients: { claim: async () => {} },
    addEventListener: (type, listener) => { listeners[type] = listener; },
  };
  const { ASSETS, CACHE_VERSION } = runInNewContext(`${SOURCE}; ({ ASSETS, CACHE_VERSION })`, { self, caches, fetch: network, Request: LocalRequest, Response, URL, JSON });
  async function send(type, event = {}) {
    const waiting = [];
    let answer = null;
    listeners[type]({ ...event, waitUntil: (work) => waiting.push(work), respondWith: (response) => { answer = response; } });
    const response = await answer;
    await Promise.all(waiting);
    return response;
  }
  return { assets: [...ASSETS], version: CACHE_VERSION, stored, send };
}

const request = (path, mode = "no-cors", method = "GET") => ({ request: { url: `http://aurion.test${path}`, mode, method } });

function filesIn(folder, pattern) {
  return readdirSync(new URL(`${folder}/`, FRONTEND), { recursive: true })
    .map((name) => `/${folder}/${name.replaceAll("\\", "/")}`)
    .filter((path) => pattern.test(path));
}

test("every module, stylesheet and font is available offline", () => {
  const { assets } = startWorker();
  const files = [...filesIn("js", /\.js$/), ...filesIn("css", /\.css$/), ...filesIn("fonts", /\.woff2$/)];
  assert.deepEqual(files.filter((path) => !assets.includes(path)), []);
});

test("every listed file exists, because one missing file stops the whole installation", () => {
  const { assets } = startWorker();
  const missing = assets.filter((path) => path !== "/" && !readdirSync(new URL(`.${path.slice(0, path.lastIndexOf("/"))}/`, FRONTEND)).includes(path.split("/").at(-1)));
  assert.deepEqual(missing, []);
  assert.equal(new Set(assets).size, assets.length);
});

test("the version has the form that CI rewrites, or the commit that CI put there", () => {
  assert.match(startWorker().version, /^aurion-(v\d+\.\d+\.\d+|[0-9a-f]{7,40})$/);
});

test("a new version removes its own old caches and leaves others alone", async () => {
  const worker = startWorker({ cacheNames: ["aurion-v0.6.0", "someone-else"] });
  await worker.send("install");
  await worker.send("activate");
  assert.deepEqual([...worker.stored.keys()], ["someone-else", worker.version]);
});

test("without a connection the page and its files come from the cache", async () => {
  const worker = startWorker();
  await worker.send("install");
  assert.equal(await (await worker.send("fetch", request("/js/main.js"))).text(), "copy");
  assert.equal(await (await worker.send("fetch", request("/anything", "navigate"))).text(), "copy");
});

test("without a connection the API says so in its own words", async () => {
  const worker = startWorker();
  const response = await worker.send("fetch", request("/api/health"));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "offline");
});

test("a newer file replaces the copy", async () => {
  const worker = startWorker({ network: async () => new Response("newer") });
  await worker.send("install");
  assert.equal(await (await worker.send("fetch", request("/js/main.js?v=2"))).text(), "newer");
  assert.equal(await worker.stored.get(worker.version).get("/js/main.js").text(), "newer");
});

test("a failing server does not overwrite the copy", async () => {
  const worker = startWorker({ network: async () => new Response("broken", { status: 500 }) });
  await worker.send("install");
  await worker.send("fetch", request("/js/main.js"));
  assert.equal(await worker.stored.get(worker.version).get("/js/main.js").text(), "copy");
});

test("a gateway that has no server behind it does not hide the copy", async () => {
  for (const status of [502, 503, 504]) {
    const worker = startWorker({ network: async () => new Response("Bad Gateway", { status }) });
    await worker.send("install");
    assert.equal(await (await worker.send("fetch", request("/js/main.js"))).text(), "copy", `${status}`);
    assert.equal(await (await worker.send("fetch", request("/", "navigate"))).text(), "copy", `${status}`);
    assert.equal(await worker.stored.get(worker.version).get("/js/main.js").text(), "copy");
  }
});

test("other failures of the server stay visible, and so does a gateway failure without a copy", async () => {
  const failing = startWorker({ network: async () => new Response("broken", { status: 500 }) });
  await failing.send("install");
  assert.equal(await (await failing.send("fetch", request("/", "navigate"))).text(), "broken");
  const empty = startWorker({ network: async () => new Response("Bad Gateway", { status: 502 }) });
  assert.equal((await empty.send("fetch", request("/", "navigate"))).status, 502);
  assert.equal((await empty.send("fetch", request("/js/main.js"))).status, 502);
});

test("a gateway failure of the API reaches the page", async () => {
  const worker = startWorker({ network: async () => new Response("Bad Gateway", { status: 502 }) });
  await worker.send("install");
  assert.equal((await worker.send("fetch", request("/api/health"))).status, 502);
});

test("requests that change something are left alone", async () => {
  const worker = startWorker();
  assert.equal(await worker.send("fetch", request("/api/predict", "cors", "POST")), null);
  assert.equal(await worker.send("fetch", { request: { url: "https://elsewhere.test/x.js", mode: "cors", method: "GET" } }), null);
});
