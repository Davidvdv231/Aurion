const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('./runtime.cjs');

const load = createRuntime();
const { ApiError, RequestCancelled } = load('@/api/errors');
const { createRowQueue } = load('@/services/rowQueue');
const { blocksInView, inBlocks } = load('@/utils/blocks');

const assets = Array.from({ length: 60 }, (_, index) => ({ assetType: 'stock', symbol: `S${index}` }));
const names = (part) => part.map(({ symbol }) => symbol);
const settled = () => new Promise((resolve) => { setImmediate(resolve); });

/** A market whose answers come when the test says so. */
function slowMarket() {
  const known = new Map();
  const requests = [];
  const market = {
    freshRow: ({ symbol }) => known.get(symbol) ?? null,
    forgetRows: (gone) => gone.forEach(({ symbol }) => known.delete(symbol)),
    loadRows: (part, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new RequestCancelled()));
      requests.push({
        symbols: names(part),
        signal,
        fail: reject,
        answer: async (silent = []) => {
          part.filter(({ symbol }) => !silent.includes(symbol)).forEach(({ symbol }) => known.set(symbol, { quote: symbol }));
          resolve(part.map(({ symbol }) => known.get(symbol) ?? { failure: {} }));
          await settled();
        },
      });
    }),
  };
  const shown = [];
  return { requests, shown, known, queue: createRowQueue(market, (part) => shown.push(...names(part))) };
}

test('a request goes on while the list grows, and nothing is asked for twice', async () => {
  // Regression: every dozen rows that came into view cancelled the request for the first ones.
  const { queue, requests } = slowMarket();
  const first = queue.load(assets.slice(0, 12));
  const grown = queue.load(assets.slice(0, 24));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].signal.aborted, false);
  await requests[0].answer();
  assert.deepEqual(requests[1].symbols, names(assets.slice(12, 24)));
  await requests[1].answer();
  await Promise.all([first, grown]);
  assert.equal(requests.length, 2);
});

test('rows are handed over with each answer, not after the last one', async () => {
  const { queue, requests, shown } = slowMarket();
  const loading = queue.load(assets.slice(0, 24));
  await requests[0].answer();
  assert.deepEqual(shown, names(assets.slice(0, 12)));
  await requests[1].answer();
  await loading;
  assert.equal(shown.length, 24);
});

test('what is wanted first is asked for next', async () => {
  const { queue, requests } = slowMarket();
  void queue.load(assets.slice(0, 12));
  void queue.load([...assets.slice(48), ...assets.slice(0, 48)]);
  await requests[0].answer();
  assert.deepEqual(requests[1].symbols, names(assets.slice(48)));
});

test('another list stops a request that nobody waits for any more', async () => {
  const { queue, requests } = slowMarket();
  const left = queue.load(assets.slice(0, 12));
  const right = queue.load(assets.slice(20, 24));
  await assert.rejects(left, RequestCancelled);
  assert.equal(requests[0].signal.aborted, true);
  await requests[1].answer();
  await right;
});

test('after a failure only what is missing is asked for again', async () => {
  const { queue, requests } = slowMarket();
  const loading = queue.load(assets.slice(0, 24));
  await requests[0].answer();
  const refused = new ApiError({ kind: 'http', status: 429, code: 'rate_limited' });
  requests[1].fail(refused);
  await assert.rejects(loading, refused);
  void queue.load(assets.slice(0, 24));
  assert.deepEqual(requests[2].symbols, names(assets.slice(12, 24)));
});

test('forgotten rows are asked for again, except those that are on their way', async () => {
  const { queue, requests } = slowMarket();
  const loading = queue.load(assets.slice(0, 24));
  await requests[0].answer();
  queue.forget(assets.slice(0, 24));
  await requests[1].answer();
  assert.deepEqual(requests[2].symbols, names(assets.slice(0, 12)));
  await requests[2].answer();
  await loading;
  assert.equal(requests.length, 3);
});

test('an asset that gets no answer is asked for once', async () => {
  const { queue, requests } = slowMarket();
  const loading = queue.load(assets.slice(0, 2));
  await requests[0].answer(['S1']);
  await loading;
  assert.equal(requests.length, 1);
});

test('a request can be sent again while someone waits for it', async () => {
  // Regression: a pull ended its spinner as soon as the request under it was replaced.
  const { queue, requests, shown } = slowMarket();
  let isDone = false;
  const loading = queue.load(assets.slice(0, 24)).then(() => { isDone = true; });
  await requests[0].answer();
  queue.again();
  await settled();
  assert.equal(requests[1].signal.aborted, true);
  assert.equal(isDone, false);
  assert.deepEqual(requests[2].symbols, names(assets.slice(12, 24)));
  await requests[2].answer();
  await loading;
  assert.equal(shown.length, 24);
  assert.equal(requests.length, 3);

  queue.again();
  await settled();
  assert.equal(requests.length, 3, 'nothing was under way');
});

test('nothing goes on after the screen has closed', async () => {
  const { queue, requests, shown } = slowMarket();
  const loading = queue.load(assets.slice(0, 24));
  queue.stop();
  await assert.rejects(loading, RequestCancelled);
  await requests[0].answer();
  assert.equal(requests.length, 1);
  assert.deepEqual(shown, []);
});

test('the blocks in view come first, and those seen earlier stay', () => {
  const start = blocksInView([], [0, 5]);
  assert.deepEqual(start, [0]);
  assert.equal(blocksInView(start, [2, 7]), start, 'the same blocks are the same list');
  assert.deepEqual(blocksInView(start, [9, 14]), [0, 1]);
  const atTheEnd = blocksInView(start, [50, 59]);
  assert.deepEqual(atTheEnd, [4, 5, 0]);
  assert.deepEqual(names(inBlocks(assets, atTheEnd)), names([...assets.slice(48), ...assets.slice(0, 12)]));
  assert.equal(blocksInView(start, []), start);
});
