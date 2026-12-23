const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime, fixture, memoryStore } = require('./runtime.cjs');

const load = createRuntime();
const { ApiError } = load('@/api/errors');
const { forecastReducer, startForecast } = load('@/hooks/forecastState');
const { createMarketService } = load('@/services/marketService');
const { createSavedForecasts } = load('@/storage/savedForecasts');
const { createSavedRows } = load('@/storage/savedRows');
const { progressText } = load('@/utils/progress');

const QUERY = { assetType: 'stock', symbol: 'XMPL', days: 30, engine: 'stat', currency: 'NATIVE' };
const LONGER = { ...QUERY, days: 45 };
const stock = fixture('predict-stock');
const offline = new ApiError({ kind: 'offline', code: 'offline' });
const run = (state, ...events) => events.reduce(forecastReducer, state);

test('a saved copy shows while the new answer is on its way', () => {
  const found = run(startForecast(QUERY, null), { type: 'found', query: QUERY, forecast: stock });
  assert.equal(found.shown.isSavedCopy, true);
  assert.equal(found.isWorking, true);
  const answered = run(found, { type: 'answered', query: QUERY, forecast: stock });
  assert.equal(answered.shown.isSavedCopy, false);
  assert.equal(answered.isWorking, false);
});

test('a failure keeps the saved copy and says what failed', () => {
  const state = run(startForecast(QUERY, null), { type: 'found', query: QUERY, forecast: stock }, { type: 'failed', query: QUERY, error: offline });
  assert.equal(state.shown.forecast, stock);
  assert.equal(state.error, offline);
});

test('a refusal of the question itself takes the old answer away', () => {
  const gone = new ApiError({ kind: 'http', status: 404, code: 'not_found', retryable: false });
  assert.equal(run(startForecast(QUERY, stock), { type: 'refreshed', query: QUERY }, { type: 'failed', query: QUERY, error: gone }).shown, null);
});

test('while other settings are worked out the earlier answer stays, under its own settings', () => {
  const state = run(startForecast(QUERY, stock), { type: 'asked', query: LONGER, known: null });
  assert.equal(state.shown.query.days, 30);
  assert.equal(progressText(state), 'Working out 45 trading days ahead. This is still the range for 30.');
  assert.equal(run(state, { type: 'failed', query: LONGER, error: offline }).shown, null, 'it does not answer 45 days');
});

test('another asset starts empty', () => {
  const state = run(startForecast(QUERY, stock), { type: 'asked', query: { ...QUERY, symbol: 'OTHER' }, known: null });
  assert.equal(state.shown, null);
});

test('an answer to an earlier question is dropped', () => {
  const state = run(startForecast(QUERY, null), { type: 'asked', query: LONGER, known: null });
  assert.equal(run(state, { type: 'answered', query: QUERY, forecast: stock }), state);
  assert.equal(run(state, { type: 'failed', query: QUERY, error: offline }), state);
});

test('a slow saved copy does not replace the new answer', () => {
  const state = run(startForecast(QUERY, null), { type: 'answered', query: QUERY, forecast: stock });
  assert.equal(run(state, { type: 'found', query: QUERY, forecast: { ...stock } }), state);
});

function serviceWith(api) {
  const clock = { now: 1_000_000 };
  const calls = [];
  const counted = Object.fromEntries(Object.entries(api).map(([name, answer]) => [name, async (...args) => {
    calls.push([name, ...args]);
    return answer(...args);
  }]));
  const store = memoryStore();
  const service = createMarketService(counted, createSavedForecasts(store), createSavedRows(store), () => clock.now);
  return { service, clock, calls };
}

test('a forecast is remembered for five minutes, under the symbol that was found too', async () => {
  const { service, clock } = serviceWith({ fetchForecast: () => ({ ...stock, symbol: 'XMPL.AS' }) });
  await service.loadForecast(QUERY);
  assert.equal(service.recentForecast(QUERY).symbol, 'XMPL.AS');
  assert.equal(service.recentForecast({ ...QUERY, symbol: 'XMPL.AS' }).symbol, 'XMPL.AS');
  clock.now += 5 * 60_000;
  assert.equal(service.recentForecast(QUERY), null);
  assert.equal((await service.savedForecast({ ...QUERY, symbol: 'XMPL.AS' })).symbol, 'XMPL.AS');
});

const [quote] = fixture('quotes').quotes;
const quotesFor = (assets) => ({
  generated_at: '2026-12-22T10:00:00Z', horizon_days: 30, failures: [],
  quotes: assets.map(({ assetType, symbol }) => ({ ...quote, asset_type: assetType, requested_symbol: symbol, symbol })),
});
const assets = Array.from({ length: 30 }, (_, index) => ({ assetType: 'stock', symbol: `S${index}` }));

test('at most 12 rows are asked for at once, and only those that are missing', async () => {
  const { service, calls } = serviceWith({ fetchQuotes: quotesFor });
  await service.loadRows(assets.slice(0, 5));
  const results = await service.loadRows(assets);
  assert.deepEqual(calls.map(([, asked]) => asked.length), [5, 12, 12, 1]);
  assert.deepEqual(results.map((result) => result.quote.symbol), assets.map((asset) => asset.symbol));
});

test('a row that failed is asked for again sooner than one that worked', async () => {
  const failure = { requested_symbol: 'S1', asset_type: 'stock', code: 'not_found', message: '', retryable: false };
  const { service, clock, calls } = serviceWith({ fetchQuotes: (asked) => ({
    ...quotesFor(asked.filter((asset) => asset.symbol !== 'S1')), failures: asked.some((asset) => asset.symbol === 'S1') ? [failure] : [],
  }) });
  const pair = assets.slice(0, 2);
  assert.equal((await service.loadRows(pair))[1].failure.code, 'not_found');
  clock.now += 90_000;
  await service.loadRows(pair);
  assert.deepEqual(calls.at(-1)[1].map((asset) => asset.symbol), ['S1']);
});

test('deleting saved data also forgets what is in memory', async () => {
  const { service } = serviceWith({ fetchForecast: () => stock });
  await service.loadForecast(QUERY);
  await service.clearSaved();
  assert.equal(service.recentForecast(QUERY), null);
  assert.deepEqual(await service.savedForecasts(), []);
});
