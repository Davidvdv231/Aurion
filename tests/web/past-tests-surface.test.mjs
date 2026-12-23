import assert from "node:assert/strict";
import { test } from "node:test";

import { cutAtEdge } from "../../frontend/js/past-tests/crossing.js";
import { testOf } from "../../frontend/js/past-tests/example.js";
import { mapColors, paintMap, runsOf, toneIndex } from "../../frontend/js/past-tests/map.js";
import { buildMesh, cuts } from "../../frontend/js/past-tests/relief.js";
import { pathOf } from "../../frontend/js/past-tests/story.js";
import { outline, surfaceOf, valueAt } from "../../frontend/js/past-tests/surface.js";
import { replay } from "../../frontend/js/opening/replay.js";

const MOVES = [[0, 50], [100, -200], [30, -60]];

test("a surface keeps the sign of every move and its greatest distance", () => {
  const surface = surfaceOf(MOVES);
  assert.deepEqual([surface.columns, surface.rows, surface.highest], [3, 2, 2]);
  assert.equal(valueAt(surface, 0.5, 1.5), 0.5);
  assert.equal(valueAt(surface, 1.5, 1.5), -2);
  assert.equal(valueAt(surface, 1, 0.5), 0.5);
});

test("beside the outermost cells the surface stays level", () => {
  const surface = surfaceOf(MOVES);
  assert.equal(valueAt(surface, 0, 0), valueAt(surface, 0.5, 0.5));
  assert.equal(valueAt(surface, 3, 2), valueAt(surface, 2.5, 1.5));
});

test("the outline holds every miss and the scale of heights", () => {
  const points = outline(surfaceOf(MOVES), { width: 30, depth: 20 }, 10);
  assert.deepEqual(points, [[0, 20, 20], [30, 20, 20], [15, 20, 15]]);
});

test("the mesh goes through every cell centre and both ends", () => {
  assert.deepEqual(cuts(3, 1), [0, 0.5, 1.5, 2.5, 3]);
  assert.deepEqual(cuts(2, 2), [0, 0.5, 1, 1.5, 2]);
  assert.deepEqual(cuts(1, 4), [0, 0.5, 1]);
});

test("every face of the mesh uses points that exist, and walls stand on the last price", () => {
  const { points, faces } = buildMesh({ columns: 4, rows: 3 });
  const count = points.length / 6;
  assert.equal(faces.length % 3, 0);
  assert.ok(faces.every((index) => index < count));
  const directions = new Set();
  for (let at = 0; at < points.length; at += 6) {
    const [column, day, top, x, , z] = points.slice(at, at + 6);
    assert.ok(column >= 0 && column <= 4 && day >= 0 && day <= 3);
    if (top === 0) directions.add(`${x},${z}`);
  }
  assert.equal(directions.size, 4);
});

test("tones have four steps and the edge belongs to the darkest", () => {
  assert.deepEqual([0, 24, 25, -50, 99, 100].map(toneIndex), [0, 0, 1, 2, 3, 3]);
});

test("runs join neighbouring tests of one kind, row by row", () => {
  const runs = runsOf(MOVES, (move) => (Math.abs(move) > 45 ? "far" : "near"));
  assert.deepEqual(runs, [
    { row: 0, from: 0, to: 0, kind: "near" },
    { row: 0, from: 1, to: 1, kind: "far" },
    { row: 0, from: 2, to: 2, kind: "near" },
    { row: 1, from: 0, to: 2, kind: "far" },
  ]);
});

test("a path is cut exactly where it leaves the range and where it returns", () => {
  const pieces = cutAtEdge([0, 2, 0, -2], [-1, -1, -1, -1], [1, 1, 1, 1]);
  assert.deepEqual(pieces.map(({ outside }) => outside), [false, false, true, true, false, false, true]);
  assert.deepEqual(pieces.filter(({ outside }, index) => outside !== pieces[index - 1]?.outside).slice(1).map(({ from }) => from), [
    [1.5, 1], [2.5, 1], [3.5, -1],
  ]);
  pieces.slice(1).forEach((piece, index) => assert.deepEqual(piece.from, pieces[index].to));
});

test("the small picture has its misses outside a range that widens", () => {
  const { edge, path } = pathOf([100, 101, -50]);
  assert.ok(edge[2] > edge[1] && edge[1] > edge[0]);
  assert.equal(path[0], edge[0]);
  assert.ok(path[1] > edge[1] && path[2] > -edge[2]);
});

test("the range from the opening reads as a test that failed when the replay says it did", () => {
  const test = testOf(replay);
  assert.equal(test.findIndex((move) => Math.abs(move) > 100) + 1, replay.firstOutside["80"]);
  assert.equal(test.filter((move) => move < -100).length, replay.daysOutside);
});

/** A canvas that notes which cells every set of stripes may touch, and which way the stripes run. */
function recorder() {
  const notes = [];
  let [cells, lines, start] = [[], [], null];
  return {
    notes,
    save() {},
    restore() {},
    fillRect() {},
    beginPath: () => { [cells, lines] = [[], []]; },
    rect: (...box) => cells.push(box),
    clip: () => notes.push({ cells }),
    moveTo: (...point) => { start = point; },
    lineTo: (x, y) => lines.push((x - start[0]) / (y - start[1])),
    stroke: () => { notes.at(-1).slope = lines[0]; },
  };
}

test("misses above and below the range have a mark of their own, whatever their colour", () => {
  const inks = { page: [0, 0, 0], plate: [20, 20, 20], ink: [240, 240, 240], miss: [240, 100, 130], mark: [0, 0, 255] };
  const ctx = recorder();
  // The first test ends above the range, the second below it.
  paintMap(ctx, [[0, 150], [0, -150]], mapColors(inks), { left: 0, top: 0, width: 20, depth: 20 }, 1);
  const bySide = Object.fromEntries(ctx.notes.map(({ cells, slope }) => [cells[0][0] < 10 ? "above" : "below", Math.sign(slope)]));
  assert.deepEqual(bySide, { above: 1, below: -1 });
});
