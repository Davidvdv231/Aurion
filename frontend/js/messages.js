// Short messages that float over the page for a few seconds.

import { announce } from "./announce.js";
import { h, put } from "./dom.js";

const VISIBLE_FOR = 7000;
let timer;

export function showMessage(text) {
  const layer = document.getElementById("message");
  put(layer, h("p", {}, text));
  layer.hidden = false;
  announce(text);
  clearTimeout(timer);
  timer = setTimeout(() => { layer.hidden = true; }, VISIBLE_FOR);
}
