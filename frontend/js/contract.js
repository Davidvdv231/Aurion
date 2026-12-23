// Checks answers against the API contract (backend/models.py) before anything is drawn.
//
// A forecast that is incomplete or contradicts itself is refused, never repaired: a number that
// Aurion made up would look exactly like one it was sent. Valid answers pass through unchanged.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ENGINES_USED = ["stat", "ml", "stat_fallback"];
const VERDICTS = ["as_intended", "too_narrow", "too_wide", "untested"];
const STATES = ["calm", "typical", "turbulent"];
const QUALITIES = ["clean", "patched", "degraded"];
const ASSET_TYPES = ["stock", "crypto"];
const METHODS = ["last_price", "similar_periods"];
const EDGES = ["lower_95", "lower", "lower_50", "predicted", "upper_50", "upper", "upper_95"];

export class ContractError extends Error {
  constructor(path) {
    super(`Unreadable answer: ${path}`);
    this.name = "ContractError";
  }
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isPrice = (value) => isNumber(value) && value > 0;
const isShare = (value) => isNumber(value) && value >= 0 && value <= 1;
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isHorizon = (value) => Number.isInteger(value) && value >= 1;
/** Equal apart from what rounding on the way can do to the last digits. */
const isEqual = (first, second) => Math.abs(first - second) <= 1e-9 * Math.abs(second);
const isText = (value) => typeof value === "string" && value !== "";
/** A day that exists: "2026-02-30" has the right form and is refused as well. */
const isDay = (value) => isText(value) && ISO_DATE.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
const isFlag = (value) => typeof value === "boolean";
const orNull = (check) => (value) => value === null || value === undefined || check(value);
const oneOf = (allowed) => (value) => allowed.includes(value);
const listOf = (check) => (value) => Array.isArray(value) && value.every(check);

/** Refuse `object` unless every named field passes its check. */
function require(object, fields, path) {
  if (!isObject(object)) throw new ContractError(path);
  for (const [name, check] of Object.entries(fields)) {
    if (!check(object[name])) throw new ContractError(`${path}.${name}`);
  }
  return object;
}

function requireRising(points, path) {
  const inOrder = points.every((point, index) => index === 0 || point.date > points[index - 1].date);
  if (!inOrder) throw new ContractError(`${path}: dates out of order`);
}

function requireForecast(points, horizon) {
  if (!Array.isArray(points) || points.length !== horizon) throw new ContractError("forecast");
  const fields = { date: isDay, ...Object.fromEntries(EDGES.map((name) => [name, isPrice])) };
  points.forEach((point, index) => {
    require(point, fields, `forecast[${index}]`);
    const nested = EDGES.every((name, edge) => edge === 0 || point[EDGES[edge - 1]] <= point[name]);
    if (!nested) throw new ContractError(`forecast[${index}]: ranges do not nest`);
  });
  requireRising(points, "forecast");
}

/** The headline shows the summary, the figure and the table show the last day. */
function requireSummary(summary, lastDay) {
  require(summary, {
    range_low: isPrice, range_high: isPrice, range_low_pct: isNumber, range_high_pct: isNumber,
    expected_price: isPrice, expected_return_pct: isNumber,
  }, "summary");
  if (!isEqual(summary.range_low, lastDay.lower) || !isEqual(summary.range_high, lastDay.upper)) {
    throw new ContractError("summary: not the range of the last day");
  }
}

function requireEvaluation(evaluation) {
  require(evaluation, {
    range_level: isShare,
    range_verdict: oneOf(VERDICTS),
    range_held: orNull(isShare),
    range_held_last_day: orNull(isShare),
    validation_windows: orNull(isCount),
    independent_windows: orNull(isCount),
  }, "evaluation");
  if (evaluation.range_verdict === "untested") return;
  require(evaluation, { range_held: isShare, range_held_last_day: isShare }, "evaluation");
}

const isScore = (score) => isObject(score) && METHODS.includes(score.method) && isNumber(score.mape)
  && orNull(isShare)(score.directional_accuracy) && isFlag(score.served);
const isCheck = (check) => isObject(check) && isText(check.code) && isNumber(check.value)
  && isNumber(check.threshold) && isFlag(check.passed);
const isPeriod = (period) => isObject(period) && isDay(period.start) && isDay(period.end)
  && listOf(isNumber)(period.path);
const isConditions = (conditions) => isObject(conditions) && STATES.includes(conditions.state)
  && isNumber(conditions.daily_move_pct) && isNumber(conditions.percentile);

function requireExplanation(explanation) {
  require(explanation, { drivers: isObject }, "explanation");
  require(explanation.drivers, {
    recent_daily_move_pct: isNumber,
    usual_daily_move_pct: isNumber,
    fall_adjustment_pct: isNumber,
  }, "explanation.drivers");
  if (explanation.similar === null || explanation.similar === undefined) return;
  require(explanation.similar, {
    neighbors_used: isCount,
    share_higher: isShare,
    mean_return_pct: isNumber,
    periods: listOf(isPeriod),
  }, "explanation.similar");
}

const RESPONSE_FIELDS = {
  symbol: isText,
  asset_type: oneOf(ASSET_TYPES),
  name: orNull(isText),
  exchange: orNull(isText),
  display_currency: isText,
  native_currency: isText,
  generated_at: isText,
  horizon_days: isHorizon,
  engine_requested: oneOf(["stat", "ml"]),
  engine_used: oneOf(ENGINES_USED),
  degraded: isFlag,
  degradation_code: orNull(isText),
  degradation_message: orNull(isText),
  history: listOf((point) => isObject(point) && isDay(point.date) && isPrice(point.close)),
  comparison: listOf(isScore),
  checks: listOf(isCheck),
  conditions: orNull(isConditions),
  disclaimer: isText,
};

/** The forecast as the API sent it, or a ContractError. */
export function normalizePredictResponse(payload) {
  require(payload, RESPONSE_FIELDS, "response");
  if (payload.engine_used === "stat_fallback" && !payload.degradation_code) {
    throw new ContractError("response.degradation_code");
  }
  requireRising(payload.history, "history");
  requireForecast(payload.forecast, payload.horizon_days);
  require(payload.stats, { last_close: isPrice, daily_volatility_pct: isNumber }, "stats");
  requireSummary(payload.summary, payload.forecast.at(-1));
  requireEvaluation(payload.evaluation);
  requireExplanation(payload.explanation);
  require(payload.source, {
    market_data: isText,
    as_of: isDay,
    quoted_as: orNull(isText),
    data_quality: oneOf(QUALITIES),
    data_warnings: listOf(isText),
    stale: isFlag,
  }, "source");
  return payload;
}

const isQuoteRange = (range) => isObject(range) && isDay(range.until) && isPrice(range.lower)
  && isPrice(range.upper) && range.lower <= range.upper && isNumber(range.lower_pct)
  && isNumber(range.upper_pct) && VERDICTS.includes(range.verdict) && orNull(isCount)(range.independent_windows)
  && (range.verdict === "untested" || (isShare(range.held) && isShare(range.held_last_day)));

const isQuote = (quote) => isObject(quote) && isText(quote.requested_symbol) && isText(quote.symbol)
  && ASSET_TYPES.includes(quote.asset_type) && isText(quote.currency) && isPrice(quote.last_close)
  && isDay(quote.as_of) && listOf(isPrice)(quote.spark) && isQuoteRange(quote.range)
  && orNull(isConditions)(quote.conditions);

const isFailure = (failure) => isObject(failure) && isText(failure.requested_symbol)
  && ASSET_TYPES.includes(failure.asset_type) && isText(failure.code) && isText(failure.message);

const unreadableQuote = (quote) => ({
  requested_symbol: String(quote?.requested_symbol ?? quote?.symbol ?? ""),
  asset_type: quote?.asset_type === "crypto" ? "crypto" : "stock",
  code: "unreadable",
  message: "The answer for this asset could not be read.",
  retryable: true,
});

/** Market rows. One unreadable quote becomes a failure of its own and leaves the others alone. */
export function normalizeQuotesResponse(payload) {
  require(payload, { quotes: Array.isArray, failures: listOf(isFailure) }, "quotes");
  return {
    ...payload,
    quotes: payload.quotes.filter(isQuote),
    failures: [...payload.failures, ...payload.quotes.filter((quote) => !isQuote(quote)).map(unreadableQuote)],
  };
}

/** Every past test of the range, or a ContractError. */
export function normalizeRangeHistory(payload) {
  require(payload, {
    symbol: isText,
    horizon_days: isHorizon,
    held: isShare,
    independent_windows: isCount,
    held_by_day: listOf(isShare),
    origins: listOf(isDay),
    moves: listOf(listOf(isNumber)),
  }, "range history");
  const complete = payload.origins.length > 0 && payload.moves.length === payload.origins.length
    && payload.held_by_day.length === payload.horizon_days
    && payload.moves.every((row) => row.length === payload.horizon_days);
  if (!complete) throw new ContractError("range history: incomplete");
  return payload;
}

/** The usable items of a ticker list. A broken item is left out: nothing is computed from it. */
export function normalizeTickers(items) {
  if (!Array.isArray(items)) throw new ContractError("tickers");
  return items.filter((item) => isObject(item) && isText(item.symbol) && isText(item.name)
    && ASSET_TYPES.includes(item.asset_type));
}
