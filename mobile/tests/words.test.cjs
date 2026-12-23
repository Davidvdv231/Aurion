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
    assert.equal(mobile.odds(forecast), words.odds(forecast));
    assert.deepEqual(mobile.record(evaluation), words.record(evaluation));
    assert.equal(mobile.missingClose(forecast), words.missingClose(forecast));
    assert.deepEqual(mobile.checkWords(forecast.checks, forecast.comparison), words.checkList(forecast));
    assert.equal(mobile.directionWords(forecast), words.directionWords(forecast));
    assert.deepEqual(mobile.similarWords(forecast), words.similarWords(forecast));
    assert.equal(mobile.conditionWords(conditions), words.conditionWords(conditions));
    assert.deepEqual(mobile.fallback(forecast), words.fallback(forecast));
    assert.equal(mobile.midpointWords(forecast), words.midpointWords(forecast));
    assert.equal(mobile.spoken(forecast), words.spoken(forecast));
    assert.equal(mobile.assetName(forecast), words.assetName(forecast));
    for (const wanted of ['NATIVE', 'EUR', 'JPY']) assert.deepEqual(mobile.dataNotes(forecast, wanted), words.dataNotes(forecast, wanted));
  });
}

const TESTED = fixture('predict-stock').evaluation;
const RECORDS = [
  { range_held: 0.7529, range_held_last_day: 0.6351 },
  { range_held: 0.75, range_held_last_day: 0.8 },
  { range_held: 0.82, range_held_last_day: 0.78 },
  { range_held: 0.83, range_held_last_day: 0.78 },
  { range_verdict: 'too_narrow' },
  { range_verdict: 'too_wide' },
  { independent_windows: 4 },
  { range_verdict: 'too_narrow', independent_windows: 1, validation_windows: 12 },
  { independent_windows: 1, validation_windows: 1 },
  { independent_windows: 3, validation_windows: 3 },
];

test('every kind of record reads the same as in the web app', async () => {
  const words = await web;
  for (const more of RECORDS) {
    const evaluation = { ...TESTED, ...more };
    assert.deepEqual(mobile.record(evaluation), words.record(evaluation), JSON.stringify(more));
    const row = { held_last_day: evaluation.range_held_last_day, independent_windows: evaluation.independent_windows, verdict: evaluation.range_verdict };
    assert.deepEqual(mobile.shortRecord(row), words.shortRecord(row), JSON.stringify(row));
  }
});

test('saved rows are announced in the same words, and only when there are any', async () => {
  const words = await web;
  const [first, second] = ['2026-12-01T09:00:00Z', '2026-12-03T09:00:00Z'];
  assert.equal(mobile.savedRowsNote([], 5), null);
  assert.match(mobile.savedRowsNote([second, first], 2), /^These rows were saved on 1 December 2026 at /);
  assert.match(mobile.savedRowsNote([second], 2), /^Some of these rows were saved on 3 December 2026 at /);
  for (const [old, shown] of [[[], 5], [[second, first], 2], [[second], 2]]) {
    assert.equal(mobile.savedRowsNote(old, shown), words.savedRowsNote(old, shown));
  }
});

test('the record is about the day in the headline, not about all days together', () => {
  const { title, held, detail } = mobile.record({ ...TESTED, range_held: 0.7529, range_held_last_day: 0.6351 });
  assert.equal(title, 'In tests, the price ended inside 64 times in 100');
  assert.equal(held, 64);
  assert.match(detail, /^The range is built for 80\. Counting every day on the way there, the price was inside on 75 of 100\./);
});

test('what set the width reads the same as in the web app', async () => {
  const words = await web;
  for (const assetType of ['stock', 'crypto']) {
    for (const adjustment of [0, 0.5, -1.9, 2, 6.94, -20.1]) {
      assert.deepEqual(mobile.adjustmentWords(adjustment, assetType), words.adjustmentWords(adjustment, assetType));
    }
  }
  assert.equal(mobile.adjustmentWords(0.5, 'stock').value, 'No change', 'half a percent is no reason');
});

test('a direction that is known or not reads the same as in the web app', async () => {
  const words = await web;
  for (const [rate, separate] of [[0.6111, 10], [0.75, 57], [0.5, 1], [null, 10]]) {
    const forecast = {
      comparison: [{ method: 'similar_periods', mape: 5, directional_accuracy: rate, windows: 55, served: false }],
      checks: [{ code: 'validation_windows', value: separate, threshold: 3, passed: true }],
    };
    assert.equal(mobile.directionWords(forecast), words.directionWords(forecast));
  }
});

test('sentences without numbers are the same as in the web app', async () => {
  const words = await web;
  for (const name of ['CONDITIONS', 'STILL_WORKING', 'LAST_CLOSE_USED', 'COMPARISON_TITLE', 'WILD_STRETCHES']) {
    assert.deepEqual(mobile[name], words[name], name);
  }
});

const withSource = (more) => {
  const forecast = fixture('predict-stock');
  return { ...forecast, source: { ...forecast.source, ...more } };
};
const LEFT_OUT = '3 days had no closing price and were left out.';
const NO_CLOSE = 'Yahoo has no closing price for 22 December yet, so the range starts from 21 December.';

test('a day without a closing price is no alarm, and the newest one is told by the price', () => {
  const patched = withSource({ data_quality: 'patched', data_warnings: [LEFT_OUT, NO_CLOSE] });
  assert.deepEqual(mobile.dataNotes(patched, 'NATIVE'), []);
  assert.equal(mobile.missingClose(patched), NO_CLOSE);
  const degraded = withSource({ data_quality: 'degraded', data_warnings: [NO_CLOSE, LEFT_OUT] });
  assert.deepEqual(mobile.dataNotes(degraded, 'NATIVE'), [{ title: 'The price data has problems', text: LEFT_OUT }]);
});

test('a shared forecast says how often the price ended inside', () => {
  const { shareText } = createRuntime({ modules: { 'react-native': {} } })('@/utils/share');
  assert.equal(shareText(fixture('predict-converted')),
    'Example Pence plc: between €26.20 and €30.30 on 4 February. In tests, the price ended inside such a range 64 times in 100.');
  assert.match(shareText(fixture('predict-untested')), /\. This range has not been tested\.$/);
});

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
