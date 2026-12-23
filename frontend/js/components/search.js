// Search over stocks and coins: a combobox whose list helps but never limits. Any symbol can be
// opened, also one that Aurion has never heard of.

import { announce } from "../announce.js";
import { findMatches, isCancelled } from "../api.js";
import { h, put } from "../dom.js";
import { describeFailure } from "../failures.js";
import { resolveText, toAsset, typedChoices } from "../matching.js";
import { shownSymbol } from "../router.js";

const TYPING_PAUSE = 180;
const MAX_MATCHES = 7;
const LIST_ID = "search-list";
const HINT = "Type a symbol such as AAPL, or the name of a stock, fund or coin.";

/** What the list holds, for a reader who cannot see it. */
function countWords(matches, options) {
  if (matches > 0) return matches === 1 ? "One match." : `${matches} matches.`;
  if (options === 0) return "No matches.";
  return `No matches. ${options === 1 ? "One way" : `${options} ways`} to open what you typed.`;
}

/** Why no names were found, and what still works. `options` counts the ways to open the typed text. */
function failureWords(error, options) {
  const isKnown = error.code === "offline" || error.code === "rate_limited";
  const reason = isKnown ? describeFailure(error).title : "The search did not answer";
  return `${reason}. ${options > 0 ? "You can still open what you typed." : "Try again in a moment."}`;
}

function matchOption(item) {
  const kind = item.asset_type === "crypto" ? "Coin" : item.exchange;
  return {
    asset: toAsset(item),
    content: [h("b", {}, shownSymbol(item.symbol)), h("span", {}, item.name), h("span", { class: "option-kind" }, kind)],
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
    // An answer that comes after the reader went elsewhere must not take them along.
    window.addEventListener("hashchange", () => this.#submission?.abort());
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
    this.#clearHint();
    this.#options = [];
    this.#active = -1;
    this.#input.setAttribute("aria-expanded", "false");
    this.#input.removeAttribute("aria-activedescendant");
  }

  #clearHint() {
    this.#hint.hidden = true;
    // Also while hidden it describes the field, so a passing failure must not stay in it.
    this.#hint.textContent = HINT;
  }

  #open(asset) {
    this.#close();
    this.#input.value = "";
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

  #show(text, found) {
    this.#found = { text, matches: found };
    const matches = found.slice(0, MAX_MATCHES);
    this.#offer([...matches.map(matchOption), ...typedChoices(text, found).map(typedOption)]);
    announce(countWords(matches.length, this.#options.length));
  }

  /** The names could not be looked up. That is not the same as no match, so it is said. */
  #fail(text, error) {
    this.#offer(typedChoices(text, []).map(typedOption));
    this.#say(failureWords(error, this.#options.length));
  }

  #offer(options) {
    this.#options = options;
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
  }

  #typed() {
    clearTimeout(this.#timer);
    this.#lookup?.abort();
    this.#submission?.abort();
    this.#clearHint();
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
      this.#show(text, await findMatches(text, own.signal));
    } catch (error) {
      if (!isCancelled(error)) this.#fail(text, error);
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
      if (!isCancelled(error)) this.#openUnseen(text, error);
    } finally {
      this.#form.removeAttribute("aria-busy");
    }
  }

  /** Without names only a symbol in capitals says what was meant. Anything else is for the reader to choose. */
  #openUnseen(text, error) {
    const asset = text === text.toUpperCase() && resolveText(text, []);
    if (asset) return this.#open(asset);
    this.#input.focus();
    this.#fail(text, error);
  }

  #explain() {
    this.#input.focus();
    this.#say(HINT);
  }

  #say(text) {
    this.#hint.textContent = text;
    this.#hint.hidden = false;
    announce(text);
  }

  #key(event) {
    if (event.key === "Escape" && !(this.#list.hidden && this.#hint.hidden)) {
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
