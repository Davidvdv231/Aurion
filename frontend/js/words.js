// The sentences Aurion says about a forecast. Pure functions: numbers in, words out.

import {
  change, count, currencyName, day, days, estimate, estimates, outOf100, percent, price, shortDay,
} from "./format.js";
import { NATIVE } from "./router.js";

const ENOUGH_WINDOWS = 30;

const VERDICTS = {
  as_intended: "In tests, this range held about as often as intended",
  too_narrow: "In tests, this range was too narrow",
  too_wide: "In tests, this range was wider than it had to be",
  untested: "This range has not been tested",
};

const ADVICE = {
  too_narrow: "Expect larger moves than it shows.",
  too_wide: "Real moves were often smaller.",
};

const SHORT_VERDICTS = {
  as_intended: "About as intended",
  too_narrow: "Too narrow in tests",
  too_wide: "Wider than needed",
  untested: "Not tested yet",
};

/** How the last 20 days compare with the past two years. */
export const CONDITIONS = { calm: "Calmer than usual", typical: "About as usual", turbulent: "Wilder than usual" };

/** Both ends of a range as text, with more digits when three would make them the same. */
export function rangeEnds(lower, upper, currency) {
  const ends = estimates(lower, upper, currency);
  return ends[0] === ends[1] ? [price(lower, currency), price(upper, currency)] : ends;
}

/** The headline: { low, high, date, text }. "On", because the range is about that day alone. */
export function statement(forecast) {
  const until = forecast.forecast.at(-1).date;
  const { range_low: lower, range_high: upper } = forecast.summary;
  const [low, high] = rangeEnds(lower, upper, forecast.display_currency);
  // The date is at most ten weeks ahead, so the year is never in doubt.
  const date = day(until, until);
  return { low, high, date, text: `Between ${low} and ${high} on ${date}` };
}

/** "7.2% below to 7.7% above", for a range around the last price. */
export function distance(lowerPct, upperPct) {
  const side = (value) => `${percent(Math.abs(value))} ${value < 0 ? "below" : "above"}`;
  return Math.sign(lowerPct) === Math.sign(upperPct)
    ? `${percent(Math.abs(lowerPct))} to ${side(upperPct)}`
    : `${side(lowerPct)} to ${side(upperPct)}`;
}

/** What the tests say about the range: { title, held, target, detail }. */
export function record(evaluation) {
  const { range_verdict: verdict, range_held: held, validation_windows: tests } = evaluation;
  const independent = evaluation.independent_windows ?? 0;
  if (verdict === "untested") {
    return {
      title: VERDICTS.untested,
      held: null,
      target: outOf100(evaluation.range_level),
      detail: "There is too little price history to try it on past days. Nothing shows yet whether it holds.",
    };
  }
  const rough = independent < ENOUGH_WINDOWS ? ", so this is a rough figure" : "";
  const basis = `That comes from ${count(tests)} past forecasts. They overlap: only ${independent} fit side by side${rough}.`;
  return {
    title: VERDICTS[verdict],
    held: outOf100(held),
    target: outOf100(evaluation.range_level),
    detail: [ADVICE[verdict], basis].filter(Boolean).join(" "),
  };
}

/** The record of a market row in one line. */
export function shortRecord({ held, verdict }) {
  const ofDays = held === null || held === undefined ? null : `Held on ${outOf100(held)} of 100 test days`;
  return { verdict: SHORT_VERDICTS[verdict], held: ofDays };
}

/** Only what is out of the ordinary now: a wild stretch is when ranges fail most. */
export function conditionWords(conditions) {
  return { calm: "Calmer lately", turbulent: "Wilder lately" }[conditions?.state] ?? null;
}

