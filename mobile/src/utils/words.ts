// The sentences Aurion says about a forecast: numbers in, words out. The same words as
// frontend/js/words.js, and tests/words.test.cjs compares the two.

import type {
  AssetType,
  DisplayCurrency,
  MarketConditions,
  MethodScore,
  PredictionEvaluation,
  PredictResponse,
  QualityCheck,
  QuoteRange,
  RangeVerdict,
} from "@/api/types";
import { change, count, currencyName, day, days, estimate, estimates, moment, outOf100, percent, price, sentence, shortDay } from "@/utils/format";

/** Fewer separate tests than this cannot tell a sound range from a bad one. */
const FEW_TESTS = 5;
/** Hold rates this close to the target, in days out of 100, are as good as the target. */
const CLOSE_ENOUGH = 2;
/** A recent fall or rise that changes the width by less than this percentage goes unnoticed. */
const SMALL_ADJUSTMENT = 2;
const COIN = 0.5;

const UNTESTED = "This range has not been tested";

const JUDGEMENTS: Record<"too_narrow" | "too_wide", string> = {
  too_narrow: "Across all days it was too narrow. Expect larger moves than it shows.",
  too_wide: "Across all days it was wider than it had to be. Real moves were often smaller.",
};

const SHORT_VERDICTS: Record<RangeVerdict, string> = {
  as_intended: "Built for 80",
  too_narrow: "Too narrow in tests",
  too_wide: "Wider than needed",
  untested: "Not tested yet",
};

/** How the last 20 days compare with the rest of the prices used. */
export const CONDITIONS: Record<MarketConditions["state"], string> = {
  calm: "Calmer than usual", typical: "About as usual", turbulent: "Wilder than usual",
};

export const STILL_WORKING = "Still working. Prices are being collected and tested.";
export const LAST_CLOSE_USED = "Last close used";
export const COMPARISON_TITLE = "Last price or similar periods: which was closer";

/** Where the range fails, next to every forecast. */
export const WILD_STRETCHES = "When the next 30 trading days were more than a quarter wilder than the last 60, ranges in a test of 48 assets held on 66% of days, and 30-day ranges on 62%, not 80%.";

/** Both ends of a range as text, with more digits when three would make them the same. */
export function rangeEnds(lower: number, upper: number, currency: string): [string, string] {
  const [low, high] = estimates(lower, upper, currency);
  return low === high ? [price(lower, currency), price(upper, currency)] : [low, high];
}

export interface Statement {
  low: string;
  high: string;
  date: string;
  text: string;
}

/** The headline. "On", because the range is about that day alone. */
export function statement(forecast: PredictResponse): Statement {
  const until = forecast.forecast[forecast.forecast.length - 1].date;
  const { range_low: lower, range_high: upper } = forecast.summary;
  const [low, high] = rangeEnds(lower, upper, forecast.display_currency);
  // The date is at most ten weeks ahead, so the year is never in doubt.
  const date = day(until, until);
  return { low, high, date, text: `Between ${low} and ${high} on ${date}` };
}

/** "7.2% below to 7.7% above", for a range around the last price. */
export function distance(lowerPct: number, upperPct: number): string {
  const side = (value: number) => `${percent(Math.abs(value))} ${value < 0 ? "below" : "above"}`;
  return Math.sign(lowerPct) === Math.sign(upperPct)
    ? `${percent(Math.abs(lowerPct))} to ${side(upperPct)}`
    : `${side(lowerPct)} to ${side(upperPct)}`;
}

/** The line under the headline: how often the range is built to hold, and how far it reaches. */
export function odds({ evaluation, summary }: Pick<PredictResponse, "evaluation" | "summary">): string {
  const reach = distance(summary.range_low_pct, summary.range_high_pct);
  return `Built to hold ${Math.round(evaluation.range_level * 10)} times in 10. It runs from ${reach} the last close.`;
}

/** Hold rates in days out of 100: on the last day alone, and over every day on the way there. */
interface Shares {
  lastDay: number;
  allDays: number;
}

/** What the tests can tell. The verdict rests on every day of every test, not on the last day. */
function judgement({ range_verdict: verdict, independent_windows: separate }: PredictionEvaluation, shares: Shares, target: number): string {
  if ((separate ?? 0) < FEW_TESTS) return "Too few separate tests to judge this range.";
  if (verdict === "too_narrow" || verdict === "too_wide") return JUDGEMENTS[verdict];
  const isAsGood = Object.values(shares).every((share) => Math.abs(share - target) <= CLOSE_ENOUGH);
  return isAsGood ? `That is as good as ${target}.` : `The difference from ${target} can be luck.`;
}

