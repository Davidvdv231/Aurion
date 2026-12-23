// The opening: once, on a first visit to the market, and on request from "How Aurion works".

import { reducedMotion } from "./dom.js";
import { read, write } from "./storage.js";
import { loadStyles } from "./styles.js";

const SEEN = "aurion-opening-seen";

/** Plays it over the page. False when it could not be loaded. */
export async function playOpening(onClose = () => {}) {
  try {
    window.aurionPreload("opening");
    const [module] = await Promise.all([import("./opening/opening.js"), loadStyles("/css/opening.css")]);
    module.playOpening({ onClose });
    return true;
  } catch {
    return false;
  }
}

/** Plays it on a first visit that starts at the market, and never again on this device. */
export function playOnFirstVisit(route, onClose) {
  if (route.view !== "market" || reducedMotion() || read(SEEN)) return;
  // Without storage it would play on every visit, so then it does not play at all.
  if (write(SEEN, true)) playOpening(onClose);
}
