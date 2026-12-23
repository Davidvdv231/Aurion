// The API contract, version 0.6. backend/models.py is the source of truth: change both together.

export type AssetType = "stock" | "crypto";
export type Engine = "stat" | "ml";
export type EngineUsed = "stat" | "ml" | "stat_fallback";
export type RangeVerdict = "as_intended" | "too_narrow" | "too_wide" | "untested";
export type DegradationCode =
  | "model_validation_insufficient"
  | "model_quality_insufficient"
  | "model_baseline_underperforming"
  | "ml_engine_timeout"
  | "ml_engine_unavailable"
  // The API may add codes; an unknown one is shown with the message it came with.
  | (string & {});

export type SupportedCurrency = "USD" | "EUR" | "GBP" | "JPY" | "CHF" | "CAD" | "AUD";
/** "NATIVE" asks for the currency the asset trades in, whichever that is. */
export type DisplayCurrency = SupportedCurrency | "NATIVE";

export interface HistoryPoint {
  date: string;
  close: number;
}

/** One day ahead. `lower` and `upper` are the 80% range; the others are 50% and 95%. */
export interface ForecastPoint {
  date: string;
  predicted: number;
  lower: number;
  upper: number;
  lower_50: number;
  upper_50: number;
  lower_95: number;
  upper_95: number;
}

export interface PredictStats {
  last_close: number;
  /** Volatility of one day behind the range, in percent. */
  daily_volatility_pct: number;
}

/** The last forecast day. */
export interface PredictionSummary {
  expected_price: number;
  expected_return_pct: number;
  range_low: number;
  range_high: number;
  range_low_pct: number;
  range_high_pct: number;
}

/** Backtest of the forecast that is returned, on this asset's own past. */
export interface PredictionEvaluation {
  mae: number | null;
  rmse: number | null;
  mape: number | null;
  /** Null for the statistical engine: its midpoint is the last price, which picks no direction. */
  directional_accuracy: number | null;
  /** Past forecasts scored. Neighbours overlap; `independent_windows` fit side by side. */
  validation_windows: number | null;
  independent_windows: number | null;
  /** MAPE of holding the last close flat over the same windows. */
  no_change_mape: number | null;
  /** Null for the statistical engine, which is that forecast. */
  beats_no_change: boolean | null;
  /** The share of days the 80% range is designed to hold. */
  range_level: number;
  /** The share of past forecast days that ended inside each range, counting every day. */
  range_held: number | null;
  /** The same on the last day alone, the day that the headline names. Null when `range_held` is. */
  range_held_last_day: number | null;
  range_held_50: number | null;
  range_held_95: number | null;
  range_verdict: RangeVerdict;
}

/** How far one kind of midpoint missed, on the same past windows as the others. */
export interface MethodScore {
  method: "last_price" | "similar_periods";
  mape: number;
  directional_accuracy: number | null;
  windows: number;
  /** Whether the returned forecast uses this midpoint. */
  served: boolean;
}

/** One condition the similar-periods midpoint has to meet before it is used. */
export interface QualityCheck {
  code: "validation_windows" | "directional_accuracy" | "error_vs_no_change";
  value: number;
  threshold: number;
  passed: boolean;
}

export interface ExplanationFeature {
  feature: string;
  label: string;
  difference_score: number;
  value: number;
  relation: "higher" | "lower" | "similar";
}

/** What set the width of the range. */
export interface RangeDrivers {
  recent_daily_move_pct: number;
  usual_daily_move_pct: number;
  /** How much a recent fall (or rise) in the price widened (or narrowed) the range. */
  fall_adjustment_pct: number;
}

/** A stretch of this asset's own past that looked like the last 60 trading days. */
export interface SimilarPeriod {
  start: string;
  end: string;
  distance: number;
  /** What followed, day by day, as a return from the close on `end`: 0.02 is 2% higher. */
  path: number[];
}

