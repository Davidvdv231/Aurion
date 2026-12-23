const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('./runtime.cjs');

const load = createRuntime();
const { formatLink, parseLink, webAppLink } = load('@/navigation/links');
const { createLinking, stateFor, targetOf } = load('@/navigation/linking');
const { mergeMatches, resolveText, typedChoices } = load('@/utils/matching');
const { shownSymbol } = load('@/utils/symbols');

const apple = { assetType: 'stock', symbol: 'AAPL', days: 30, midpoint: 'last' };
const forecast = (params) => ({ screen: 'Forecast', params: { ...apple, ...params } });

test('each path opens its screen', () => {
  assert.deepEqual(parseLink(''), { screen: 'Markets' });
  assert.deepEqual(parseLink('/'), { screen: 'Markets' });
  assert.deepEqual(parseLink('/watchlist'), { screen: 'Watchlist' });
  assert.deepEqual(parseLink('about'), { screen: 'About' });
  assert.deepEqual(parseLink('forecast/stock/AAPL'), forecast());
});

test('settings in a link are read, and written back the same', () => {
  const path = '/forecast/stock/AAPL?days=14&midpoint=similar&currency=EUR';
  const target = parseLink(path);
  assert.deepEqual(target, forecast({ days: 14, midpoint: 'similar', currency: 'EUR' }));
  assert.equal(formatLink(target), path);
  assert.equal(formatLink(forecast()), '/forecast/stock/AAPL');
});

test('symbols with unusual signs survive the round trip', () => {
  for (const symbol of ['^GSPC', 'BRK-B', 'INGA.AS', 'EURUSD=X']) {
    assert.deepEqual(parseLink(formatLink(forecast({ symbol }))), forecast({ symbol }));
  }
});

test('small letters and short coin symbols are understood', () => {
  assert.equal(parseLink('/forecast/stock/aapl').params.symbol, 'AAPL');
  assert.equal(parseLink('/forecast/crypto/btc').params.symbol, 'BTC-USD');
});

test('a setting that does not exist falls back to the usual one', () => {
  assert.deepEqual(parseLink('/forecast/stock/AAPL?days=9999&midpoint=guess&currency=XXX'), forecast());
  assert.deepEqual(parseLink('/forecast/stock/AAPL?days=__proto__&=&&x'), forecast());
});

test('a link that makes no sense opens the markets', () => {
  for (const path of [
    '/forecast/bond/AAPL', '/forecast/stock', '/forecast/stock/%', '/forecast/stock/%3Cscript%3E', '/forecast/stock/A B',
    `/forecast/stock/${'A'.repeat(21)}`, '/forecast/stock/AAPL/more', '/watchlist/7', '/nowhere', '/../../etc',
  ]) assert.deepEqual(parseLink(path), { screen: 'Markets' }, path);
});

test('the shared link opens the same forecast in the web app', async () => {
  const { parseRoute } = await import('../../frontend/js/router.js');
  const params = { ...apple, symbol: 'INGA.AS', days: 14, midpoint: 'similar', currency: 'EUR' };
  const link = webAppLink('https://aurion.example', params);
  assert.equal(link, 'https://aurion.example/#/stock/INGA.AS?days=14&midpoint=similar&currency=EUR');
  const route = parseRoute(new URL(link).hash);
  assert.deepEqual(
    { assetType: route.assetType, symbol: route.symbol, days: route.days, midpoint: route.midpoint, currency: route.currency },
    params,
  );
});

test('a linked forecast has the markets under it', () => {
  const state = stateFor(parseLink('/forecast/stock/AAPL'));
  assert.deepEqual(state.routes.map((route) => route.name), ['Tabs', 'Forecast']);
  assert.deepEqual(targetOf(state), forecast());
  assert.deepEqual(targetOf(stateFor({ screen: 'Watchlist' })), { screen: 'Watchlist' });
});

test('the introduction comes before the markets but not before a shared forecast', () => {
  const linking = createLinking(() => false);
  assert.equal(linking.getStateFromPath(''), undefined);
  assert.equal(linking.getStateFromPath('forecast/stock/AAPL').routes.length, 2);
  assert.equal(createLinking(() => true).getStateFromPath('').routes[0].name, 'Tabs');
});

test('the name that a screen was opened with stays out of the address', () => {
  const state = { index: 0, routes: [{ name: 'Forecast', params: { ...apple, name: 'Apple' } }] };
  assert.equal(createLinking(() => true).getPathFromState(state), '/forecast/stock/AAPL');
});

const item = (symbol, name, more = {}) => ({ symbol, name, asset_type: 'stock', score: 1, ...more });

test('matches among shares and coins come in one list, best first', () => {
  const lists = [[item('A', 'A', { score: 3 }), item('B', 'B', { score: 1 })], [item('C', 'C', { score: 2 })]];
  assert.deepEqual(mergeMatches(...lists).map((match) => match.symbol), ['A', 'C', 'B']);
});

test('typed text opens what it names and never a lookalike', () => {
  const matches = [item('RACE', 'Ferrari'), item('ING', 'ING Groep'), item('BTC-USD', 'Bitcoin', { asset_type: 'crypto' })];
  assert.equal(resolveText('btc', matches).symbol, 'BTC-USD');
  assert.equal(resolveText('ing groep', matches).symbol, 'ING');
  assert.deepEqual(resolveText('F', matches), { assetType: 'stock', symbol: 'F', name: null });
  assert.equal(resolveText('no such company', matches), null);
});

test('a coin whose Yahoo symbol carries a number goes by its short name', () => {
  const uniswap = item('UNI7083-USD', 'Uniswap', { asset_type: 'crypto' });
  assert.equal(resolveText('uni', [uniswap]).symbol, 'UNI7083-USD');
  assert.deepEqual(typedChoices('uni', [uniswap]).map((asset) => asset.assetType), ['stock']);
  assert.equal(shownSymbol('UNI7083-USD'), 'UNI-USD');
  for (const symbol of ['BTC-USD', 'C98-USD', '1INCH-USD', '0700.HK', 'AAPL']) assert.equal(shownSymbol(symbol), symbol);
});

test('a symbol that is not in the list can be opened as either kind', () => {
  assert.deepEqual(typedChoices('rklb', []).map((asset) => [asset.assetType, asset.symbol]), [['stock', 'RKLB'], ['crypto', 'RKLB-USD']]);
  assert.deepEqual(typedChoices('aapl', [item('AAPL', 'Apple')]).map((asset) => asset.assetType), ['crypto']);
  assert.deepEqual(typedChoices('two words', []), []);
});
