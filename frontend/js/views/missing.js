// An address that leads nowhere.

import { h, put } from "../dom.js";

export function createMissingView(root) {
  put(root, h("div", { class: "wrap missing" },
    h("h1", { tabindex: "-1" }, "There is nothing at this address"),
    h("p", { class: "lead" }, "Use the search above for a stock, fund or coin, or start from the market."),
    h("p", {}, h("a", { class: "button", href: "#/" }, "Go to the market"))));
  return { title: "Nothing here", ready: Promise.resolve(), accepts: () => false, destroy() {} };
}