const CHECK_WORDS = {
  validation_windows: (check) => ({
    label: "Enough tests",
    text: `${count(check.value)} separate past periods. It needs ${count(check.threshold)}.`,
  }),
  directional_accuracy: (check) => ({
    label: "Direction",
    text: `Right on ${percent(check.value * 100)} of test days. It needs ${percent(check.threshold * 100)}.`,
  }),
  error_vs_no_change: (check, comparison) => {
    const miss = (method) => comparison.find((score) => score.method === method)?.mape;
    const [similar, last] = [miss("similar_periods"), miss("last_price")];
    const measured = similar === undefined || last === undefined
      ? `${check.value.toFixed(2)} times the miss of the last price.`
      : `${percent(similar, 2)} on average. The last price missed by ${percent(last, 2)}.`;
    const limit = check.threshold === 1
      ? "It may not miss by more."
      : `It may miss by at most ${check.threshold.toFixed(2)} times that.`;
    return { label: "Size of the miss", text: `${measured} ${limit}` };
  },
};

/** The checks on similar periods in words: [{ label, text, passed }]. */
export function checkList({ checks = [], comparison }) {
  return checks.filter(({ code }) => CHECK_WORDS[code])
    .map((check) => ({ ...CHECK_WORDS[check.code](check, comparison), passed: check.passed }));
}

/** Why a forecast around similar periods was not given, or null when nothing fell back. */
export function fallback(forecast) {
  if (!forecast.degraded) return null;
  const checks = checkList(forecast);
  const failed = checks.filter((check) => !check.passed).length;
  return {
    title: "You asked for similar periods. This forecast uses the last price instead.",
    reason: failed > 0
      ? `Similar periods failed ${failed === 1 ? "a check" : `${failed} checks`} on this asset's own past.`
      : forecast.degradation_message ?? "Similar periods could not be used.",
    checks,
    instead: "The middle of the range is the last price. Its width does not depend on this choice.",
  };
}

const isConversionWarning = (text) => text.startsWith("Currency conversion");
const isStaleWarning = (text) => text.startsWith("Data may be stale");

/** Problems with the prices behind a forecast, most serious first: [{ title, text }]. */
export function dataNotes(forecast, wantedCurrency) {
  const { source, display_currency: shown } = forecast;
  const notes = [];
  if (source.stale) {
    notes.push({
      title: `These prices are old. The last one is from ${shortDay(source.as_of)}.`,
      text: "The range starts on that day, so it leaves out everything that happened since.",
    });
  }
  if (wantedCurrency !== NATIVE && shown !== wantedCurrency) {
    notes.push({
      title: `Shown in ${currencyName(shown)}, not ${currencyName(wantedCurrency)}`,
      text: "No exchange rate was available. Refresh to try again.",
    });
  }
  const rest = source.data_warnings.filter((text) => !isConversionWarning(text) && !isStaleWarning(text));
  if (rest.length > 0) {
    notes.push({
      title: source.data_quality === "degraded" ? "The price data has problems" : "Some of the price data was repaired",
      text: rest.join(" "),
    });
  }
  return notes;
}

/** One sentence about the midpoint in use. */
export function midpointWords(forecast) {
  if (forecast.degraded) return "Similar periods could not be used here, so the middle is the last price.";
  if (forecast.engine_used !== "ml") {
    return "The middle is the last price: no guess about direction. In tests, following similar periods missed by slightly more.";
  }
  const { expected_price: middle, expected_return_pct: moved } = forecast.summary;
  return `The middle is ${estimate(middle, forecast.display_currency)} (${change(moved)}), from what followed similar periods. In tests across 48 assets that missed by slightly more than the last price.`;
}

/** What a screen reader hears when a forecast arrives. */
export function spoken(forecast) {
  const { text } = statement(forecast);
  const { held, title } = record(forecast.evaluation);
  const name = forecast.name ?? forecast.symbol;
  const ofDays = held === null ? title : `The range held on ${held} of 100 test days`;
  const instead = forecast.degraded ? " Similar periods could not be used, so the middle is the last price." : "";
  return `${name}, ${days(forecast.horizon_days, forecast.asset_type)} ahead: ${text}. ${ofDays}.${instead}`;
}

/** The name to show. Yahoo calls a coin "Bitcoin USD", after the pair it trades in. */
export function assetName({ name, symbol, asset_type: assetType }) {
  if (!name) return symbol;
  return assetType === "crypto" ? name.replace(/ USD$/, "") : name;
}
