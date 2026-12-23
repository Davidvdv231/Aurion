// The range from the opening as one past test: what the figures of "Every past test" look like when
// a range is wrong.

import { put } from "../dom.js";
import { replay } from "../opening/replay.js";
import { EDGE } from "./measures.js";
import { createStory } from "./story.js";

const log = (percent) => Math.log1p(percent / 100);

/** What happened, day by day, as a part of the way to the edge of the range. */
export function testOf({ after, edges }) {
  const { lower, upper } = edges["80"];
  return after.map((move, index) => {
    const edge = move < 0 ? lower[index] : upper[index];
    return Math.round((log(move) / Math.abs(log(edge))) * EDGE);
  });
}

export function createExample(container) {
  const story = createStory();
  story.setRange(replay.horizon, replay.heldBefore.share);
  story.show(testOf(replay), replay.day, null);
  put(container, story.element);
  return { destroy: () => put(container) };
}
