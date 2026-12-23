import assert from "node:assert/strict";
import { test } from "node:test";

import { replay } from "../../frontend/js/opening/replay.js";
import {
  CAPTIONS, LABEL_GAP, MOMENTS, SYMBOL, advance, between, cameraAt, cameras, dashes, developed, penDay, priceDay, restAt, toneOfPart,
} from "../../frontend/js/opening/timeline.js";

const SCREENS = [
  { width: 320, height: 568, wide: false, textTop: 330, margin: 20, scale: 0.75 },
  { width: 375, height: 812, wide: false, textTop: 560, margin: 21, scale: 0.87 },
  { width: 844, height: 390, wide: true, textTop: 200, margin: 47, scale: 0.72 },
  { width: 1440, height: 900, wide: true, textTop: 620, margin: 80, scale: 1 },
  { width: 2560, height: 1440, wide: true, textTop: 1000, margin: 143, scale: 1.4 },
];
const REACH = { up: Math.max(...replay.edges["95"].upper), down: Math.min(...replay.edges["95"].lower), low: replay.low.move };
const FIRST_DAY = -20;

test("the film is over in less than eight seconds and ends on the still", () => {
  assert.ok(MOMENTS.end < 8000);
  assert.ok(CAPTIONS.every(([from, until], index) => from < until && until <= (CAPTIONS[index + 1]?.[0] ?? MOMENTS.end)));
});

test("the line reaches the replay day before the price goes on", () => {
  assert.equal(penDay(0, FIRST_DAY), FIRST_DAY);
  assert.equal(penDay(MOMENTS.track[1], FIRST_DAY), 0);
  assert.equal(priceDay(MOMENTS.price), 0);
  assert.equal(priceDay(MOMENTS.end), replay.horizon);
});

test("time never runs backwards for the pen, the price or a column", () => {
  for (let time = 0; time < MOMENTS.end; time += 20) {
    assert.ok(penDay(time + 20, FIRST_DAY) >= penDay(time, FIRST_DAY));
    assert.ok(priceDay(time + 20) >= priceDay(time));
    assert.ok(developed(time + 20, 30) >= developed(time, 30));
  }
  assert.equal(developed(MOMENTS.price, replay.horizon), 1);
});

test("the film ends as soon as nothing moves any more", () => {
  const views = cameras(SCREENS[3], REACH, replay.horizon);
  assert.deepEqual(cameraAt(MOMENTS.end, views), views.whole);
  assert.ok(priceDay(MOMENTS.end - 30) < replay.horizon);
});

test("the caption about day 2 is up when the price leaves the range", () => {
  const [from, until] = CAPTIONS[2];
  const times = Array.from({ length: MOMENTS.end / 10 }, (_, index) => index * 10);
  const leaves = times.find((time) => priceDay(time) >= replay.firstOutside["80"]);
  assert.ok(leaves > from && leaves < until);
});

test("the end of the price is on the screen at every moment, on every screen", () => {
  for (const screen of SCREENS) {
    const views = cameras(screen, REACH, replay.horizon);
    for (let time = 0; time <= MOMENTS.end; time += 25) {
      const pen = penDay(time, FIRST_DAY);
      const day = priceDay(time);
      const camera = cameraAt(time, views, pen);
      const move = day === 0 ? 0 : [0, ...replay.after][Math.floor(day)];
      const x = camera.x0 + (pen < 0 ? pen : Math.floor(day)) * camera.kx;
      const y = camera.y0 - move * camera.ky;
      assert.ok(x >= 0 && x <= screen.width, `x ${x} of ${screen.width} at ${time}`);
      assert.ok(y >= 0 && y <= screen.height, `y ${y} of ${screen.height} at ${time}`);
    }
  }
});

test("at the end the whole figure fits, with the lowest close above the words", () => {
  for (const screen of SCREENS) {
    const camera = cameraAt(MOMENTS.end, cameras(screen, REACH, replay.horizon));
    assert.ok(camera.x0 + replay.horizon * camera.kx < screen.width);
    assert.ok(camera.y0 - REACH.up * camera.ky > 0);
    assert.ok(camera.y0 - REACH.low * camera.ky < (screen.wide ? screen.height : screen.textTop));
  }
});

test("the labels at the right end at the margin of the page", () => {
  // Widths as a browser measures them, for the sizes that scene.js uses.
  const widest = ({ wide, scale }) => (wide ? Math.max(70 * scale, 121 * Math.max(scale, 1)) : 54 * scale);
  for (const screen of SCREENS) {
    const { x0, kx } = cameraAt(MOMENTS.end, cameras(screen, REACH, replay.horizon));
    const end = x0 + (replay.horizon + 0.5) * kx + LABEL_GAP * screen.scale + widest(screen);
    assert.ok(end <= screen.width - screen.margin, `${end} of ${screen.width - screen.margin}`);
  }
});

test("the camera moves without a jump", () => {
  const views = cameras(SCREENS[3], REACH, replay.horizon);
  let last = cameraAt(MOMENTS.track[1], views);
  for (let time = MOMENTS.track[1]; time <= MOMENTS.end; time += 10) {
    const next = cameraAt(time, views);
    assert.ok(Math.abs(next.x0 - last.x0) < 30 && Math.abs(next.y0 - last.y0) < 30, `at ${time}`);
    last = next;
  }
  assert.deepEqual(between(views.close, views.range, 0), views.close);
});

test("the ground only rests when nothing on it still moves", () => {
  const views = cameras(SCREENS[3], REACH, replay.horizon);
  const seen = new Set();
  for (let time = 0; time < MOMENTS.end; time += 10) {
    const rest = restAt(time);
    seen.add(rest);
    if (rest === 0) continue;
    assert.equal(restAt(MOMENTS.end), 2);
    assert.deepEqual(cameraAt(time, views), rest === 1 ? views.range : views.whole, `at ${time}`);
    assert.equal(developed(time, replay.horizon), 1);
  }
  assert.deepEqual([...seen].sort(), [0, 1, 2]);
});

test("every bar of the symbol holds the same amount of ink", () => {
  const areas = SYMBOL.bars.map(([, width, height]) => width * height);
  for (const area of areas) assert.ok(Math.abs(area - areas[0]) < 0.05, String(areas));
});

test("equal ink: twice the height absorbs half as much on every spot", () => {
  const absorbed = (tone) => -Math.log(1 - tone);
  assert.ok(Math.abs(absorbed(toneOfPart(0.5, 2, 3)) - 2 * absorbed(toneOfPart(0.5, 4, 3))) < 1e-12);
  assert.ok(toneOfPart(0.5, 1, 3) > toneOfPart(0.5, 2, 3));
  assert.equal(toneOfPart(0.5, 0, 3), 0);
});

test("dashes keep their rhythm round a corner", () => {
  // Dashes of 4 with gaps of 2 start at 0, 6, 12 and 18. The second one goes round the corner at 9.
  assert.deepEqual(dashes([[0, 0], [9, 0], [9, 10]], 4, 2), [
    [[0, 0], [4, 0]],
    [[6, 0], [9, 0]],
    [[9, 0], [9, 1]],
    [[9, 3], [9, 7]],
    [[9, 9], [9, 10]],
  ]);
  assert.deepEqual(dashes([[0, 0]], 4, 2), []);
});

test("a stalled page skips a part of the film, never the whole film", () => {
  const started = advance({ last: null, time: 0 }, 5000);
  assert.deepEqual(started, { last: 5000, time: 0 });
  assert.ok(advance(started, 65000).time <= 400);
  assert.equal(advance({ last: 0, time: MOMENTS.end - 5 }, 100).time, MOMENTS.end);
});
