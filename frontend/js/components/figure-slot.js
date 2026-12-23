// Room for one figure. Figures are separate modules: when one is missing or throws, its place
// says so and the numbers around it stay.

import { h, put } from "../dom.js";

const FAILURE = "This figure could not be drawn. The numbers on this page are not affected.";

/**
 * `load` imports the module, `create(module, container)` draws the figure and returns its handle.
 * Returns { element, ready, use(work), destroy() }: `use` runs `work(handle)` once it is drawn.
 */
export function createFigureSlot({ load, create, className = "", failure = FAILURE, onFailure = null }) {
  const element = h("div", { class: `figure ${className}`.trim(), "data-state": "loading" });
  let handle = null;
  let gone = false;

  function release() {
    try {
      handle?.destroy?.();
    } catch {
      // The page is leaving this figure behind either way.
    }
    handle = null;
  }

  function fail() {
    if (gone) return;
    release();
    element.dataset.state = "failed";
    put(element, h("p", { class: "figure-failure", "data-testid": "figure-failure" }, failure));
    onFailure?.();
  }

  const ready = load().then((module) => {
    if (gone) return;
    handle = create(module, element) ?? {};
    element.dataset.state = "ready";
  }).catch(fail);

  return {
    element,
    ready,
    use(work) {
      ready.then(() => {
        if (gone || !handle) return;
        try {
          work(handle);
        } catch {
          fail();
        }
      });
    },
    destroy() {
      gone = true;
      release();
    },
  };
}
