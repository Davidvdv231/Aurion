const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime, fixture, memoryStore } = require('./runtime.cjs');

const load = createRuntime();
const { createSavedForecasts } = load('@/storage/savedForecasts');
const { createSavedRows } = load('@/storage/savedRows');
const { readSettings, writeSettings } = load('@/storage/settings');

const query = (symbol, more = {}) => ({ assetType: 'stock', symbol, days: 30, engine: 'stat', currency: 'NATIVE', ...more });
const stock = fixture('predict-stock');

test('a forecast is kept for exactly the settings it was made with', async () => {
  const saved = createSavedForecasts(memoryStore());
  await saved.put(query('XMPL'), stock);
  assert.deepEqual(await saved.get(query('XMPL')), stock);
  assert.equal(await saved.get(query('XMPL', { days: 14 })), null);
  assert.equal(await saved.get(query('XMPL', { currency: 'EUR' })), null);
  assert.equal(await saved.get(query('XMPL', { engine: 'ml' })), null);
});

test('the forecast that was used longest ago makes room', async () => {
  const store = memoryStore();
  const saved = createSavedForecasts(store, 2);
  await saved.put(query('A'), stock);
  await saved.put(query('B'), stock);
  await saved.get(query('A'));
  await saved.put(query('C'), stock);
  assert.deepEqual((await saved.list()).map((entry) => entry.symbol), ['C', 'A']);
  assert.equal(await saved.get(query('B')), null);
  assert.equal(store.map.size, 3, 'two copies and the index');
});

test('changes at the same moment do not lose each other', async () => {
  const saved = createSavedForecasts(memoryStore());
  await Promise.all(['A', 'B', 'C'].map((symbol) => saved.put(query(symbol), stock)));
  assert.deepEqual((await saved.list()).map((entry) => entry.symbol), ['C', 'B', 'A']);
});

test('a damaged or outdated copy counts as none and is cleaned up', async () => {
  const store = memoryStore();
  const saved = createSavedForecasts(store);
  await saved.put(query('XMPL'), stock);
  const [key] = [...store.map.keys()].filter((name) => name.includes('XMPL'));
  store.map.set(key, JSON.stringify({ ...stock, forecast: [{ date: '2026-12-22', predicted: 1, lower: 1, upper: 1 }] }));
  assert.equal(await saved.get(query('XMPL')), null);
  assert.deepEqual(await saved.list(), []);
  assert.equal(store.map.has(key), false);
});

test('a failed write does not stop the next one', async () => {
  const store = memoryStore();
  let isFull = true;
  const saved = createSavedForecasts({ ...store, setItem: async (key, value) => {
    if (isFull) throw new Error('quota');
    return store.setItem(key, value);
  } });
  await assert.rejects(saved.put(query('A'), stock), /quota/);
  isFull = false;
  await saved.put(query('B'), stock);
  assert.deepEqual((await saved.list()).map((entry) => entry.symbol), ['B']);
});

test('clearing leaves nothing behind', async () => {
  const store = memoryStore({ 'watchlist-v1': '[]' });
  const saved = createSavedForecasts(store);
  await saved.put(query('A'), stock);
  await saved.clear();
  assert.deepEqual([...store.map.keys()], ['watchlist-v1']);
});

test('market rows are replaced per asset, newest first', async () => {
  const { quotes: [first, second] } = fixture('quotes');
  const rows = createSavedRows(memoryStore());
  await rows.put([first, second], '2026-12-21T10:00:00Z');
  await rows.put([{ ...first, last_close: first.last_close * 1.01 }], '2026-12-22T10:00:00Z');
  const saved = await rows.list();
  assert.deepEqual(saved.map(({ quote }) => quote.requested_symbol), [first.requested_symbol, second.requested_symbol]);
  assert.equal(saved[0].madeAt, '2026-12-22T10:00:00Z');
  assert.equal(saved[1].madeAt, '2026-12-21T10:00:00Z');
});

test('damaged market rows are left out', async () => {
  const { quotes: [first] } = fixture('quotes');
  const good = { quote: first, madeAt: '2026-12-22T10:00:00Z' };
  const store = memoryStore({ 'aurion-rows-v1': JSON.stringify([good, { quote: {}, madeAt: 'now' }, first, null]) });
  assert.deepEqual(await createSavedRows(store).list(), [good]);
  assert.deepEqual(await createSavedRows(memoryStore({ 'aurion-rows-v1': '{oops' })).list(), []);
});

test('settings from earlier versions still count', async () => {
  const settings = await readSettings(memoryStore({ 'aurion-guest-v1': 'true', 'aurion-currency': 'EUR' }));
  assert.deepEqual(settings, { isIntroduced: true, currency: 'EUR', appearance: 'system' });
});

test('settings survive a round trip, and nonsense falls back', async () => {
  const store = memoryStore({ 'aurion-currency': 'XYZ', 'aurion-appearance': 'sepia' });
  assert.deepEqual(await readSettings(store), { isIntroduced: false, currency: 'NATIVE', appearance: 'system' });
  await writeSettings(store, { appearance: 'dark' });
  await writeSettings(store, { isIntroduced: true, currency: 'JPY' });
  assert.deepEqual(await readSettings(store), { isIntroduced: true, currency: 'JPY', appearance: 'dark' });
});

test('a phone that cannot read its storage still starts', async () => {
  const store = { ...memoryStore(), getItem: async () => { throw new Error('locked'); } };
  assert.equal((await readSettings(store)).currency, 'NATIVE');
});
