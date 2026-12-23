const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('./runtime.cjs');

const load = createRuntime();
const mobile = load('@/utils/format');
const web = import('../../frontend/js/format.js');

const VALUES = [0, 0.00001234, 0.0842, 0.5, 0.999, 1, 1.005, 9.995, 37.204, 99.95, 342.01, 999.6, 1234.5, 44984.321, 1234567.891, -4.5, null, undefined, NaN];
const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'SEK', 'DKK', 'NOK', 'HKD', 'INR'];
const DAYS = ['2026-12-21', '2027-01-04', '2026-09-08', '2027-02-04', 'soon', null];

test('money reads the same as in the web app', async () => {
  const { price, estimate, estimates } = await web;
  for (const currency of CURRENCIES) {
    for (const value of VALUES) {
      assert.equal(mobile.price(value, currency), price(value, currency), `price ${value} ${currency}`);
      assert.equal(mobile.estimate(value, currency), estimate(value, currency), `estimate ${value} ${currency}`);
    }
    for (const [lower, upper] of [[96.1, 141.2], [89.9, 106.6], [0.081, 0.12], [2840, 3440], [98000, 104000], [0, 12]]) {
      assert.deepEqual(mobile.estimates(lower, upper, currency), estimates(lower, upper, currency), `${lower} to ${upper} ${currency}`);
    }
  }
});

test('shares, counts and changes read the same as in the web app', async () => {
  const { percent, change, outOf100, sentence, count, currencyName, days } = await web;
  for (const value of VALUES) {
    assert.equal(mobile.percent(value), percent(value));
    assert.equal(mobile.change(value), change(value));
  }
  for (const part of [0, 0.004, 0.6351, 0.795, 1]) assert.equal(mobile.outOf100(part), outOf100(part));
  assert.equal(mobile.sentence('euros, as traded'), sentence('euros, as traded'));
  for (const whole of [0, 7, 330, 2831, 1234567, null]) assert.equal(mobile.count(whole), count(whole));
  for (const number of [1, 7, 30]) {
    for (const type of ['stock', 'crypto']) assert.equal(mobile.days(number, type), days(number, type));
  }
  for (const code of [...CURRENCIES, 'ZZZ']) assert.equal(mobile.currencyName(code), currencyName(code));
});

test('dates read the same as in the web app', async () => {
  const { day, shortDay, month, moment } = await web;
  for (const iso of DAYS) {
    assert.equal(mobile.day(iso), day(iso));
    assert.equal(mobile.day(iso, '2026-12-22'), day(iso, '2026-12-22'));
    assert.equal(mobile.shortDay(iso), shortDay(iso));
    assert.equal(mobile.month(iso), month(iso));
  }
  for (const iso of ['2026-12-22T09:05:00Z', '2026-07-01T23:59:59+02:00', 'never']) assert.equal(mobile.moment(iso), moment(iso));
  assert.equal(mobile.moment(null), 'Unknown');
});

test('estimates are rounded, measured prices are not', () => {
  assert.equal(mobile.estimate(382.44, 'USD'), '$382');
  assert.equal(mobile.price(382.44, 'USD'), '$382.44');
  assert.equal(mobile.price(0.00001234, 'USD'), '$0.00001234');
});

test('axis labels keep the decimals that the steps need', () => {
  assert.equal(mobile.axisPrice(340, 'USD', 0), '$340');
  assert.equal(mobile.axisPrice(0.085, 'USD', 3), '$0.085');
  assert.equal(mobile.axisDay('2026-12-21'), '21 Dec');
});

test('a line of the estimate typeface fits the width it was sized for', () => {
  const { fittingSize, widthInEm } = load('@/utils/textWidth');
  assert.ok(Math.abs(widthInEm('Between $89.90') - 7.158) < 0.15, 'as measured in a browser');
  assert.ok(Math.abs(widthInEm('on 28 December') - 7.311) < 0.15, 'as measured in a browser');
  for (const lines of [['Between €26.20', 'and €30.30', 'on 28 December'], ['Between $2,240', 'and $3,690', 'on 4 February']]) {
    for (const width of [280, 320, 335, 390]) {
      const size = fittingSize(lines, width, 50);
      assert.ok(size >= 30 && size <= 50, `${size} at ${width}`);
      assert.ok(lines.every((line) => widthInEm(line) * size <= width), `${lines[0]} at ${width}`);
    }
  }
  assert.equal(fittingSize(['on 4 May'], 700, 68), 68, 'never larger than asked for');
  assert.ok(widthInEm('₿') >= widthInEm('m'), 'a letter without a measure counts as a wide one');
});
