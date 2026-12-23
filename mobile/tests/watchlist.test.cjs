const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('./runtime.cjs');

const { createOrderedWriter, parseWatchlist, removeItem, restoreItem } = createRuntime()('@/storage/watchlist');

const item = (symbol, assetType = 'stock') => ({ symbol, name: symbol, assetType, addedAt: '2026-09-08T10:00:00.000Z' });
const symbols = (items) => items.map((entry) => entry.symbol);

test('a list from an earlier version is read as it was', () => {
  const items = [item('AAPL'), item('BTC-USD', 'crypto')];
  assert.deepEqual(parseWatchlist(JSON.stringify(items)), items);
  assert.deepEqual(parseWatchlist(null), []);
});

test('damaged entries and doubles are left out, the same symbol in two markets is not', () => {
  assert.deepEqual(parseWatchlist('{}'), []);
  const data = [null, {}, item('AAPL'), item('AAPL'), item('AAPL', 'crypto'), item('<script>'), { ...item('MSFT'), addedAt: 'never' }];
  assert.deepEqual(parseWatchlist(JSON.stringify(data)), [item('AAPL'), item('AAPL', 'crypto')]);
});

test('undo puts an asset back in its old place', () => {
  const items = [item('A'), item('B'), item('C')];
  const { items: left, removal } = removeItem(items, item('B'));
  assert.deepEqual(symbols(left), ['A', 'C']);
  assert.deepEqual(symbols(restoreItem(left, removal)), ['A', 'B', 'C']);
  assert.deepEqual(symbols(items), ['A', 'B', 'C'], 'the original list is untouched');
});

test('undo after the list changed neither doubles nor fails', () => {
  const { removal } = removeItem([item('A'), item('B')], item('B'));
  assert.deepEqual(symbols(restoreItem([], removal)), ['B']);
  assert.deepEqual(symbols(restoreItem([item('B')], removal)), ['B']);
});

test('removing what is not there changes nothing', () => {
  const { items, removal } = removeItem([item('A')], item('A', 'crypto'));
  assert.deepEqual(symbols(items), ['A']);
  assert.equal(removal, null);
});

test('writes stay in order and go on after a failed one', async () => {
  const calls = [];
  let release;
  const write = createOrderedWriter(async (value) => {
    calls.push(value);
    if (value !== 'first') return;
    await new Promise((resolve) => { release = resolve; });
    throw new Error('quota');
  });
  const rejection = assert.rejects(write('first'), /quota/);
  const second = write('second');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['first']);
  release();
  await Promise.all([rejection, second]);
  assert.deepEqual(calls, ['first', 'second']);
});
