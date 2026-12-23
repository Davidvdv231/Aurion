// The sentences Aurion says about a forecast. Pure functions: numbers in, words out.

import {
  change, count, currencyName, day, days, estimate, estimates, moment, outOf100, percent, price, sentence, shortDay,
} from "./format.js";
import { NATIVE } from "./router.js";

/** Fewer separate tests than this cannot tell a sound range from a bad one. */
const FEW_TESTS = 5;
/** Hold rates this close to the target, in days out of 100, are as good as the target. */
const CLOSE_ENOUGH = 2;
/** A recent fall or rise that changes the width by less than this percentage goes unnoticed. */
const SMALL_ADJUSTMENT = 2;
const COIN = 0.5;

const UNTESTED = "This range has not been tested";

const JUDGEMENTS = {
  too_narrow: "Across all days it was too narrow. Expect larger moves than it shows.",
  too_wide: "Across all days it was wider than it had to be. Real moves were often smaller.",
};

const SHORT_VERDICTS = {
  as_intended: "Built for 80",
  too_narrow: "Too narrow in tests",
  too_wide: "Wider than needed",
  untested: "Not tested yet",
};

/** How the last 20 days compare with the rest of the prices used. */
export const CONDITIONS = { calm: "Calmer than usual", typical: "About as usual", turbulent: "Wilder than usual" };

export const STILL_WORKING = "Still working. Prices are being collected and tested.";
export const LAST_CLOSE_USED = "Last close used";
export const COMPARISON_TITLE = "Last price or similar periods: which was closer";

/** Where the range fails, next to every forecast. */
export const WILD_STRETCHES = "When the next 30 trading days were more than a quarter wilder than the last 60, ranges in a test of 48 assets held on 66% of days, and 30-day ranges on 62%, not 80%.";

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

/** The line under the headline: how often the range is built to hold, and how far it reaches. */
export function odds({ evaluation, summary }) {
  const reach = distance(summary.range_low_pct, summary.range_high_pct);
  return `Built to hold ${Math.round(evaluation.range_level * 10)} times in 10. It runs from ${reach} the last close.`;
}

/** What the tests can tell. The verdict rests on every day of every test, not on the last day. */
function judgement({ range_verdict: verdict, independent_windows: separate }, shares, target) {
  if ((separate ?? 0) < FEW_TESTS) return "Too few separate tests to judge this range.";
  if (verdict !== "as_intended") return JUDGEMENTS[verdict];
  const isAsGood = Object.values(shares).every((share) => Math.abs(share - target) <= CLOSE_ENOUGH);
  return isAsGood ? `That is as good as ${target}.` : `The difference from ${target} can be luck.`;
}

/** How many past forecasts were counted, and how few of them are separate evidence. */
function basisOf({ validation_windows: tests, independent_windows: separate }) {
  if (tests === 1) return "1 past forecast.";
  if (separate >= tests) return `${count(tests)} past forecasts.`;
  const apart = separate > 1 ? `only ${count(separate)} fit side by side` : "no two fit side by side";
  return `${count(tests)} past forecasts, but they overlap: ${apart}.`;
}

/** What the tests say about the day in the headline: { title, held, target, detail, basis }. */
export function record(evaluation) {
  const target = outOf100(evaluation.range_level);
  if (evaluation.range_verdict === "untested") {
    return {
      title: UNTESTED,
      held: null,
      target,
      detail: "There is too little price history to try it on past days. Nothing shows yet whether it holds.",
      basis: null,
    };
  }
  const shares = { lastDay: outOf100(evaluation.range_held_last_day), allDays: outOf100(evaluation.range_held) };
  return {
    title: `In tests, the price ended inside ${shares.lastDay} times in 100`,
    held: shares.lastDay,
    target,
    detail: `The range is built for ${target}. Counting every day on the way there, the price was inside on ${shares.allDays} of 100. ${judgement(evaluation, shares, target)}`,
    basis: basisOf(evaluation),
  };
}

