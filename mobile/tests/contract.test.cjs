const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime, fixture, PREDICTIONS } = require('./runtime.cjs');

const { ContractError, readPrediction, readQuotes, readTickers } = createRuntime()('@/api/validate');

/** A copy of `value` with one field, named by its path, replaced. */
function withField(value, [name, ...rest], replacement) {
  const copy = Array.isArray(value) ? [...value] : { ...value };
  copy[name] = rest.length > 0 ? withField(value[name], rest, replacement) : replacement;
  return copy;
}

for (const name of PREDICTIONS) {
  test(`${name} is accepted as it is`, () => {
    const payload = fixture(name);
    assert.deepEqual(readPrediction(payload, payload.horizon_days), payload);
  });
}

const BROKEN = [
  ['no symbol', ['symbol'], null],
  ['an unknown engine', ['engine_used'], 'llm'],
  ['a forecast without days', ['forecast'], []],
  ['a negative price', ['stats', 'last_close'], -1],
  ['a price as text', ['forecast', 0, 'upper'], '382'],
  ['edges the wrong way round', ['forecast', 0, 'lower'], 1e9],
  ['a day that is not a date', ['forecast', 0, 'date'], 'tomorrow'],
  ['a missing 95% edge', ['forecast', 0, 'upper_95'], undefined],
  ['a hold rate above one', ['evaluation', 'range_held'], 78],
  ['an unknown verdict', ['evaluation', 'range_verdict'], 'great'],
  ['no summary', ['summary'], undefined],
  ['no source', ['source'], null],
];
for (const [what, path, replacement] of BROKEN) {
  test(`a forecast with ${what} is refused`, () => {
    assert.throws(() => readPrediction(withField(fixture('predict-stock'), path, replacement)), ContractError);
  });
}

test('nothing, a list and text are refused', () => {
  for (const payload of [null, undefined, [], 'forecast', 7]) assert.throws(() => readPrediction(payload), ContractError);
});

test('one unreadable market row becomes a failure and leaves the others alone', () => {
  const quotes = fixture('quotes');
  const { quotes: [first, ...others] } = quotes;
  const answer = readQuotes({ ...quotes, quotes: [{ ...first, last_close: null }, ...others] });
  assert.equal(answer.quotes.length, others.length);
  const failure = answer.failures.find((item) => item.code === 'unreadable');
  assert.equal(failure.requested_symbol, first.requested_symbol);
  assert.equal(failure.retryable, true);
});

test('broken tickers are left out, but a missing list is refused', () => {
  const good = { symbol: 'AAPL', name: 'Apple', asset_type: 'stock' };
  assert.deepEqual(readTickers([good, null, { symbol: 'X' }]), [good]);
  assert.throws(() => readTickers(undefined), ContractError);
});
