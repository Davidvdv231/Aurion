// One asset: asks for its forecast and decides what stays on the page while it waits or fails.

import { announce } from "../announce.js";
import { findMatches, isCancelled } from "../api.js";
import { createChecks } from "../components/checks.js";
import { createFailure } from "../components/failure.js";
import { createNotice } from "../components/notice.js";
import { createWatchButton } from "../components/watch-button.js";
import { h, put } from "../dom.js";
import { mayUseSavedCopy } from "../failures.js";
import { loadForecast, recentForecast } from "../forecast-data.js";
import { currencyName, days, moment, price, shortDay } from "../format.js";
import { assetKey, recentAssets, savedForecast, savedForecastRoutes, watchlist } from "../library.js";
import { toAsset } from "../matching.js";
import { assetLink, canonicalSymbol, formatRoute, isSameAsset, NATIVE } from "../router.js";
import { assetName, dataNotes, fallback, spoken } from "../words.js";
import { createDetails, createPlateGhost } from "./asset-details.js";
import { createDaysChoice, createRecord, createSettings, createStatement } from "./asset-lead.js";

const SLOW_AFTER = 5000;
const MAX_SUGGESTIONS = 3;
const SLOW = "Still working. Two years of prices are being collected and tested.";

const isSameQuestion = (first, second) => formatRoute(first) === formatRoute(second);

/** A name from an earlier visit, so the heading is right before the forecast arrives. */
function knownName(route) {
  return [...recentAssets(), ...watchlist()].find((asset) => assetKey(asset) === assetKey(route))?.name ?? null;
}

/** What is being worked out, and that the numbers on the page are still the earlier ones. */
function updatingText(from, to, shown) {
  if (from.days !== to.days) {
    return `Working out ${days(to.days, to.assetType)} ahead. This is still the range for ${from.days}.`;
  }
  if (from.midpoint !== to.midpoint) return "Working out the new middle. This is still the earlier range.";
  if (from.currency !== to.currency) {
    return `Converting. These prices are still in ${currencyName(shown.display_currency)}.`;
  }
  return `Checking for newer prices. This range was made on ${moment(shown.generated_at)}.`;
}

function fallbackNotice(forecast) {
  const words = fallback(forecast);
  if (!words) return null;
  const aside = words.checks.length > 0 && createChecks(words.checks);
  return createNotice({ title: words.title, strong: true, testId: "fallback", aside },
    h("p", {}, words.reason, " ", words.instead));
}

/** Assets that look like the symbol that was not found, once the search has answered. */
function createSuggestions(symbol, signal) {
  const place = h("div", {});
  findMatches(symbol, signal).then((matches) => {
    if (matches.length === 0) return;
    put(place, h("p", {}, matches.length === 1 ? "Did you mean this one?" : "Did you mean one of these?"), h("ul", { class: "suggestions", "data-testid": "suggestions" },
      matches.slice(0, MAX_SUGGESTIONS).map(toAsset).map((asset) => h("li", {},
        h("a", { href: assetLink(asset.assetType, asset.symbol) }, `${asset.name} (${asset.symbol})`)))));
  }).catch((error) => {
    if (!isCancelled(error)) throw error;
  });
  return place;
}

/** Links to forecasts that can be read without a connection. */
function savedLinks(route) {
  const others = savedForecastRoutes().filter((saved) => !isSameQuestion(saved.route, route));
  if (others.length === 0) return null;
  return h("div", { class: "saved" },
    h("p", {}, "Saved on this device:"),
    h("ul", {}, others.map(({ route: saved, name, madeAt }) => h("li", {},
      h("a", { href: formatRoute(saved) }, `${name ?? saved.symbol}, ${days(saved.days, saved.assetType)}`),
      h("span", { class: "sub" }, `Made on ${moment(madeAt)}`)))));
}

