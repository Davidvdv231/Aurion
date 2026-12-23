# Protocol: what should change in Aurion's forecast engines?

Written before any forecast result was computed. Amendments go in the log at the bottom, dated and with a reason.

## Iteration compact

- Goal: decide, with out-of-sample evidence, whether to change the forecast centre, the forecast range, the backtest and the quality gate.
- Who cares: people who read the 80% range as "how far could this move". A range that is too narrow in stress misleads them most.
- Decision: keep, simplify or replace the range and centre code in `backend/ml/model.py` and `backend/services/forecast.py`.
- Primary metric: normalised 80% interval (Winkler) score. Guardrails: coverage (overall, stressed), slices, centre MAE, latency.
- Unacceptable: a better average bought with a worse stressed slice; constants tuned on the holdout; claims about direction without a significant result.
- Rollback: the change is code plus constants, no stored artifact, so reverting the commit restores the old engine.

## Code and data snapshot

- Code: commit f45597f. Git blobs: model.py 3128f5c5, features.py 6a71aba8, forecast.py 4f61ccbe.
- Data: 48 pickles in `.tmp/xform/data`, sha256 over names and bytes in name order = 7d7a7690...fdcb5. Yahoo daily bars, auto-adjusted, as in production. Rows after 2026-12-21 are dropped (possibly partial bars).
- History per origin, equal to production: `fetch_close_prices` asks for 730 calendar days for stocks and 540 for crypto. That is taken as the last 501 rows (stocks/ETFs) and the last 541 rows (crypto). Longer history (up to 1260 rows for stocks, 1826 for crypto, or whatever exists) is a separate candidate, scored on the same origins.

## Split

- Unseen assets, drawn with numpy default_rng(20261222), stratified: AMD, AMZN, JNJ, MC.PA, SPY, T, BNB-USD, DOGE-USD. They are never loaded by development code.
- Development: the other 40 assets, origins whose 30-row target ends on or before 2021-12-31.
- Holdout H1 (primary): all 48 assets, origins from 2022-01-01 with 30 future rows available.
- Holdout H2 (secondary): the 8 unseen assets before 2022, same end rule as development.
- The holdout is scored by one script, once, after `frozen.json` exists. A crash before any metric is printed may be fixed and rerun; that is logged.
- Origins: one calendar grid for all assets, every 30 calendar days from 2015-01-15; the origin is the last row on or before the grid date (about 21 trading days apart). All horizons share the same origins, so an origin needs 30 future rows.
- Leakage rule: everything used at an origin comes from rows up to and including the origin. Episodes used by any candidate must have their full outcome inside those rows. Pooled constants come from development targets only, all of which end before the holdout starts.

## Horizons and metrics

- Horizons 7, 14, 30 rows. The chart shows the whole path, so scores average over days 1..h; the last day is reported as well.
- Work in log returns from the origin close. Normaliser: the asset's daily log-return standard deviation over its whole production window times sqrt(step). It is known at the origin, slow, and used by no engine, so it favours none.
- Range: Winkler score at 80%, pinball loss averaged over the levels 2.5, 10, 25, 50, 75, 90, 97.5%; coverage of the 50, 80 and 95% ranges. The current engines publish only the 80% range. Their 50 and 95% ranges are the direct extension of their own formula (normal multipliers 0.6745 and 1.9600; for the analog model also the analog quantiles at those levels).
- Centre: MAE relative to no change on the normalised log scale; path MAPE in price terms for comparison with the published backtest; directional accuracy at day h (flat call = half) next to the base rate (share of rises, and always-up accuracy).
- Aggregation: per row (asset, origin) average over the three horizons, then the mean over rows. Comparisons are ratios of means.
- Uncertainty: circular moving-block bootstrap over grid dates, all assets of a date kept together, block of 3 dates (about 3 months), 2000 draws, percentile 95% interval. Sensitivity: block of 6.
- Slices: asset class (stock/ETF, crypto), horizon, regime, worst decile of assets, seen/unseen assets, calendar year (report only).
- Regime at the origin: percentile of today's 20-day volatility within the asset's own production window. Calm: lowest third. Stressed: top fifth. Normal: between.
- Worst decile: the 5 assets with the highest mean score under the method being judged (each method has its own worst five).

