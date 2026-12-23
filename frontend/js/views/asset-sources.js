// Where the numbers come from, when they were made, and what they leave out.

import { h, put } from "../dom.js";
import { count, currencyName, day, moment, sentence } from "../format.js";

function provider(name) {
  const source = name.replace(/^cache:/, "");
  return source === "yfinance" ? "Yahoo Finance, daily closes" : source;
}

function currencyLine({ display_currency: shown, native_currency: traded, source }) {
  const pence = source.quoted_as === "GBp" ? " The exchange quotes this share in pence; 100 pence is one pound." : "";
  return shown === traded
    ? `${currencyName(shown)}, as traded.${pence}`
    : `${sentence(currencyName(shown))}, converted from ${currencyName(traded)} at one rate for every day.${pence}`;
}

function qualityLine({ data_quality: quality, data_warnings: warnings, stale }) {
  if (warnings.length > 0) return warnings.join(" ");
  return quality === "clean" && !stale ? "No gaps or odd values found." : "Checked, with problems.";
}

function facts(forecast) {
  const { source, history } = forecast;
  const used = history.length > 0
    ? `${count(history.length)} ${forecast.asset_type === "crypto" ? "days" : "trading days"}, since ${day(history[0].date)}`
    : "Not included in this answer";
  return [
    ["Prices from", provider(source.market_data)],
    ["Last trading day", day(source.as_of)],
    ["History used", used],
    ["Prices in", currencyLine(forecast)],
    ["Data check", qualityLine(source)],
    ["Made on", moment(forecast.generated_at)],
  ];
}

export function createSources() {
  const list = h("dl", { class: "facts" });
  const disclaimer = h("p", {});
  return {
    element: h("section", { class: "wrap part", "aria-labelledby": "sources-title", "data-testid": "sources" },
      h("div", { class: "part-say" },
        h("h2", { id: "sources-title" }, "Sources and limits"),
        h("p", {}, "The range is made from past prices only. It knows nothing about news, earnings dates or how a company is doing."),
        h("p", {}, "When the next 30 trading days were more than a quarter wilder than the last 60, ranges like this one held on 66% of days, not 80%."),
        disclaimer),
      h("div", { class: "part-show" }, list)),
    show(forecast) {
      put(list, facts(forecast).map(([term, text]) => h("div", {}, h("dt", {}, term), h("dd", {}, text))));
      disclaimer.textContent = forecast.disclaimer;
    },
  };
}
