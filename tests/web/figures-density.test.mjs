import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FITTED_SHAPE, halfWidth, plateExposure, shapeOf, toneOf, toneStops } from "../../frontend/js/figures/density.js";

const load = (name) => JSON.parse(readFileSync(new URL(`../fixtures/api/${name}.json`, import.meta.url), "utf8"));
const FORECASTS = ["stock", "crypto", "ml", "fallback", "converted", "untested"].map((name) => load(`predict-${name}`));

/** The probability within `reach` on both sides of the middle. */
function within(shape, reach, steps = 4000) {
  const width = reach / steps;
  let sum = 0;
  for (let index = 0; index < steps; index += 1) sum += shape.density((index + 0.5) * width) * width;
  return 2 * sum;
}

const near = (value, wanted, slack, message) => assert.ok(Math.abs(value - wanted) < slack, `${message}: ${value} instead of ${wanted}`);

test("the density of every forecast day holds 50, 80 and 95% within the three ranges", () => {
  for (const { forecast, symbol } of FORECASTS) for (const day of forecast) {
    const shape = shapeOf(day);
    near(within(shape, shape.inner), 0.5, 1e-4, symbol);
    near(within(shape, 1), 0.8, 1e-4, symbol);
    near(within(shape, shape.outer), 0.95, 1e-4, symbol);
  }
});

test("the density is highest in the middle, falls to both sides, and has no jumps", () => {
  let before = FITTED_SHAPE.density(0);
  for (let x = 0.01; x < 4; x += 0.01) {
    const density = FITTED_SHAPE.density(x);
    assert.ok(density > 0 && density <= before + 1e-9, `at ${x}`);
    assert.ok(before - density < 0.02);
    assert.equal(density, FITTED_SHAPE.density(-x));
    before = density;
  }
});

test("every forecast day holds the same amount of ink", () => {
  for (const { forecast, symbol } of FORECASTS) {
    const shape = shapeOf(forecast.at(-1));
    const inks = forecast.map((day) => {
      // Tone per pixel of height, summed over the height of the column, before the film saturates.
      const [half, reach] = [halfWidth(day.lower, day.upper), halfWidth(day.lower_95, day.upper_95)];
      const steps = 600;
      return Array.from({ length: steps }, (_, index) => shape.density((((index + 0.5) / steps) * reach) / half) / half)
        .reduce((sum, density) => sum + density * (reach / steps), 0) * 2;
    });
    inks.forEach((ink) => near(ink, 0.95, 1e-3, symbol));
  }
});

test("a later day is taller and paler", () => {
  const { forecast } = FORECASTS[0];
  const exposure = plateExposure(FITTED_SHAPE);
  const first = halfWidth(forecast[0].lower, forecast[0].upper);
  const tones = forecast.map((day) => toneStops(FITTED_SHAPE, halfWidth(day.lower, day.upper) / first, exposure)[0].tone);
  tones.slice(1).forEach((tone, index) => assert.ok(tone < tones[index]));
  assert.ok(tones[0] > 0.9, "the first day is nearly black");
  assert.ok(tones.at(-1) > 0.4 && tones.at(-1) < 0.55, "day 30 is a clear middle grey");
});

test("tones stay between nothing and full ink", () => {
  assert.equal(toneOf(0, 5), 0);
  assert.ok(toneOf(1e6, 5) <= 1);
  toneStops(FITTED_SHAPE, 1, plateExposure(FITTED_SHAPE)).forEach(({ tone }) => assert.ok(tone > 0 && tone < 1));
});

test("odd ranges fall back to the fitted shape instead of breaking", () => {
  const flat = { lower: 5, upper: 5, lower_50: 5, upper_50: 5, lower_95: 5, upper_95: 5 };
  assert.equal(shapeOf(flat), FITTED_SHAPE);
  assert.equal(shapeOf({ ...flat, lower: 4, upper: 6, lower_50: 3, upper_50: 7 }), FITTED_SHAPE);
  assert.equal(shapeOf({ ...flat, lower: NaN }), FITTED_SHAPE);
  assert.ok(halfWidth(5, 5) > 0);
});