## Baselines

1. No change (centre only).
2. No-change centre with 60-day volatility, square root of time, normal multipliers.
3. Current statistical engine, `build_stat_forecast`, imported.
4. Current analog engine, `AnalogForecastModel`, imported.
5. What production serves for an ML request: engine 4 or 3 as decided by the imported 5-window backtests and `_ml_quality_failure`.

## Candidates (development only)

- Volatility: EWMA (several decays, with and without winsorised returns), long/short blend with mean reversion over the horizon, multi-window (HAR-like) blend, high-low range estimators.
- Shape: normal, Student t, pooled empirical multipliers of standardised moves (per level, optionally per step and per asset class, symmetric or not).
- Own-history shape: filtered historical simulation; conformal scale from the asset's own standardised misses, with shrinkage to the pooled value.
- Analogs: outcomes rescaled by volatility today over volatility at the episode; scale-free shape distance; nearest against random episodes (placebo); longer history.
- Centre: no change, current ML, current trend, several dampings, analog means under the new distance and longer history.
- Pooled constants are scored by leave-one-calendar-year-out cross-fitting inside development, so no row is scored with constants fitted on itself. Final constants are refitted on all development rows.
- Selection rule: among methods within 0.5% of the best cross-fitted interval score, take the simplest. Simplicity order: fewer constants, no neighbour search, no longer download, no high/low dependence.

## Adoption gates (fixed now, judged on H1 for one frozen primary finalist)

