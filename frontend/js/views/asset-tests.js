// "Every past test": its data and its module load only when the reader comes near them.

import { fetchRangeHistory, isCancelled } from "../api.js";
import { createFailure } from "../components/failure.js";
import { createFigureSlot } from "../components/figure-slot.js";
import { whenNear } from "../components/lazy.js";
import { h, put } from "../dom.js";
import { loadStyles } from "../styles.js";
import { assetName } from "../words.js";

const UNTESTED = "There is too little price history to try this range on past days. The tests appear once there are enough.";

export function createPastTestsSection() {
  const place = h("div", { class: "past-tests-place", "data-testid": "past-tests" });
  let slot = null;
  let request = null;
  let failure = null;
  let stopWaiting = null;
  let near = false;
  let shown = null;

  function clear() {
    slot?.destroy();
    failure?.stop();
    slot = null;
    failure = null;
    put(place);
  }

  function draw(history, forecast) {
    if (slot) {
      slot.use((figure) => figure.update(history));
      return;
    }
    clear();
    slot = createFigureSlot({
      load: async () => {
        const [module] = await Promise.all([import("../past-tests/past-tests.js"), loadStyles("/css/past-tests.css")]);
        return module;
      },
      create: (module, container) => module.createPastTests(container, {
        history, name: assetName(forecast), assetType: forecast.asset_type,
      }),
      className: "past-tests-figure",
    });
    put(place, slot.element);
  }

  async function load() {
    const forecast = shown;
    if (forecast.evaluation.range_verdict === "untested") {
      clear();
      put(place, h("p", { class: "figure-failure" }, UNTESTED));
      return;
    }
    request?.abort();
    request = new AbortController();
    place.setAttribute("aria-busy", "true");
    try {
      const { asset_type: assetType, symbol, horizon_days: days } = forecast;
      draw(await fetchRangeHistory({ assetType, symbol, days }, request.signal), forecast);
    } catch (error) {
      if (isCancelled(error)) return;
      clear();
      failure = createFailure(error, { asset: { assetType: forecast.asset_type, symbol: forecast.symbol }, retry: load });
      put(place, failure.element);
    }
    place.removeAttribute("aria-busy");
  }

  return {
    place,
    show(forecast) {
      // Only the days ahead change the tests; a midpoint or currency does not.
      const isSame = shown?.horizon_days === forecast.horizon_days && shown.source.as_of === forecast.source.as_of;
      shown = forecast;
      if (near) {
        if (!isSame) load();
        return;
      }
      stopWaiting ??= whenNear(place, () => {
        near = true;
        load();
      });
    },
    destroy() {
      stopWaiting?.();
      request?.abort();
      clear();
    },
  };
}
