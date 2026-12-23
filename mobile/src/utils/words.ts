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
import { change, count, currencyName, day, days, estimate, estimates, percent, price, shortDay } from "@/utils/format";

const ENOUGH_WINDOWS = 30;

const VERDICTS: Record<RangeVerdict, string> = {
  as_intended: "In tests, this range held about as often as intended",
  too_narrow: "In tests, this range was too narrow",
  too_wide: "In tests, this range was wider than it had to be",
  untested: "This range has not been tested",
};

const ADVICE: Partial<Record<RangeVerdict, string>> = {
  too_narrow: "Expect larger moves than it shows.",
  too_wide: "Real moves were often smaller.",
};

const SHORT_VERDICTS: Record<RangeVerdict, string> = {
  as_intended: "About as intended",
  too_narrow: "Too narrow in tests",
  too_wide: "Wider than needed",
  untested: "Not tested yet",
};

const outOf100 = (part: number): number => Math.round(part * 100);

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

export interface TrackRecord {
  title: string;
  /** Days out of 100, or null when there was nothing to test. */
  held: number | null;
  target: number;
  detail: string;
}

/** What the tests say about the range. */
export function record(evaluation: PredictionEvaluation): TrackRecord {
  const { range_verdict: verdict, range_held: held, validation_windows: tests } = evaluation;
  const independent = evaluation.independent_windows ?? 0;
  const target = outOf100(evaluation.range_level);
  if (verdict === "untested" || held === null) {
    return {
      title: VERDICTS.untested,
      held: null,
      target,
      detail: "There is too little price history to try it on past days. Nothing shows yet whether it holds.",
    };
  }
  const rough = independent < ENOUGH_WINDOWS ? ", so this is a rough figure" : "";
  const basis = `That comes from ${count(tests)} past forecasts. They overlap: only ${independent} fit side by side${rough}.`;
  return {
    title: VERDICTS[verdict],
    held: outOf100(held),
    target,
    detail: [ADVICE[verdict], basis].filter(Boolean).join(" "),
  };
}

/** The record of a market row in two short lines. */
export function shortRecord({ held, verdict }: Pick<QuoteRange, "held" | "verdict">): { verdict: string; held: string | null } {
  const ofDays = held === null || held === undefined ? null : `Held on ${outOf100(held)} of 100 test days`;
  return { verdict: SHORT_VERDICTS[verdict], held: ofDays };
}

export function conditionWords(conditions: MarketConditions | null): string | null {
  if (conditions?.state === "calm") return "Calmer lately";
  return conditions?.state === "turbulent" ? "Wilder lately" : null;
}

export interface CheckWords {
  label: string;
  text: string;
  passed: boolean;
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
        return [{ label: "Direction", text: `Right on ${percent(check.value * 100)} of test days. It needs ${percent(check.threshold * 100)}.`, passed }];
      case "error_vs_no_change":
        return [{ label: "Size of the miss", text: errorCheck(check, comparison), passed }];
      default:
        return [];
    }
  });
}

export interface Fallback {
  title: string;
  reason: string;
  checks: CheckWords[];
  instead: string;
}

/** Why a forecast around similar periods was not given, or null when nothing fell back. */
export function fallback(forecast: PredictResponse): Fallback | null {
  if (!forecast.degraded) return null;
  const checks = checkWords(forecast.checks, forecast.comparison);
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

export interface Notice {
  title: string;
  text: string;
}

const isConversionWarning = (text: string) => text.startsWith("Currency conversion");
const isStaleWarning = (text: string) => text.startsWith("Data may be stale");

/** Problems with the prices behind a forecast, most serious first. */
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
  const rest = source.data_warnings.filter((text) => !isConversionWarning(text) && !isStaleWarning(text));
  const repaired = rest.length > 0 && {
    title: source.data_quality === "degraded" ? "The price data has problems" : "Some of the price data was repaired",
    text: rest.join(" "),
  };
  return [stale, unconverted, repaired].filter((note): note is Notice => note !== false);
}

/** One sentence about the midpoint in use. */
export function midpointWords(forecast: PredictResponse): string {
  if (forecast.degraded) return "Similar periods could not be used here, so the middle is the last price.";
  if (forecast.engine_used !== "ml") {
    return "The middle is the last price: no guess about direction. In tests, following similar periods missed by slightly more.";
  }
  const { expected_price: middle, expected_return_pct: moved } = forecast.summary;
  return `The middle is ${estimate(middle, forecast.display_currency)} (${change(moved)}), from what followed similar periods. In tests across 48 assets that missed by slightly more than the last price.`;
}

/** What a screen reader hears when a forecast arrives. */
export function spoken(forecast: PredictResponse): string {
  const { text } = statement(forecast);
  const { held, title } = record(forecast.evaluation);
  const name = forecast.name ?? forecast.symbol;
  const ofDays = held === null ? title : `The range held on ${held} of 100 test days`;
  const instead = forecast.degraded ? " Similar periods could not be used, so the middle is the last price." : "";
  return `${name}, ${days(forecast.horizon_days, forecast.asset_type)} ahead: ${text}. ${ofDays}.${instead}`;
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