Range (all must hold):
- R1: interval score at least 2% lower than the current engine, and the bootstrap 95% interval of the improvement excludes zero. Judged against both current engines; "the current engine" for the decision is the analog engine for stocks and the statistical engine for crypto (the app's defaults). Results against each engine on all assets are reported.
- R2: 80% coverage closer to 80% than the current engine, overall and in the stressed slice.
- R3: no slice (class, horizon, regime, worst decile) with an interval score more than 2% worse than the current engine.

Centre:
- C1: MAE not higher than the current engine's (point estimate, and upper 95% bound of the ratio at most 1.005) and simpler; or lower with an interval that excludes zero.

Complexity:
- L1: compute time per request (fit, backtest, predict) at most 2x the current model's.

At most two alternates are scored with the primary and reported as secondary. They cannot be promoted from the holdout result.

## Side questions

- (a) Coverage of the current 80% range per engine, by slice and by step.
- (b) Noise of the 5-window backtest: spread of its coverage and directional figures against the binomial expectation, month-to-month flip rate of `beats_no_change`, correlation with the next outcome, and the same for more windows; cost per window.
- (c) Gate: how often the engine it picks has the lower realised error (path MAPE) against 50% and against always using one engine; interval by date bootstrap.
- (d) Coverage of nested 50/80/95 ranges of the recommended method, with intervals.
(a) to (c) describe the current system and are computed for development during research and once for the holdout in the final script.

## Known limits, stated up front

- Survivorship: the asset list was chosen in 2026, so it leans to assets that did well. This inflates upward drift and flatters any centre that leans up.
- The current engines were tuned in October 2026 with data that overlaps the holdout, which favours them, if anyone.
- Overlapping 30-row targets with origins about 21 rows apart are dependent; the block bootstrap covers this, row counts do not.

## Amendment log

1. Before any score was computed: the machine is shared and heavily loaded (one imported analog request took 0.7 s, its backtest 2 to 4.6 s), so the current engines run through a numpy replica (`current.py`) instead of the import. `verify_current.py` compares it with the imported production code on random development origins: prices agree to 1e-14 in log terms and every rounded backtest figure is identical (36 of 36). The verification is repeated on holdout origins after the holdout run.
2. Before any score was computed: the gate uses the default thresholds from `backend/config.py` (3 windows, 0.45 direction, 1.0 MAPE ratio) as constants, so no settings or environment file is loaded.
3. Freeze, after development and before any holdout file was opened by scoring code. About 110 range variants and 20 centres were scored on development data (`dev1.py` to `dev8.py`). Best cross-fitted interval score: 3.7348 (true range + 5-year history + after-a-fall regression). The simplest method within 0.5% of it (limit 3.7535) that needs no neighbours, no longer download and no highs/lows is the primary finalist:
   - Primary: no-change centre; sigma = recent^0.60 * long^0.40 * exp(-0.5 * clip(drift/long, -0.6, 0.6)) with recent = EWMA(0.94) of |log return|, long = window mean of |log return|, drift = EWMA(0.94) of log return, the last factor for stocks/ETFs only; one set of multipliers for all assets. Cross-fitted score 3.7457, 2.6% better than the analog engine.
   - Alternate 1: the same range around the current damped trend centre.
   - Alternate 2: the best-scoring development model, to show what the extra data and complexity would buy.
   - The three multipliers are weighted quantiles that give every step the weight it has in the declared coverage metric (average over days 1..h, averaged over the three horizons). An unweighted fit put too much weight on late steps (1.38 instead of 1.34 at 80%). Seen in the rehearsal on development data only.
   - Rehearsal on development rows showed that the current default engines already cover 79.9% overall and 80.9% in stress there, so gate R2 is close to a coin toss if that repeats. The gate is left as declared.
4. The holdout run is `current.py`, `build.py`, `feat4.py`, `final.py hold` and `gate_study.py hold`, started once after this entry.

---

# Added after the holdout was scored

Everything above this line is the protocol as it stood when the holdout run started, byte for byte (sha256 `1a2b5d2fb12b543eaaa247e0d79ab20f3519d28158e787bed4ea147793cf2df1` with Unix line endings). `frozen.json` is the file it names (sha256 `34843edae6753da9db7a96c9ba1b39ee3140f833ceb537340a4337d5708faecc`). Everything below came later and changed no decision.

**What supports the order of events.** Neither file was committed before the holdout was scored. The order rests on file times of 2026-12-22 (constants frozen 12:54, protocol last edited 13:02, holdout results written 13:13 to 13:15) and on a file of hashes made in between. A reader has to take that on trust.

**What the names above refer to.** `current.py`, `final.py`, `dev1.py` to `dev8.py` and the other scripts were working files. They are not published. The code in this folder is a clean rewrite that imports the shipped engine. It gives the same score, to the last published digit, for every one of the 10,191 forecasts.

**Corrections**

- Forty assets were set aside for development, but only 39 contributed: PLTR had too little history before 2022.
- "Current engine" means the engines of version 0.5 (commit f45597f). Version 0.6 replaced them.
- The primary finalist is the range that ships. Alternate 1 scored 0.46% worse than it on H1 (ratio 1.0046, 0.9968 to 1.0122) and alternate 2 scored 0.17% better (0.9983, 0.9929 to 1.0032). Neither difference stands out from noise. The alternates are not in the published code.

**Measures that the protocol did not name.** Read them as description, not as tests that could have failed.

- The hold rate split by what happened next: 30 days that turned out calmer, about as wild, or wilder than before. "Wilder" means that the daily moves of the next 30 trading days were more than 1.25 times those of the last 60. The holdout script printed this split. The version against the whole price window was added in the check.
- The same midpoint and range from periods picked by lot, on the holdout. During development this comparison was made with equal weights and other scaling. Here the periods picked by lot get the weights of the similar ones, and nothing else changes.
- The miss of the midpoints in percent of the price, and the share of forecasts whose midpoint gave no direction.
- The quality gate that version 0.6 ships, next to the one it replaced.
- The range around the similar-periods midpoint, which is what an `ml` request returns: 79.1% of days inside the 80% range, and an interval score 1.4% worse than around the last price.
