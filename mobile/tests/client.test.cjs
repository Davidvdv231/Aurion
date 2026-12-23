const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime, fixture } = require('./runtime.cjs');

const QUERY = { assetType: 'stock', symbol: 'XMPL', days: 30, engine: 'stat', currency: 'NATIVE' };
const answer = (body, init) => new Response(typeof body === 'string' ? body : JSON.stringify(body), init);

function clientWith(fetch, globals = {}) {
  return createRuntime({ globals: { fetch, ...globals } })('@/api/client');
}

test('a forecast is asked for with the settings of the query', async () => {
  let sent;
  const { fetchForecast } = clientWith(async (url, init) => { sent = { url, ...init }; return answer(fixture('predict-stock')); });
  const forecast = await fetchForecast(QUERY);
  assert.equal(sent.url, 'https://api.example.test/api/predict');
  assert.equal(sent.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(sent.body), { symbol: 'XMPL', asset_type: 'stock', horizon: 30, engine: 'stat', display_currency: 'NATIVE' });
  assert.equal(forecast.symbol, 'XMPL');
});

test('a page from a proxy is a contract failure, not a crash', async () => {
  const { fetchForecast } = clientWith(async () => answer('<html>proxy page</html>'));
  await assert.rejects(fetchForecast(QUERY), { name: 'ApiError', kind: 'contract', code: 'unreadable' });
});

test('an answer for another number of days is refused', async () => {
  const { fetchForecast } = clientWith(async () => answer(fixture('predict-stock')));
  await assert.rejects(fetchForecast({ ...QUERY, days: 14 }), { kind: 'contract' });
});

test('no answer at all is offline and may be tried again', async () => {
  const { fetchForecast } = clientWith(async () => { throw new TypeError('Network request failed'); });
  await assert.rejects(fetchForecast(QUERY), { kind: 'offline', code: 'offline', retryable: true, status: 0 });
});

test('the timeout keeps running until the whole answer is in', async () => {
  const cleared = [];
  let budget;
  const { fetchForecast } = clientWith(async () => ({
    ok: true, status: 200, headers: new Headers(),
    text: async () => {
      assert.deepEqual(cleared, []);
      return JSON.stringify(fixture('predict-stock'));
    },
  }), { setTimeout: (_, ms) => { budget = ms; return 123; }, clearTimeout: (id) => cleared.push(id) });
  await fetchForecast(QUERY);
  assert.ok(budget >= 75_000);
  assert.deepEqual(cleared, [123]);
});

test('a timeout says so', async () => {
  const { fetchForecast } = clientWith((_, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  }), { setTimeout: (run) => { queueMicrotask(run); return 1; }, clearTimeout: () => {} });
  await assert.rejects(fetchForecast(QUERY), { kind: 'timeout', code: 'timeout', retryable: true });
});

test('a cancelled request is not a failure to show', async () => {
  const { fetchForecast } = clientWith((_, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  const caller = new AbortController();
  const request = fetchForecast(QUERY, caller.signal);
  caller.abort();
  await assert.rejects(request, { name: 'RequestCancelled' });
  await assert.rejects(fetchForecast(QUERY, caller.signal), { name: 'RequestCancelled' });
});

test('a rate limit carries the seconds to wait', async () => {
  const body = { error: { code: 'rate_limit_exceeded', message: 'Too many requests.', retryable: true } };
  const { fetchQuotes } = clientWith(async () => answer(body, { status: 429, headers: { 'Retry-After': '42' } }));
  await assert.rejects(fetchQuotes([QUERY]), { kind: 'http', status: 429, code: 'rate_limited', retryAfterSeconds: 42, retryable: true });
});

test('the API error envelope is kept, with its reference', async () => {
  const body = { error: { code: 'not_found', message: 'No prices.', retryable: false, details: { request_id: 'req-7' } } };
  const { fetchForecast } = clientWith(async () => answer(body, { status: 404 }));
  await assert.rejects(fetchForecast(QUERY), { kind: 'http', status: 404, code: 'not_found', message: 'No prices.', retryable: false, requestId: 'req-7' });
});

test('an error page without an envelope still counts as a server error', async () => {
  const { fetchForecast } = clientWith(async () => answer('Bad gateway', { status: 502, headers: { 'X-Request-Id': 'abc' } }));
  await assert.rejects(fetchForecast(QUERY), { status: 502, code: 'server_error', retryable: true, requestId: 'abc' });
});

test('Retry-After can be a date, and nonsense falls back to a minute', () => {
  const { secondsToWait } = clientWith(async () => answer('{}'));
  const now = Date.parse('2026-12-22T10:00:00Z');
  assert.equal(secondsToWait('Tue, 22 Dec 2026 10:00:30 GMT', now), 30);
  assert.equal(secondsToWait('Tue, 22 Dec 2026 09:00:00 GMT', now), 1);
  assert.equal(secondsToWait('soon', now), 60);
  assert.equal(secondsToWait(null, now), 60);
  assert.equal(secondsToWait('86400', now), 600);
});

test('market rows name every asset with its type', async () => {
  let asked;
  const { fetchQuotes } = clientWith(async (url) => { asked = new URL(url); return answer(fixture('quotes')); });
  await fetchQuotes([{ assetType: 'stock', symbol: 'BRK-B' }, { assetType: 'crypto', symbol: 'BTC-USD' }]);
  assert.equal(asked.pathname, '/api/quotes');
  assert.equal(asked.searchParams.get('symbols'), 'stock:BRK-B,crypto:BTC-USD');
  assert.equal(asked.searchParams.get('horizon'), '30');
});

test('a release build without an address says what is missing', async () => {
  const { fetchForecast } = clientWith(async () => answer('{}'), { process: { env: {} } });
  await assert.rejects(fetchForecast(QUERY), { code: 'not_configured', retryable: false });
});
