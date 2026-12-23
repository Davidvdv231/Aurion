// How likely each price is on one forecast day, and how dark that makes it.
//
// The API gives the prices that hold 50, 80 and 95% of outcomes. In log price every day has the
// same shape and only its width grows, so the shape is found once. Widths are half widths in
// log price; `x` is a distance from the middle where 1 is the edge of the 80% range.

/** Where 50, 80 and 95% of a normal curve lie. */
const NORMAL = [0.67448975, 1.28155157, 1.95996398];
/** Half widths of the 50 and 95% ranges against the 80% one, as the backend fitted them. */
const FITTED = { inner: 0.67 / 1.34, outer: 2.39 / 1.34 };
const NORMAL_PEAK = 1 / Math.sqrt(2 * Math.PI);
const CHECKED_POINTS = 48;

const REFERENCE_DAY = 30;
const REFERENCE_TONE = 0.47;
/** Below half a ten-thousandth a range is a line. This keeps a constant price finite. */
const THINNEST = 5e-5;

/** Slopes of the smooth curve through (0, 0), (inner, 50%), (1, 80%), (outer, 95%). */
function curvatures([, inner, , outer], slopes) {
  const steps = [inner, 1 - inner, outer - 1];
  const [a, b, c, d] = [2 * (steps[0] + steps[1]), steps[1], steps[1], 2 * (steps[1] + steps[2])];
  const [p, q] = [6 * (slopes[1] - slopes[0]), 6 * (slopes[2] - slopes[1])];
  const determinant = a * d - b * c;
  return [0, (p * d - b * q) / determinant, (a * q - c * p) / determinant, 0];
}

function buildShape(inner, outer) {
  const at = [0, inner, 1, outer];
  const values = [0, ...NORMAL];
  const slopes = [0, 1, 2].map((index) => (values[index + 1] - values[index]) / (at[index + 1] - at[index]));
  const bends = curvatures(at, slopes);

  /** The matching point of the normal curve, and how fast it moves. */
  function match(x) {
    if (x >= outer) {
      const slope = slopes[2] + ((outer - 1) * bends[2]) / 6;
      return { value: NORMAL[2] + slope * (x - outer), slope };
    }
    const index = x < inner ? 0 : x < 1 ? 1 : 2;
    const width = at[index + 1] - at[index];
    const [left, right] = [at[index + 1] - x, x - at[index]];
    const [from, to] = [bends[index], bends[index + 1]];
    return {
      value: (from * left ** 3 + to * right ** 3) / (6 * width)
        + (values[index] / width - (from * width) / 6) * left
        + (values[index + 1] / width - (to * width) / 6) * right,
      slope: (to * right ** 2 - from * left ** 2) / (2 * width) + slopes[index] - ((to - from) * width) / 6,
    };
  }

  return {
    inner,
    outer,
    density(x) {
      const { value, slope } = match(Math.abs(x));
      return NORMAL_PEAK * Math.exp((-value * value) / 2) * slope;
    },
  };
}

function isUsable(shape) {
  return Array.from({ length: CHECKED_POINTS + 1 }, (_, index) => shape.density((index / CHECKED_POINTS) * shape.outer))
    .every((density) => Number.isFinite(density) && density > 0);
}

export const FITTED_SHAPE = buildShape(FITTED.inner, FITTED.outer);

/** Half the width of a range in log price. */
export function halfWidth(lower, upper) {
  const half = Math.log(upper / lower) / 2;
  return Number.isFinite(half) ? Math.max(THINNEST, half) : THINNEST;
}

/** The curve through the three ranges of one forecast day. It holds 50, 80 and 95% exactly. */
export function shapeOf(point) {
  const edge = halfWidth(point.lower, point.upper);
  const inner = halfWidth(point.lower_50, point.upper_50) / edge;
  const outer = halfWidth(point.lower_95, point.upper_95) / edge;
  if (!(inner > 0.05 && inner < 0.95 && outer > 1.05 && outer < 20)) return FITTED_SHAPE;
  const shape = buildShape(inner, outer);
  return isUsable(shape) ? shape : FITTED_SHAPE;
}

/** How dark a density prints. Like film, it saturates instead of passing black. */
export function toneOf(density, exposure) {
  return 1 - Math.exp(-exposure * density);
}

/** The exposure at which day 30 prints at a clear middle grey, for widths measured in day-one widths. */
export function plateExposure(shape) {
  return (-Math.log(1 - REFERENCE_TONE) * Math.sqrt(REFERENCE_DAY)) / shape.density(0);
}

/** Tones from the middle of a column to its end. `width` is the half width of its 80% range. */
export function toneStops(shape, width, exposure, count = 10) {
  return Array.from({ length: count + 1 }, (_, index) => {
    const offset = index / count;
    return { offset, tone: toneOf(shape.density(offset * shape.outer) / width, exposure) };
  });
}