class AssetView {
  #root;
  #route;
  #rewrite;
  #onTitle;
  #shown = null;
  #request = null;
  #slow;
  #failure = null;
  #details = null;
  #title = h("h1", { tabindex: "-1" });
  #close = h("p", { class: "close-line" });
  #watch = h("div", {});
  #notices = h("div", { class: "wrap notices" });
  #statement = createStatement();
  #record = createRecord();
  #days;
  #settings;
  #lead;
  #chart = h("div", {});
  #place = h("div", { class: "details" });

  constructor(root, route, { rewrite, onTitle }) {
    this.#root = root;
    this.#route = route;
    this.#rewrite = rewrite;
    this.#onTitle = onTitle;
    const onChange = (settings) => this.#ask({ ...this.#route, ...settings });
    this.#days = createDaysChoice(route, onChange);
    this.#settings = createSettings(route, { onChange, onRefresh: () => this.#load() });
    this.#lead = h("div", { class: "wrap lead-row" }, this.#statement.element, this.#record.element);
    put(root, h("div", { class: "asset" },
      h("div", { class: "wrap identity" },
        h("div", { class: "identity-name" }, this.#title, this.#close),
        h("div", { class: "identity-actions" }, this.#days.element, this.#watch)),
      this.#notices,
      this.#lead,
      this.#chart,
      h("div", { class: "wrap" }, this.#settings.element),
      this.#place));
    this.#name({ symbol: route.symbol, asset_type: route.assetType, name: knownName(route) });
    this.ready = this.#start();
  }

  get title() {
    const name = this.#shown ? assetName(this.#shown.forecast) : this.#route.symbol;
    return name === this.#route.symbol ? name : `${name} (${this.#route.symbol})`;
  }

  accepts(route) {
    return isSameAsset(route, this.#route);
  }

  /** The address changed from outside: Back, or a link to the same asset with other settings. */
  update(route) {
    if (isSameQuestion(route, this.#route)) return;
    this.#ask(route);
  }

  destroy() {
    this.#request?.abort();
    clearTimeout(this.#slow);
    this.#failure?.stop();
    this.#record.destroy();
    this.#details?.destroy();
  }

  async #start() {
    const recent = recentForecast(this.#route);
    if (recent) this.#show(recent, this.#route);
    else await this.#load();
  }

  #ask(route) {
    this.#route = route;
    this.#days.set(route.days);
    this.#settings.set(route);
    this.#rewrite(route);
    return this.#start();
  }

  #name({ symbol, name, asset_type: assetType }) {
    const shown = assetName({ symbol, name, asset_type: assetType });
    put(this.#title, shown, shown !== symbol && h("span", { class: "ticker" }, symbol));
  }

  #bookmark(name) {
    const { assetType, symbol } = this.#route;
    put(this.#watch, createWatchButton({ assetType, symbol, name }, { withText: true }).element);
  }

  #wait() {
    this.#failure?.stop();
    this.#failure = null;
    clearTimeout(this.#slow);
    this.#root.setAttribute("aria-busy", "true");
    this.#settings.busy(true);
    this.#slow = setTimeout(() => {
      this.#statement.updating(SLOW);
      announce(SLOW);
    }, SLOW_AFTER);
    if (this.#shown) {
      const text = updatingText(this.#shown.route, this.#route, this.#shown.forecast);
      this.#statement.updating(text);
      // The days are chosen above the statement, everything else far below it.
      if (this.#shown.route.days === this.#route.days) this.#settings.updating(text);
      return;
    }
    put(this.#notices);
    this.#reveal(true);
    put(this.#close, h("span", { class: "ghost", style: { width: "30ch" } }));
    this.#statement.wait("Collecting prices and testing the range.");
    this.#record.wait();
    this.#bookmark(knownName(this.#route));
    put(this.#chart, createPlateGhost(this.#route));
    put(this.#place);
  }

  #settle() {
    clearTimeout(this.#slow);
    this.#root.removeAttribute("aria-busy");
    this.#settings.busy(false);
  }

  async #load() {
    this.#request?.abort();
    const own = new AbortController();
    this.#request = own;
    const route = this.#route;
    this.#wait();
    announce(`Loading ${this.title}.`);
    try {
      const forecast = await loadForecast(route, own.signal);
      this.#show(forecast, route);
      announce(spoken(forecast));
    } catch (error) {
      if (!isCancelled(error)) this.#fail(error, route);
    }
  }

  /** `failure` is the notice that says why a saved copy stands in for a new forecast. */
  #show(forecast, asked, failure = null) {
    this.#settle();
    const route = {
      ...asked,
      symbol: forecast.symbol,
      currency: asked.currency === forecast.native_currency ? NATIVE : asked.currency,
    };
    this.#route = route;
    this.#rewrite(route);
    this.#shown = { route, forecast };
    this.#name(forecast);
    const exchange = forecast.exchange ? `. ${forecast.exchange}.` : ".";
    put(this.#close, "Closed at ", h("b", {}, price(forecast.stats.last_close, forecast.display_currency)),
      ` on ${shortDay(forecast.source.as_of)}${exchange}`);
    this.#bookmark(assetName(forecast));
    put(this.#notices, failure, fallbackNotice(forecast),
      dataNotes(forecast, route.currency).map(({ title, text }) => createNotice({ title, testId: "data-note" }, h("p", {}, text))));
    this.#reveal(true);
    this.#days.set(route.days);
    this.#settings.set(route);
    this.#settings.show(forecast, route);
    this.#statement.show(forecast);
    this.#record.show(forecast.evaluation);
    if (!this.#details) {
      this.#details = createDetails();
      put(this.#chart, this.#details.chart);
      put(this.#place, this.#details.parts);
    }
    this.#details.show(forecast);
    this.#onTitle();
  }

  #fail(error, route) {
    this.#settle();
    this.#failure?.stop();
    const isRefresh = this.#shown && isSameQuestion(this.#shown.route, route);
    const copy = mayUseSavedCopy(error) ? (isRefresh ? this.#shown.forecast : savedForecast(route)) : null;
    this.#failure = createFailure(error, {
      asset: route,
      retry: () => this.#load(),
      note: copy && `Below is the forecast that was made on ${moment(copy.generated_at)}.`,
      more: error.code === "not_found" && createSuggestions(route.symbol.replace(/-USD$/, ""), this.#request.signal),
      actions: copy ? [] : this.#ways(error, route),
    });
    announce(this.#failure.title);
    if (copy) {
      this.#show(copy, route, this.#failure.element);
      return;
    }
    // Numbers that answer another question must not stay under this one.
    this.#details?.destroy();
    this.#details = null;
    this.#shown = null;
    put(this.#chart);
    put(this.#place);
    this.#reveal(false);
    // After a passing problem the reader can still go back to the settings that worked.
    this.#days.element.hidden = !error.retryable;
    put(this.#notices, this.#failure.element, error.code === "offline" && savedLinks(route));
  }

  /** Where to go from a failure that a second try will not fix. */
  #ways(error, route) {
    const back = (look) => h("a", { class: `button ${look}`.trim(), href: "#/" }, "Back to the market");
    const isWrongType = error.code === "wrong_asset_type";
    if (!isWrongType && error.code !== "not_found") return error.retryable ? [] : [back("")];
    const name = route.symbol.replace(/-USD$/, "");
    const [type, words] = route.assetType === "stock" ? ["crypto", "a coin"] : ["stock", "a stock"];
    const other = assetLink(type, canonicalSymbol(type, name));
    const label = isWrongType ? `Open the ${type === "crypto" ? "coin" : "stock"} ${name}` : `Look for ${words} called ${name}`;
    return [h("a", { class: "button", href: other }, label), back("button-quiet")];
  }

  #reveal(isVisible) {
    this.#lead.hidden = !isVisible;
    this.#settings.element.hidden = !isVisible;
    this.#days.element.hidden = !isVisible;
    this.#watch.hidden = !isVisible;
    this.#close.hidden = !isVisible;
  }
}

export function createAssetView(root, route, context) {
  return new AssetView(root, route, context);
}
