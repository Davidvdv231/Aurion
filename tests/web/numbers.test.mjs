import assert from "node:assert/strict";
import { test } from "node:test";

import { clamp, easeBoth, easeOut, lerp } from "../../frontend/js/numbers.js";

test("a value is kept between two limits, zero and one unless told otherwise", () => {
  assert.deepEqual([-1, 0.3, 7].map((value) => clamp(value)), [0, 0.3, 1]);
  assert.equal(clamp(7, 2, 5), 5);
});

test("a share of the way between two numbers", () => {
  assert.equal(lerp(10, 20, 0.25), 12.5);
  assert.equal(lerp(20, 10, 1), 10);
});

test("both curves start at zero, end at one, never turn back and stay there", () => {
  for (const curve of [easeOut, easeBoth]) {
    const values = Array.from({ length: 41 }, (_, index) => curve((index - 10) / 20));
    assert.equal(values[0], 0);
    assert.equal(values.at(-1), 1);
    values.slice(1).forEach((value, index) => assert.ok(value >= values[index]));
  }
  assert.equal(easeBoth(0.5), 0.5);
  assert.ok(easeOut(0.5) > 0.9);
});
