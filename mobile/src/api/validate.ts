// Checks answers against the API contract before anything is drawn.
//
// A forecast that is incomplete or contradicts itself is refused, never repaired: a number that
// Aurion made up would look exactly like one it was sent. Same rules as frontend/js/contract.js.

import type {
  PredictResponse,
  Quote,
  QuoteFailure,
  QuotesResponse,
  TickerItem,
} from "@/api/types";

/** `path` names the first field that broke the contract. */
export class ContractError extends Error {
  constructor(readonly path: string) {
    super(`Unreadable answer: ${path}`);
    this.name = "ContractError";
  }
}

type Check = (value: unknown) => boolean;
type Fields = Record<string, Check>;
type Payload = Record<string, unknown>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const EDGES = ["lower_95", "lower", "lower_50", "predicted", "upper_50", "upper", "upper_95"];

const isObject = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isPrice: Check = (value) => isNumber(value) && value > 0;
const isShare: Check = (value) => isNumber(value) && value >= 0 && value <= 1;
const isCount: Check = (value) => isNumber(value) && Number.isInteger(value) && value >= 0;
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isDay: Check = (value) => isText(value) && ISO_DATE.test(value);
const isMoment: Check = (value) => isText(value) && Number.isFinite(Date.parse(value));
const isFlag: Check = (value) => typeof value === "boolean";
const orNull = (check: Check): Check => (value) => value === null || value === undefined || check(value);
const oneOf = (...allowed: string[]): Check => (value) => typeof value === "string" && allowed.includes(value);
const listOf = (check: Check): Check => (value) => Array.isArray(value) && value.every(check);
const shape = (fields: Fields): Check => (value) =>
  isObject(value) && Object.entries(fields).every(([name, check]) => check(value[name]));

const isAssetType = oneOf("stock", "crypto");
const isVerdict = oneOf("as_intended", "too_narrow", "too_wide", "untested");

/** Refuse `value` unless every named field passes its check. */
function demand(value: unknown, fields: Fields, path: string): Payload {
  if (!isObject(value)) throw new ContractError(path);
  for (const [name, check] of Object.entries(fields)) {
    if (!check(value[name])) throw new ContractError(`${path}.${name}`);
  }
  return value;
}

function demandRising(points: Payload[], path: string): void {
  const inOrder = points.every((point, index) => index === 0 || String(point.date) > String(points[index - 1].date));
  if (!inOrder) throw new ContractError(`${path}: dates out of order`);
}

function demandForecast(points: unknown, horizon: number): void {
  if (!Array.isArray(points) || points.length === 0 || points.length !== horizon) {
    throw new ContractError("forecast");
  }
  const fields = { date: isDay, ...Object.fromEntries(EDGES.map((name) => [name, isPrice])) };
  points.forEach((point, index) => {
    const day = demand(point, fields, `forecast[${index}]`);
    const nested = EDGES.every((name, edge) => edge === 0 || Number(day[EDGES[edge - 1]]) <= Number(day[name]));
    if (!nested) throw new ContractError(`forecast[${index}]: ranges do not nest`);
  });
  demandRising(points, "forecast");
}

function demandEvaluation(value: unknown): void {
  const optionalNumbers = ["mae", "rmse", "mape", "no_change_mape"];
  const evaluation = demand(value, {
    ...Object.fromEntries(optionalNumbers.map((name) => [name, orNull(isNumber)])),
    directional_accuracy: orNull(isShare),
    beats_no_change: orNull(isFlag),
    range_level: isShare,
    range_verdict: isVerdict,
    range_held: orNull(isShare),
    range_held_50: orNull(isShare),
    range_held_95: orNull(isShare),
    validation_windows: orNull(isCount),
    independent_windows: orNull(isCount),
  }, "evaluation");
  if (evaluation.range_verdict !== "untested" && !isShare(evaluation.range_held)) {
    throw new ContractError("evaluation.range_held");
  }
}

const isScore = shape({
  method: oneOf("last_price", "similar_periods"),
  mape: isNumber,
  directional_accuracy: orNull(isShare),
  windows: isCount,
  served: isFlag,
});
const isQualityCheck = shape({ code: isText, value: isNumber, threshold: isNumber, passed: isFlag });
const isPeriod = shape({ start: isDay, end: isDay, distance: isNumber, path: listOf(isNumber) });
const isConditions = shape({
  state: oneOf("calm", "typical", "turbulent"),
  daily_move_pct: isNumber,
  percentile: isNumber,
  compared_days: isCount,
});
const isHistoryPoint = shape({ date: isDay, close: isPrice });

