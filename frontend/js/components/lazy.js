// Work that waits until its place comes near the screen.

/** One screen ahead, so that a keyboard finds the controls there before it has passed them. */
const MARGIN = "100% 0px";

/** Runs `work` once when `element` comes near the screen. Returns a function that cancels it. */
export function whenNear(element, work) {
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    work();
  }, { rootMargin: MARGIN });
  observer.observe(element);
  return () => observer.disconnect();
}
