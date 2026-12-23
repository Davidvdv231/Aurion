// Where a price leaves its range and where it comes back.

import { lerp } from "../numbers.js";

/** Where a straight line from `before` to `after` passes zero, as a share of the way, or null. */
const crossing = (before, after) => (before * after < 0 ? before / (before - after) : null);

/**
 * A path from the last price as straight pieces, cut where it crosses an edge of its range.
 * `after`, `lower` and `upper` hold one value per day ahead, counted from the last price. The points
 * are [day, value].
 */
export function cutAtEdge(after, lower, upper) {
  const path = [0, ...after];
  const edges = [[0, ...lower], [0, ...upper]];
  return after.flatMap((_, day) => {
    const at = (line, share) => lerp(line[day], line[day + 1], share);
    const cuts = edges
      .map((edge) => crossing(path[day] - edge[day], path[day + 1] - edge[day + 1]))
      .filter((share) => share !== null)
      .sort((first, second) => first - second);
    const stops = [0, ...cuts, 1];
    return stops.slice(1).map((to, index) => {
      const from = stops[index];
      // A piece never crosses an edge, so its middle says where all of it is.
      const middle = (from + to) / 2;
      const value = at(path, middle);
      return {
        from: [day + from, at(path, from)],
        to: [day + to, at(path, to)],
        outside: value < at(edges[0], middle) || value > at(edges[1], middle),
      };
    });
  });
}