function demandExplanation(value: unknown, horizon: number): void {
  const explanation = demand(value, { drivers: isObject }, "explanation");
  demand(explanation.drivers, {
    recent_daily_move_pct: isNumber,
    usual_daily_move_pct: isNumber,
    fall_adjustment_pct: isNumber,
  }, "explanation.drivers");
  if (explanation.similar === null || explanation.similar === undefined) return;
  const similar = demand(explanation.similar, {
    neighbors_used: isCount,
    share_higher: isShare,
    mean_return_pct: isNumber,
    periods: listOf(isPeriod),
    narrative: isText,
  }, "explanation.similar");
  const complete = (similar.periods as { path: number[] }[]).every(({ path }) => path.length === horizon);
  if (!complete) throw new ContractError("explanation.similar.periods: path");
}

const RESPONSE_FIELDS: Fields = {
  symbol: isText,
  requested_symbol: isText,
  asset_type: isAssetType,
  name: orNull(isText),
  exchange: orNull(isText),
  currency: isText,
  native_currency: isText,
  display_currency: isText,
  generated_at: isMoment,
  horizon_days: isCount,
  engine_requested: oneOf("stat", "ml"),
  engine_used: oneOf("stat", "ml", "stat_fallback"),
  degraded: isFlag,
  degradation_code: orNull(isText),
  degradation_message: orNull(isText),
  comparison: listOf(isScore),
  checks: listOf(isQualityCheck),
  conditions: orNull(isConditions),
  disclaimer: isText,
};

/** The forecast as the API sent it, or a ContractError. `horizon` is what was asked for. */
export function readPrediction(payload: unknown, horizon?: number): PredictResponse {
  const response = demand(payload, RESPONSE_FIELDS, "response");
  if (horizon !== undefined && response.horizon_days !== horizon) {
    throw new ContractError("response.horizon_days");
  }
  if (response.engine_used === "stat_fallback" && !(response.degraded && isText(response.degradation_code))) {
    throw new ContractError("response.degradation_code");
  }
  const { history } = response;
  if (!Array.isArray(history) || history.length < 2 || !history.every(isHistoryPoint)) {
    throw new ContractError("history");
  }
  demandRising(history, "history");
  demandForecast(response.forecast, Number(response.horizon_days));
  demand(response.stats, { last_close: isPrice, daily_volatility_pct: isNumber }, "stats");
  demand(response.summary, {
    expected_price: isPrice,
    expected_return_pct: isNumber,
    range_low: isPrice,
    range_high: isPrice,
    range_low_pct: isNumber,
    range_high_pct: isNumber,
  }, "summary");
  demandEvaluation(response.evaluation);
  demandExplanation(response.explanation, Number(response.horizon_days));
  demand(response.source, {
    market_data: isText,
    as_of: isDay,
    quoted_as: orNull(isText),
    data_quality: oneOf("clean", "patched", "degraded"),
    data_warnings: listOf(isText),
    stale: isFlag,
  }, "source");
  return payload as PredictResponse;
}

const isNestedRange: Check = (value) => {
  const complete = shape({
    until: isDay, lower: isPrice, upper: isPrice, lower_pct: isNumber, upper_pct: isNumber,
    held: orNull(isShare), verdict: isVerdict,
  })(value);
  return complete && Number((value as Payload).lower) <= Number((value as Payload).upper);
};

export const isQuote = (value: unknown): value is Quote => shape({
  requested_symbol: isText,
  symbol: isText,
  asset_type: isAssetType,
  name: orNull(isText),
  exchange: orNull(isText),
  currency: isText,
  last_close: isPrice,
  as_of: isDay,
  spark: listOf(isPrice),
  range: isNestedRange,
  conditions: orNull(isConditions),
  stale: isFlag,
})(value);

const isFailure = (value: unknown): value is QuoteFailure =>
  shape({ requested_symbol: isText, asset_type: isAssetType, code: isText, message: isText })(value);

function unreadableQuote(value: unknown): QuoteFailure {
  const quote = isObject(value) ? value : {};
  return {
    requested_symbol: String(quote.requested_symbol ?? quote.symbol ?? ""),
    asset_type: quote.asset_type === "crypto" ? "crypto" : "stock",
    code: "unreadable",
    message: "The answer for this asset could not be read.",
    retryable: true,
  };
}

/** Market rows. One unreadable quote becomes a failure of its own and leaves the others alone. */
export function readQuotes(payload: unknown): QuotesResponse {
  const response = demand(payload, { generated_at: isMoment, quotes: Array.isArray, failures: listOf(isFailure) }, "quotes");
  const quotes = response.quotes as unknown[];
  return {
    ...(payload as QuotesResponse),
    quotes: quotes.filter(isQuote),
    failures: [...(response.failures as QuoteFailure[]), ...quotes.filter((quote) => !isQuote(quote)).map(unreadableQuote)],
  };
}

const isTicker = (value: unknown): value is TickerItem =>
  shape({ symbol: isText, name: isText, asset_type: isAssetType })(value);

/** The usable items of a ticker list. A broken item is left out: nothing is computed from it. */
export function readTickers(items: unknown): TickerItem[] {
  if (!Array.isArray(items)) throw new ContractError("tickers");
  return items.filter(isTicker);
}