export interface SimilarPeriods {
  neighbors_used: number;
  avg_neighbor_distance: number;
  mean_return_pct: number;
  /** Share of the periods that ended higher on the last forecast day. */
  share_higher: number;
  shrunk_toward_no_change: boolean;
  top_features: ExplanationFeature[];
  /** Closest match first. */
  periods: SimilarPeriod[];
  narrative: string;
}

export interface PredictionExplanation {
  drivers: RangeDrivers;
  /** Null when the model could not run; the forecast does not depend on it. */
  similar: SimilarPeriods | null;
}

/** The last 20 trading days compared with this asset's own earlier 20-day stretches. */
export interface MarketConditions {
  state: "calm" | "typical" | "turbulent";
  daily_move_pct: number;
  percentile: number;
  compared_days: number;
}

export interface PredictionSource {
  market_data: string;
  forecast: string;
  analysis: string | null;
  /** The day of the last finished session. */
  as_of: string;
  /** The exchange's own price label when it is not the currency itself: "GBp" is pence. */
  quoted_as: string | null;
  data_quality: "clean" | "patched" | "degraded";
  data_warnings: string[];
  stale: boolean;
}

export interface PredictRequest {
  symbol: string;
  horizon: number;
  engine: Engine;
  asset_type: AssetType;
  display_currency: DisplayCurrency;
}

export interface PredictResponse {
  symbol: string;
  requested_symbol: string;
  name: string | null;
  exchange: string | null;
  asset_type: AssetType;
  currency: string;
  native_currency: string;
  display_currency: string;
  generated_at: string;
  horizon_days: number;
  engine_requested: Engine;
  engine_used: EngineUsed;
  model_name: string;
  engine_note: string;
  source: PredictionSource;
  degraded: boolean;
  degradation_code: DegradationCode | null;
  degradation_message: string | null;
  /** Deprecated alias of `degradation_message`. */
  degradation_reason: string | null;
  history: HistoryPoint[];
  forecast: ForecastPoint[];
  stats: PredictStats;
  summary: PredictionSummary;
  evaluation: PredictionEvaluation;
  /** Empty when the similar-periods model could not be tested. */
  comparison: MethodScore[];
  checks: QualityCheck[];
  explanation: PredictionExplanation;
  conditions: MarketConditions | null;
  disclaimer: string;
}

/** The 80% range on the last day of the horizon. */
export interface QuoteRange {
  horizon_days: number;
  until: string;
  lower: number;
  upper: number;
  lower_pct: number;
  upper_pct: number;
  /** The share of past days inside the range, counting every day of every test. */
  held: number | null;
  /** The same on `until` alone. Null when `held` is. */
  held_last_day: number | null;
  independent_windows: number | null;
  verdict: RangeVerdict;
}

export interface Quote {
  requested_symbol: string;
  symbol: string;
  asset_type: AssetType;
  name: string | null;
  exchange: string | null;
  /** The currency the asset trades in; quotes are never converted. */
  currency: string;
  last_close: number;
  as_of: string;
  change_1d_pct: number | null;
  change_30d_pct: number | null;
  /** The last 60 closes, oldest first. */
  spark: number[];
  range: QuoteRange;
  conditions: MarketConditions | null;
  stale: boolean;
}

export interface QuoteFailure {
  requested_symbol: string;
  asset_type: AssetType;
  code: string;
  message: string;
  retryable: boolean;
}

export interface QuotesResponse {
  generated_at: string;
  horizon_days: number;
  /** In the order requested. */
  quotes: Quote[];
  failures: QuoteFailure[];
}

export interface TickerItem {
  symbol: string;
  name: string;
  exchange: string;
  region: string;
  popularity: number;
  asset_type: AssetType;
  score: number | null;
  source: string | null;
}

export interface TickerSearchResponse {
  query: string;
  asset_type: AssetType;
  tickers: TickerItem[];
}

export interface TopAssetsResponse {
  generated_at: string;
  asset_type: AssetType;
  source: string;
  items: TickerItem[];
}