/** The record of a market row: { held, verdict }, one line each. `held` is null without tests. */
export function shortRecord({ held_last_day: held, independent_windows: separate, verdict }) {
  if (verdict === "untested") return { held: null, verdict: SHORT_VERDICTS.untested };
  return {
    held: `Ended inside in ${outOf100(held)} of 100 tests`,
    verdict: (separate ?? 0) < FEW_TESTS ? "Too few tests to judge" : SHORT_VERDICTS[verdict],
  };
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
  directional_accuracy: (check) => {
    const least = percent(check.threshold * 100);
    const limit = check.threshold < COIN
      ? `It only has to be not much worse than a coin toss: ${least} or more.`
      : `It needs ${least}.`;
    return {
      label: "Direction",
      text: `Right on ${percent(check.value * 100)} of test days, counting days without a call as half. ${limit}`,
    };
  },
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

/** How often similar periods called the direction on this asset, and how little that proves. */
export function directionWords({ comparison, checks = [] }) {
  const noCall = "The last price makes no call.";
  const rate = comparison.find(({ method }) => method === "similar_periods")?.directional_accuracy;
  if (!Number.isFinite(rate)) return `The direction of similar periods was not tested on this asset. ${noCall}`;
  const separate = checks.find(({ code }) => code === "validation_windows")?.value ?? 1;
  // Two standard errors of a coin tossed once in every separate period.
  const isLuck = Math.abs(rate - COIN) <= 1 / Math.sqrt(Math.max(1, separate));
  const luck = isLuck ? `With ${count(separate)} separate ${separate === 1 ? "period" : "periods"} that can be luck: ` : "";
  const limit = sentence(`${luck}across 48 assets it was about half.`);
  return `Similar periods were right on ${percent(rate * 100, 0)} of test days, counting days without a call as half. ${limit} ${noCall}`;
}

/** What to know before looking at similar periods: { limit, role }. */
export function similarWords(forecast) {
  return {
    limit: "In tests, similar periods did no better than periods picked at random.",
    role: forecast.engine_used === "ml"
      ? "You asked for them, so they set the middle of this range."
      : "They play no part in this range.",
  };
}

/** What a recent fall or rise did to the width: { value, text }. */
export function adjustmentWords(adjustment, assetType) {
  if (assetType === "crypto" || !Number.isFinite(adjustment)) {
    return { value: "No change", text: "Shares move more after a fall, so their range is widened. Coins did not show this, so theirs is left alone." };
  }
  if (Math.abs(adjustment) < SMALL_ADJUSTMENT) {
    return { value: "No change", text: "Shares move more after a fall. The price has neither fallen nor risen enough lately to matter." };
  }
  const isWider = adjustment > 0;
  return {
    value: `${percent(Math.abs(adjustment))} ${isWider ? "wider" : "narrower"}`,
    text: isWider
      ? "The price has fallen lately, and shares move more after a fall."
      : "The price has risen lately, and shares move less after a rise.",
  };
}

/** Why a forecast around similar periods was not given, or null. `checks` holds the failed ones. */
export function fallback(forecast) {
  if (!forecast.degraded) return null;
  const checks = checkList(forecast).filter((check) => !check.passed);
  const failed = checks.length;
  return {
    title: "You asked for similar periods. This forecast uses the last price instead.",
    reason: failed > 0
      ? `Similar periods failed ${failed === 1 ? "a check" : `${failed} checks`} on this asset's own past.`
      : forecast.degradation_message ?? "Similar periods could not be used.",
    checks,
    instead: "The middle of the range is the last price. Its width does not depend on this choice.",
  };
}

const NO_CLOSE = "Yahoo has no closing price for";
/** Warnings that a note or the price line already puts in its own words. */
const TOLD_ELSEWHERE = ["Currency conversion", "Data may be stale", NO_CLOSE];

/** What to say by the last close when the newest finished session has none, or null. */
export function missingClose({ source }) {
  return source.data_warnings.find((text) => text.startsWith(NO_CLOSE)) ?? null;
}

/** Problems that change what the forecast is worth, most serious first: [{ title, text }]. */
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
  const problems = source.data_warnings.filter((text) => !TOLD_ELSEWHERE.some((start) => text.startsWith(start)));
  if (source.data_quality === "degraded" && problems.length > 0) {
    notes.push({ title: "The price data has problems", text: problems.join(" ") });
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
  return `The middle is ${estimate(middle, forecast.display_currency)} (${change(moved)}), from what followed similar periods. In tests across 48 assets that missed by slightly more than the last price, also where the checks passed.`;
}

/** What a screen reader hears when a forecast arrives. */
export function spoken(forecast) {
  const { text } = statement(forecast);
  const { title } = record(forecast.evaluation);
  const name = forecast.name ?? forecast.symbol;
  const instead = forecast.degraded ? " Similar periods could not be used, so the middle is the last price." : "";
  return `${name}, ${days(forecast.horizon_days, forecast.asset_type)} ahead: ${text}. ${title}.${instead}`;
}

/** The name to show. Yahoo calls a coin "Bitcoin USD", after the pair it trades in. */
export function assetName({ name, symbol, asset_type: assetType }) {
  if (!name) return symbol;
  return assetType === "crypto" ? name.replace(/ USD$/, "") : name;
}

/** Which of the `shown` rows are saved ones, for when these were made: `old` holds a time for each. Null when there are none. */
export function savedRowsNote(old, shown) {
  if (old.length === 0) return null;
  return `${old.length < shown ? "Some of these rows" : "These rows"} were saved on ${moment([...old].sort()[0])}.`;
}