/** How many past forecasts were counted, and how few of them are separate evidence. */
function basisOf({ validation_windows: tests, independent_windows: separate }: PredictionEvaluation): string {
  const [all, apart] = [tests ?? 0, separate ?? 0];
  if (all === 1) return "1 past forecast.";
  if (apart >= all) return `${count(all)} past forecasts.`;
  const beside = apart > 1 ? `only ${count(apart)} fit side by side` : "no two fit side by side";
  return `${count(all)} past forecasts, but they overlap: ${beside}.`;
}

export interface TrackRecord {
  title: string;
  /** Tests out of 100 that ended inside, or null when there was nothing to test. */
  held: number | null;
  target: number;
  detail: string;
  basis: string | null;
}

/** What the tests say about the day in the headline. */
export function record(evaluation: PredictionEvaluation): TrackRecord {
  const target = outOf100(evaluation.range_level);
  const { range_verdict: verdict, range_held: all, range_held_last_day: last } = evaluation;
  if (verdict === "untested" || all === null || last === null) {
    return {
      title: UNTESTED,
      held: null,
      target,
      detail: "There is too little price history to try it on past days. Nothing shows yet whether it holds.",
      basis: null,
    };
  }
  const shares = { lastDay: outOf100(last), allDays: outOf100(all) };
  return {
    title: `In tests, the price ended inside ${shares.lastDay} times in 100`,
    held: shares.lastDay,
    target,
    detail: `The range is built for ${target}. Counting every day on the way there, the price was inside on ${shares.allDays} of 100. ${judgement(evaluation, shares, target)}`,
    basis: basisOf(evaluation),
  };
}

type RowRange = Pick<QuoteRange, "held_last_day" | "independent_windows" | "verdict">;

/** The record of a market row, one line each. `held` is null without tests. */
export function shortRecord({ held_last_day: held, independent_windows: separate, verdict }: RowRange): { held: string | null; verdict: string } {
  if (verdict === "untested" || held === null) return { held: null, verdict: SHORT_VERDICTS.untested };
  return {
    held: `Ended inside in ${outOf100(held)} of 100 tests`,
    verdict: (separate ?? 0) < FEW_TESTS ? "Too few tests to judge" : SHORT_VERDICTS[verdict],
  };
}

/** Only what is out of the ordinary now: a wild stretch is when ranges fail most. */
export function conditionWords(conditions: MarketConditions | null): string | null {
  if (conditions?.state === "calm") return "Calmer lately";
  return conditions?.state === "turbulent" ? "Wilder lately" : null;
}

export interface CheckWords {
  label: string;
  text: string;
  passed: boolean;
}

function directionCheck({ value, threshold }: QualityCheck): string {
  const least = percent(threshold * 100);
  const limit = threshold < COIN
    ? `It only has to be not much worse than a coin toss: ${least} or more.`
    : `It needs ${least}.`;
  return `Right on ${percent(value * 100)} of test days, counting days without a call as half. ${limit}`;
}

function errorCheck(check: QualityCheck, comparison: readonly MethodScore[]): string {
  const miss = (method: MethodScore["method"]) => comparison.find((score) => score.method === method)?.mape;
  const [similar, last] = [miss("similar_periods"), miss("last_price")];
  const measured = similar === undefined || last === undefined
    ? `${check.value.toFixed(2)} times the miss of the last price.`
    : `${percent(similar, 2)} on average. The last price missed by ${percent(last, 2)}.`;
  const limit = check.threshold === 1
    ? "It may not miss by more."
    : `It may miss by at most ${check.threshold.toFixed(2)} times that.`;
  return `${measured} ${limit}`;
}

/** The checks with their numbers. A code this app does not know is left out. */
export function checkWords(checks: readonly QualityCheck[], comparison: readonly MethodScore[]): CheckWords[] {
  return checks.flatMap((check) => {
    const { passed } = check;
    switch (check.code) {
      case "validation_windows":
        return [{ label: "Enough tests", text: `${count(check.value)} separate past periods. It needs ${count(check.threshold)}.`, passed }];
      case "directional_accuracy":
        return [{ label: "Direction", text: directionCheck(check), passed }];
      case "error_vs_no_change":
        return [{ label: "Size of the miss", text: errorCheck(check, comparison), passed }];
      default:
        return [];
    }
  });
}

/** How often similar periods called the direction on this asset, and how little that proves. */
export function directionWords({ comparison, checks }: Pick<PredictResponse, "comparison" | "checks">): string {
  const noCall = "The last price makes no call.";
  const rate = comparison.find(({ method }) => method === "similar_periods")?.directional_accuracy;
  if (rate === undefined || rate === null) return `The direction of similar periods was not tested on this asset. ${noCall}`;
  const separate = checks.find(({ code }) => code === "validation_windows")?.value ?? 1;
  // Two standard errors of a coin tossed once in every separate period.
  const isLuck = Math.abs(rate - COIN) <= 1 / Math.sqrt(Math.max(1, separate));
  const luck = isLuck ? `With ${count(separate)} separate ${separate === 1 ? "period" : "periods"} that can be luck: ` : "";
  const limit = sentence(`${luck}across 48 assets it was about half.`);
  return `Similar periods were right on ${percent(rate * 100, 0)} of test days, counting days without a call as half. ${limit} ${noCall}`;
}

