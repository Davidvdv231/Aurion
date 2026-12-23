const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime, fixture, PREDICTIONS } = require('./runtime.cjs');

const load = createRuntime();
const density = load('@/figure/density');
const { dayAt, daysToShow, layoutPlate, overlayOf, testedShare, xOf, yOf } = load('@/figure/plate');
const { dashFor, lengthOf, priceTicks, tickDecimals } = load('@/figure/scale');
const { layoutMini } = load('@/figure/mini');
const { tallyPaths } = load('@/figure/tally');
const { readDay } = load('@/figure/reading');
const { insideAndOutside } = load('@/intro/pieces');
const { replay } = load('@/intro/replay');
const webDensity = import('../../frontend/js/figures/density.js');
const webScale = import('../../frontend/js/figures/scale.js');

const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} ${actual} is not within ${tolerance} of ${expected}`);
const SIZE = { width: 375, height: 340, margins: { top: 34, right: 60, bottom: 28, left: 0 } };
const layoutOf = (forecast, more = {}) =>
  layoutPlate({ history: forecast.history, forecast: forecast.forecast, lastClose: forecast.stats.last_close, held: testedShare(forecast.evaluation), ...SIZE, ...more });

/** The rectangles of a layer, as { left, top, width, bottom }. */
const blocksOf = (path) => [...path.matchAll(/M([\d.-]+) ([\d.-]+)h([\d.]+)V([\d.-]+)h/g)]
  .map(([, left, top, width, bottom]) => ({ left: +left, top: +top, width: +width, bottom: +bottom }));

/**
 * What is printed in each column, from the layers as they are drawn: a tone hides light, and the
 * ink that does so is -log(1 - tone). Added up over the height of a column.
 */
function inkPerColumn(layers) {
  const columns = new Map();
  for (const { opacity, path } of layers) {
    for (const { left, top, bottom } of blocksOf(path)) columns.set(left, (columns.get(left) ?? 0) - Math.log(1 - opacity) * (bottom - top));
  }
  return [...columns].sort(([first], [second]) => first - second).map(([, ink]) => ink);
}

for (const name of PREDICTIONS) {
  test(`${name}: every day is printed with the same amount of ink`, () => {
    const forecast = fixture(name);
    const columns = inkPerColumn(layoutOf(forecast).ink);
    assert.equal(columns.length, forecast.forecast.length);
    const average = columns.reduce((sum, ink) => sum + ink, 0) / columns.length;
    for (const ink of columns) near(ink, average, average * 0.06, 'one day');
  });

  test(`${name}: the curve holds 50, 80 and 95% of the days between its edges`, () => {
    for (const point of fixture(name).forecast) {
      const shape = density.shapeOf(point);
      const edge = density.halfWidth(point.lower, point.upper);
      const between = (low, high) => {
        const end = density.halfWidth(low, high) / edge;
        const steps = 400;
        return 2 * Array.from({ length: steps }, (_, index) => shape.density(((index + 0.5) / steps) * end)).reduce((sum, value) => sum + value, 0) * (end / steps);
      };
      near(between(point.lower_50, point.upper_50), 0.5, 1e-3, '50%');
      near(between(point.lower, point.upper), 0.8, 1e-3, '80%');
      near(between(point.lower_95, point.upper_95), 0.95, 1e-3, '95%');
    }
  });

  test(`${name}: a price is as dark as on the plate of the web app`, async () => {
    const web = await webDensity;
    const point = fixture(name).forecast.at(-1);
    const [mine, theirs] = [density.shapeOf(point), web.shapeOf(point)];
    near(mine.outer, theirs.outer, 1e-12);
    near(density.plateExposure(mine), web.plateExposure(theirs), 1e-9);
    for (const x of [0, 0.2, 0.5, 0.9, 1, 1.4, 1.78]) near(mine.density(x), theirs.density(x), 1e-12);
    assert.equal(density.toneOf(0.4, 2), web.toneOf(0.4, 2));
  });
}

test('days further out are lighter in the middle and reach further', () => {
  const layers = layoutOf(fixture('predict-stock')).ink;
  const lefts = [...new Set(blocksOf(layers[0].path).map(({ left }) => left))].sort((a, b) => a - b);
  const depth = (left) => layers.filter(({ path }) => blocksOf(path).some((block) => block.left === left)).length;
  const height = (left) => { const { top, bottom } = blocksOf(layers[0].path).find((block) => block.left === left); return bottom - top; };
  assert.ok(depth(lefts[0]) > depth(lefts[10]) && depth(lefts[10]) > depth(lefts[29]));
  assert.ok(height(lefts[0]) < height(lefts[10]) && height(lefts[10]) < height(lefts[29]));
});

test('the plate shows the last closes, the whole range and nothing outside it', () => {
  const forecast = fixture('predict-stock');
  const layout = layoutOf(forecast);
  assert.equal(layout.daysAhead, 30);
  assert.equal(layout.daysBack, 30);
  const end = forecast.forecast.at(-1);
  assert.ok(layout.low < end.lower_95 && layout.high > end.upper_95);
  near(xOf(layout, 30) + layout.step / 2, SIZE.width - SIZE.margins.right, 0.01, 'right side');
  assert.ok(yOf(layout, end.upper) > SIZE.margins.top && yOf(layout, end.lower) < SIZE.height - SIZE.margins.bottom);
  assert.ok(!JSON.stringify(layout).includes('NaN'));
  near(yOf(layout, 330) - yOf(layout, 363), yOf(layout, 300) - yOf(layout, 330), 1e-9, 'equal percentages, equal heights');
});

test('a finger finds the day it is on, and stays on the plate', () => {
  const layout = layoutOf(fixture('predict-stock'));
  for (const day of [-29, -5, 0, 1, 17, 30]) assert.equal(dayAt(layout, xOf(layout, day)), day);
  assert.equal(dayAt(layout, -500), 1 - layout.daysBack);
  assert.equal(dayAt(layout, 5000), 30);
});

test('about as many days back as ahead, as far as there are any', () => {
  assert.equal(daysToShow(7, 500), 21);
  assert.equal(daysToShow(30, 500), 30);
  assert.equal(daysToShow(45, 500), 40);
  assert.equal(daysToShow(30, 12), 12);
});

test('ticks are the round prices of the web app, with just enough decimals', async () => {
  const web = await webScale;
  for (const [low, high] of [[287, 402], [0.0801, 0.0892], [0.0002, 0.9], [61000, 143000], [5, 5]]) {
    assert.deepEqual(priceTicks(low, high, 280, 38), web.priceTicks(low, high, 280, 38), `${low} to ${high}`);
  }
  assert.deepEqual(priceTicks(287, 402, 280, 38), [300, 320, 340, 360, 380, 400]);
  assert.equal(tickDecimals([300, 320]), 0);
  assert.equal(tickDecimals([0.082, 0.084]), 3);
  assert.equal(tickDecimals([12.5, 13]), 2);
});

test('as much of each edge is inked as the range held, in a whole number of dashes', async () => {
  const web = await webScale;
  for (const held of [0.6, 0.78, 1]) {
    const { pattern: [drawn, open], offset } = dashFor(412, held, 14);
    near(drawn / (drawn + open), held, 1e-9);
    const theirs = web.dashes(412, held, 14);
    assert.deepEqual([drawn, open, offset], [theirs.drawn, theirs.open, theirs.offset]);
  }
  const forecast = fixture('predict-stock');
  for (const { dash: { pattern } } of layoutOf(forecast).edges) near(pattern[0] / (pattern[0] + pattern[1]), forecast.evaluation.range_held_last_day, 1e-9);
  const { pattern: [dot, gap] } = dashFor(412, null, 14);
  assert.ok(dot < gap, 'without tests the edge is dotted');
  assert.equal(lengthOf([[0, 0], [3, 4], [3, 10]]), 11);
});

test('a similar period starts from the last close of today', () => {
  const forecast = fixture('predict-stock');
  const [period] = forecast.explanation.similar.periods;
  const overlay = overlayOf(period, forecast.history, 342);
  near(overlay.before.at(-1), 342, 1e-9);
  assert.equal(overlay.after.length, period.path.length);
  near(overlay.after[0], 342 * (1 + period.path[0]), 1e-9);
  const layout = layoutOf(forecast, { overlay });
  assert.ok(layout.high > Math.max(...overlay.after) && layout.low < Math.min(...overlay.after));
  assert.ok(layout.overlay.startsWith('M'));
});

test('the edge shows the record of the last day, and none without a verdict', () => {
  const { evaluation } = fixture('predict-stock');
  assert.equal(testedShare(evaluation), evaluation.range_held_last_day);
  // With less than one separate test the API sends its shares, but calls the range untested.
  assert.equal(testedShare({ ...evaluation, range_verdict: 'untested', independent_windows: 0 }), null);
  assert.equal(testedShare(fixture('predict-untested').evaluation), null);
});

/** Quotes whose line or range is too large for the scale that the others share. */
function wildQuotes() {
  const [quote] = fixture('quotes').quotes;
  const spark = Array.from({ length: 60 }, (_, index) => quote.last_close * Math.exp(1.4 - (1.4 * index) / 59));
  const range = { ...quote.range, lower: quote.last_close * 0.4, upper: quote.last_close * 2.5 };
  return [{ ...quote, spark }, { ...quote, range }, { ...quote, spark, range }];
}

test('the whole line of a row lies inside its figure, however wild the asset', () => {
  for (const quote of [...fixture('quotes').quotes, ...wildQuotes()]) {
    const heights = [...layoutMini(quote, 124, 72, 2).line.matchAll(/[ML][\d.-]+ ([\d.-]+)/g)].map(([, y]) => Number(y));
    assert.equal(heights.length, quote.spark.length);
    for (const y of heights) assert.ok(y >= 1 && y <= 71, `${y} of 72`);
  }
});

test('a row is drawn like in the web app', async () => {
  const web = await import('../../frontend/js/figures/mini.js');
  for (const quote of [...fixture('quotes').quotes, ...wildQuotes()]) {
    const mine = layoutMini(quote, 124, 72, 2);
    const theirs = web.layoutMini(quote, 124, 72, 2);
    assert.equal(mine.line.replace(/\.0(?=[ L]|$)/g, ''), theirs.past, 'the web leaves out a zero after the point');
    const tops = (path) => blocksOf(path).map(({ top }) => Number(top.toFixed(0)));
    assert.equal(mine.ink.length, theirs.layers.length);
    mine.ink.forEach(({ opacity, path }, index) => {
      near(opacity, theirs.layers[index].opacity, 1e-3);
      const [first, second] = [tops(path), tops(theirs.layers[index].d)];
      assert.equal(first.length, second.length);
      first.forEach((top, block) => near(top, second[block], 1));
    });
  }
});

test('the tally has 100 marks, whatever the hold rate', () => {
  const marks = (path) => (path.match(/M/g) ?? []).length;
  for (const held of [0, 63, 78, 100]) {
    const paths = tallyPaths(held, 80, 335, 34);
    assert.equal(marks(paths.held), held);
    assert.equal(marks(paths.missed), 100 - held);
  }
});

test('reading a day gives the close or the range of that day', () => {
  const forecast = fixture('predict-stock');
  const close = readDay(forecast, 0);
  assert.deepEqual(close.prices, [forecast.history.at(-1).close]);
  assert.match(close.text, /^Closed at \$/);
  const last = readDay(forecast, 30);
  assert.match(last.title, /, 30 trading days ahead$/);
  assert.match(last.text, /^Range \$[\d.,]+ to \$[\d.,]+\. The middle half: /);
  assert.equal(readDay(forecast, -10_000).prices.length, 0);
});

test('the introduction shows the same numbers as the opening of the web app', async () => {
  const web = (await import('../../frontend/js/opening/replay.js')).replay;
  assert.equal(replay.day, web.day);
  assert.deepEqual(replay.past, web.past.slice(-replay.past.length));
  assert.deepEqual(replay.after, web.after);
  assert.equal(replay.firstOutside, web.firstOutside['80']);
  assert.equal(replay.daysOutside, web.daysOutside);
  for (const level of ['50', '80', '95']) {
    assert.deepEqual(replay.lower[level], web.edges[level].lower);
    assert.deepEqual(replay.upper[level], web.edges[level].upper);
  }
  assert.equal(Math.round(web.heldBefore.share * 100), 80, 'the words of the introduction');
  assert.equal(web.daysOutside, web.horizon - web.firstOutside['80'] + 1, 'it stayed out');
});

test('the price is cut exactly where it leaves the range', () => {
  const layout = layoutOf(fixture('predict-stock'));
  const { inside, outside } = insideAndOutside(layout, [100, 96, 90], [98, 94]);
  const numbers = (path) => path.match(/[\d.]+/g).map(Number);
  // Day 1 is 2 below its edge and day 0 is on it, so everything after day 0 is outside.
  assert.ok(numbers(outside).length >= 8);
  near(numbers(inside).at(-2), numbers(outside)[0], 0.11, 'both parts meet');
});
