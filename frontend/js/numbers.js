// Arithmetic that the drawings share. Pure functions.

export const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));

export const lerp = (from, to, share) => from + (to - from) * share;

/** Fast at first, then settling: the same curve as --ease-out. */
export const easeOut = (share) => 1 - (1 - clamp(share)) ** 5;

/** Slow at both ends. */
export const easeBoth = (share) => {
  const part = clamp(share);
  return part < 0.5 ? 4 * part ** 3 : 1 - (-2 * part + 2) ** 3 / 2;
};
