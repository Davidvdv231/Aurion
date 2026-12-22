import assert from "node:assert/strict";
import { test } from "node:test";

import * as format from "../../frontend/js/format.js";

test("a measured price is written in full", () => {
  assert.equal(format.price(342.010009765625, "USD"), "$342.01");
  assert.equal(format.price(44984.3203125, "USD"), "$44,984.32");
  assert.equal(format.price(37.225, "GBP"), "£37.23");
  assert.equal(format.price(0.00001234, "USD"), "$0.00001234");
  assert.equal(format.price(120.5, "CAD"), "CA$120.50");
});

test("an estimate claims three digits at most", () => {
  assert.equal(format.estimate(305.92, "USD"), "$306");
  assert.equal(format.estimate(49643.9, "USD"), "$49,600");
  assert.equal(format.estimate(33.376, "GBP"), "£33.40");
  assert.equal(format.estimate(1.0549, "EUR"), "€1.05");
  assert.equal(format.estimate(0.00001234, "USD"), "$0.0000123");
  assert.equal(format.estimate(999.7, "USD"), "$1,000");
});

test("changes carry a sign, except when they round to nothing", () => {
  assert.equal(format.change(11.8), "+11.8%");
  assert.equal(format.change(-10.55), "\u221210.6%");
  assert.equal(format.change(-0.04), "0.0%");
});

test("dates do not depend on the time zone of the reader", () => {
  assert.equal(format.day("2027-02-05"), "5 February 2027");
  assert.equal(format.day("2027-02-05", "2027-01-01"), "5 February");
  assert.equal(format.shortDay("2026-12-21"), "21 Dec 2026");
  assert.equal(format.month("2027-01-04"), "Jan 2027");
});

test("missing values never print NaN or null", () => {
  for (const text of [
    format.price(null, "USD"),
    format.estimate(undefined, "USD"),
    format.percent(NaN),
    format.change(null),
    format.share(null),
    format.day("soon"),
  ]) {
    assert.equal(text, "Unknown");
  }
});

test("only shares have trading days", () => {
  assert.equal(format.days(30, "stock"), "30 trading days");
  assert.equal(format.days(7, "crypto"), "7 days");
  assert.equal(format.days(1, "stock"), "one trading day");
});
