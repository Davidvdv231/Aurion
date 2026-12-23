// The two apps have to say the same about the same forecast, so the web app's own sentences are
// the expected values here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime, fixture, PREDICTIONS } = require('./runtime.cjs');

const load = createRuntime();
const mobile = load('@/utils/words');
const { describeFailure } = load('@/utils/failures');
const { ApiError } = load('@/api/errors');
const web = import('../../frontend/js/words.js');
const webFailures = import('../../frontend/js/failures.js');

for (const name of PREDICTIONS) {
  test(`${name} reads the same as in the web app`, async () => {
    const words = await web;
    const forecast = fixture(name);
    const { summary, evaluation, conditions } = forecast;
    assert.deepEqual(mobile.statement(forecast), words.statement(forecast));
    assert.equal(mobile.distance(summary.range_low_pct, summary.range_high_pct), words.distance(summary.range_low_pct, summary.range_high_pct));
    assert.deepEqual(mobile.record(evaluation), words.record(evaluation));
    assert.equal(mobile.conditionWords(conditions), words.conditionWords(conditions));
    assert.deepEqual(mobile.fallback(forecast), words.fallback(forecast));
    assert.equal(mobile.midpointWords(forecast), words.midpointWords(forecast));
    assert.equal(mobile.spoken(forecast), words.spoken(forecast));
    assert.equal(mobile.assetName(forecast), words.assetName(forecast));
    for (const wanted of ['NATIVE', 'EUR', 'JPY']) assert.deepEqual(mobile.dataNotes(forecast, wanted), words.dataNotes(forecast, wanted));
  });
}

test('market rows read the same as in the web app', async () => {
  const words = await web;
  for (const quote of fixture('quotes').quotes) {
    assert.deepEqual(mobile.shortRecord(quote.range), words.shortRecord(quote.range));
    assert.deepEqual(mobile.rangeEnds(quote.range.lower, quote.range.upper, quote.currency), words.rangeEnds(quote.range.lower, quote.range.upper, quote.currency));
  }
});

const SAME_CODES = [
  'rate_limited', 'provider_unavailable', 'quote_unavailable', 'timeout', 'market_data_timeout', 'forecast_timeout',
  'top_assets_timeout', 'invalid_market_data', 'insufficient_history', 'not_found', 'no_recent_prices', 'wrong_asset_type', 'server_error',
];
for (const code of SAME_CODES) {
  test(`${code} is explained the same as in the web app`, async () => {
    const words = await webFailures;
    for (const asset of [{ assetType: 'stock', symbol: 'XMPL' }, { assetType: 'crypto', symbol: 'XCN-USD' }, null]) {
      const error = new ApiError({ kind: 'http', code, message: 'Its last price is from 3 March 2025.', requestId: 'req-7' });
      const { title, text } = words.describeFailure({ code, message: error.message, reference: error.requestId }, asset);
      assert.deepEqual(describeFailure(error, { asset }), { title, text });
    }
  });
}

test('a phone has links where a browser has addresses', () => {
  const error = new ApiError({ kind: 'http', code: 'invalid_request' });
  assert.equal(describeFailure(error).title, 'This link asks for something Aurion cannot do');
});

test('without a connection the words say whose side the problem is on', () => {
  const error = new ApiError({ kind: 'offline', code: 'offline' });
  assert.equal(describeFailure(error, { isConnected: false }).title, 'You are offline');
  assert.equal(describeFailure(error, { isConnected: true }).title, 'Aurion cannot be reached');
  assert.equal(describeFailure(error).title, 'Aurion cannot be reached');
});

test('a range whose rounded ends are equal gets more digits', () => {
  assert.deepEqual(mobile.rangeEnds(100.1, 100.3, 'USD'), ['$100.10', '$100.30']);
});

test('a range on one side of the last price says that once', () => {
  assert.equal(mobile.distance(2, 5), '2.0% to 5.0% above');
  assert.equal(mobile.distance(-5, -2), '5.0% to 2.0% below');
});