/** What to know before looking at similar periods. */
export function similarWords({ engine_used: engine }: Pick<PredictResponse, "engine_used">): { limit: string; role: string } {
  return {
    limit: "In tests, similar periods did no better than periods picked at random.",
    role: engine === "ml"
      ? "You asked for them, so they set the middle of this range."
      : "They play no part in this range.",
  };
}

/** What a recent fall or rise did to the width. */
export function adjustmentWords(adjustment: number, assetType: AssetType): { value: string; text: string } {
  if (assetType === "crypto") {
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

export interface Fallback {
  title: string;
  reason: string;
  /** The ones that failed. */
  checks: CheckWords[];
  instead: string;
}

/** Why a forecast around similar periods was not given, or null when nothing fell back. */
export function fallback(forecast: PredictResponse): Fallback | null {
  if (!forecast.degraded) return null;
  const checks = checkWords(forecast.checks, forecast.comparison).filter((check) => !check.passed);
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

export interface Notice {
  title: string;
  text: string;
}

const NO_CLOSE = "Yahoo has no closing price for";
/** Warnings that a note or the price line already puts in its own words. */
const TOLD_ELSEWHERE = ["Currency conversion", "Data may be stale", NO_CLOSE];

/** What to say by the last close when the newest finished session has none, or null. */
export function missingClose({ source }: Pick<PredictResponse, "source">): string | null {
  return source.data_warnings.find((text) => text.startsWith(NO_CLOSE)) ?? null;
}

/** Problems that change what the forecast is worth, most serious first. */
export function dataNotes(forecast: PredictResponse, wanted: DisplayCurrency): Notice[] {
  const { source, display_currency: shown } = forecast;
  const stale = source.stale && {
    title: `These prices are old. The last one is from ${shortDay(source.as_of)}.`,
    text: "The range starts on that day, so it leaves out everything that happened since.",
  };
  const unconverted = wanted !== "NATIVE" && shown !== wanted && {
    title: `Shown in ${currencyName(shown)}, not ${currencyName(wanted)}`,
    text: "No exchange rate was available. Refresh to try again.",
  };
  const warnings = source.data_warnings.filter((text) => !TOLD_ELSEWHERE.some((start) => text.startsWith(start)));
  const problems = source.data_quality === "degraded" && warnings.length > 0 && {
    title: "The price data has problems",
    text: warnings.join(" "),
  };
  return [stale, unconverted, problems].filter((note): note is Notice => note !== false);
}

/** One sentence about the midpoint in use. */
export function midpointWords(forecast: PredictResponse): string {
  if (forecast.degraded) return "Similar periods could not be used here, so the middle is the last price.";
  if (forecast.engine_used !== "ml") {
    return "The middle is the last price: no guess about direction. In tests, following similar periods missed by slightly more.";
  }
  const { expected_price: middle, expected_return_pct: moved } = forecast.summary;
  return `The middle is ${estimate(middle, forecast.display_currency)} (${change(moved)}), from what followed similar periods. In tests across 48 assets that missed by slightly more than the last price, also where the checks passed.`;
}

/** What a screen reader hears when a forecast arrives. */
export function spoken(forecast: PredictResponse): string {
  const { text } = statement(forecast);
  const { title } = record(forecast.evaluation);
  const name = forecast.name ?? forecast.symbol;
  const instead = forecast.degraded ? " Similar periods could not be used, so the middle is the last price." : "";
  return `${name}, ${days(forecast.horizon_days, forecast.asset_type)} ahead: ${text}. ${title}.${instead}`;
}

interface Named {
  name: string | null;
  symbol: string;
  asset_type: AssetType;
}

/** The name to show. Yahoo calls a coin "Bitcoin USD", after the pair it trades in. */
export function assetName({ name, symbol, asset_type: assetType }: Named): string {
  if (!name) return symbol;
  return assetType === "crypto" ? name.replace(/ USD$/, "") : name;
}

/** Which of the `shown` rows are saved ones, for when these were made: `old` holds a time for each. Null when there are none. */
export function savedRowsNote(old: readonly string[], shown: number): string | null {
  if (old.length === 0) return null;
  return `${old.length < shown ? "Some of these rows" : "These rows"} were saved on ${moment([...old].sort()[0])}.`;
}
