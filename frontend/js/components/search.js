// Search over stocks and coins: a combobox whose list helps but never limits. Any symbol can be
// opened, also one that Aurion has never heard of.

import { announce } from "../announce.js";
import { findMatches, isCancelled } from "../api.js";
import { h, put } from "../dom.js";
import { resolveText, toAsset, typedChoices } from "../matching.js";

const TYPING_PAUSE = 180;
const MAX_MATCHES = 7;
const LIST_ID = "search-list";
const HINT = "Type a symbol such as AAPL, or the name of a stock, fund or coin.";

function matchOption(item) {
  const kind = item.asset_type === "crypto" ? "Coin" : item.exchange;
  return {
    asset: toAsset(item),
    content: [h("b", {}, item.symbol), h("span", {}, item.name), h("span", { class: "option-kind" }, kind)],
  };
}

function typedOption(asset) {
  const kind = asset.assetType === "crypto" ? "a coin" : "a stock or fund";
  return { asset, content: [h("span", { class: "option-typed" }, `Open ${asset.symbol} as ${kind}`)] };
}

/** The search form that is already in the page. `onOpen` gets { assetType, symbol, name }. */
class SearchBox {
  #form;
  #input;
  #list;
  #hint;
  #onOpen;
  #options = [];
  #found = { text: null, matches: [] };
  #active = -1;
  #timer;
  #lookup = null;
  #submission = null;

  constructor(form, onOpen) {
    this.#form = form;
    this.#input = form.querySelector("input");
    this.#list = form.querySelector(`#${LIST_ID}`);
    this.#hint = form.querySelector(".search-hint");
    this.#onOpen = onOpen;
    this.#hint.textContent = HINT;
    form.addEventListener("submit", (event) => this.#submit(event));
    this.#input.addEventListener("input", () => this.#typed());
    this.#input.addEventListener("keydown", (event) => this.#key(event));
    // A press on an option must not take focus from the field, or the list closes before the click.
    this.#list.addEventListener("pointerdown", (event) => event.preventDefault());
    form.addEventListener("focusout", (event) => {
      if (!form.contains(event.relatedTarget)) this.#close();
    });
  }

  #close() {
    // Stop a queued or running lookup too, or its answer opens the list again.
    clearTimeout(this.#timer);
    this.#lookup?.abort();
    this.#list.hidden = true;
    this.#options = [];
    this.#active = -1;
    this.#input.setAttribute("aria-expanded", "false");
    this.#input.removeAttribute("aria-activedescendant");
  }

  #open(asset) {
    this.#close();
    this.#input.value = "";
    this.#hint.hidden = true;
    this.#input.blur();
    this.#onOpen(asset);
  }

  #activate(index) {
    this.#active = index;
    const nodes = [...this.#list.children];
    nodes.forEach((node, position) => node.setAttribute("aria-selected", String(position === index)));
    if (index < 0) {
      this.#input.removeAttribute("aria-activedescendant");
      return;
    }
    this.#input.setAttribute("aria-activedescendant", nodes[index].id);
    nodes[index].scrollIntoView({ block: "nearest" });
  }

  #show() {
    const { text, matches: found } = this.#found;
    const matches = found.slice(0, MAX_MATCHES);
    this.#options = [...matches.map(matchOption), ...typedChoices(text, found).map(typedOption)];
    this.#active = -1;
    this.#input.removeAttribute("aria-activedescendant");
    put(this.#list, this.#options.map(({ asset, content }, index) => h("li", {
      role: "option",
      id: `${LIST_ID}-${index}`,
      "aria-selected": "false",
      onclick: () => this.#open(asset),
    }, content)));
    this.#list.hidden = this.#options.length === 0;
    this.#input.setAttribute("aria-expanded", String(!this.#list.hidden));
    announce(matches.length === 1 ? "One match." : `${matches.length} matches.`);
  }

  #typed() {
    clearTimeout(this.#timer);
    this.#lookup?.abort();
    this.#submission?.abort();
    this.#hint.hidden = true;
    const text = this.#input.value.trim();
    if (!text) {
      this.#close();
      return;
    }
    this.#timer = setTimeout(() => this.#suggest(text), TYPING_PAUSE);
  }

  async #suggest(text) {
    const own = new AbortController();
    this.#lookup = own;
    try {
      this.#found = { text, matches: await findMatches(text, own.signal) };
      this.#show();
    } catch (error) {
      if (!isCancelled(error)) throw error;
    }
  }

  async #submit(event) {
    event.preventDefault();
    if (this.#options[this.#active]) {
      this.#open(this.#options[this.#active].asset);
      return;
    }
    const text = this.#input.value.trim();
    this.#close();
    if (!text) {
      this.#explain();
      return;
    }
    this.#submission?.abort();
    const own = new AbortController();
    this.#submission = own;
    this.#form.setAttribute("aria-busy", "true");
    try {
      const matches = this.#found.text === text ? this.#found.matches : await findMatches(text, own.signal);
      const asset = resolveText(text, matches);
      if (asset) this.#open(asset);
      else this.#explain();
    } catch (error) {
      if (!isCancelled(error)) throw error;
    } finally {
      this.#form.removeAttribute("aria-busy");
    }
  }

  #explain() {
    this.#hint.hidden = false;
    this.#input.focus();
    announce(HINT);
  }

  #key(event) {
    if (event.key === "Escape" && !this.#list.hidden) {
      event.preventDefault();
      this.#close();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    if (this.#list.hidden) {
      if (step === 1) this.#typed();
      return;
    }
    // One place past either end is the text field itself.
    const places = this.#options.length + 1;
    this.#activate(((this.#active + 1 + step + places) % places) - 1);
  }
}

export function startSearch(form, onOpen) {
  return new SearchBox(form, onOpen);
}
