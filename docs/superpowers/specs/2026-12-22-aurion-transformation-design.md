# Aurion transformation: design and architecture

Date: 22 December 2026. Status: being built. The request asked to go on to implementation instead of stopping at a plan.

## Why

Aurion shows where a price could go. Its value is telling people how far to trust that. The audit found three
things that decide this design:

1. **Prices could be wrong.** Concurrent requests received each other's prices, London shares were shown 100 times too
   high, and a failed lookup could return another company. Fixed first, in the commits before this document.
2. **The midpoint had no skill.** On 2,831 past days from 2022 to 2026 (48 assets, three forecasts each), the look-alike model
   missed by 2.1% more than holding the last price flat. It pointed the right way about half of the time.
3. **The range can be made better and simpler.** A volatility range fitted on data before 2022 scored 3.6% better than
   the app's default engines on data it had never seen, takes 4 ms instead of 1.2 s, and held on 79.7% of days against a
   design target of 80%.

So the product answers a different question than before. Not "where will it go", but **"how far could it move, and how
often has that range held?"**

## What changes for the reader

- The headline is a range and a date: "Between $318 and $368 by 5 February".
- Next to it stands the record: how often such ranges held on this asset.
- The midpoint is the last price. Aurion says why: nothing tested predicts direction better.
- Look-alike periods stay, as history to explore. They no longer set the range. Aurion says that in tests they did no
  better than periods picked at random.
- "Strongly Bullish" and "High confidence" are gone. The evidence does not support them.

## Forecasting

Two engines keep their names in the API, so existing requests still work.

| Request | Midpoint | Range | Default |
| --- | --- | --- | --- |
| `stat` | Last price | Volatility range | Yes, for stocks and crypto |
| `ml` | Look-alike periods, shrunk toward the last price | The same volatility range around that midpoint | No |

The volatility of one day, `sigma`, blends the recent typical move (decay 0.94, weight 0.6) with the typical move over the
whole window (weight 0.4). For stocks a recent fall widens it. The range after `n` days is `sigma * sqrt(n)` times 0.67,
1.34 or 2.39 for the 50, 80 and 95% ranges. All constants were fitted on 2015 to 2021 and frozen before 2022 to 2026 was
scored. Full protocol, code and results: `research/2026-12-range-study/`.

The backtest scores the range from **every** past day with enough history (about 330 for a 30-day forecast), not five
windows. Five windows put an error of 12 points on the published hold rate. The response also states how many of those
windows fit side by side, because neighbouring ones overlap.

An `ml` request still passes the quality gate and falls back to `stat` with an explicit code. The study showed that
passing it says little: where it let similar periods through they missed by 3.8% more than the last price, and where it
refused by 1.8% more. That is why `ml` is no longer the default.

### Verdict on the range

`evaluation.range_verdict` compares the hold rate with 80%. The tolerance is `sqrt(0.8 * 0.2 / independent_windows)`:
about 12 points at 30 days, 6 points at 7 days. Below it the range was `too_narrow`, above it `too_wide`, else
`as_intended`. Without a backtest it is `untested`.

## API contract (0.6)

`backend/models.py` is the source of truth. `tests/fixtures/api/*.json` holds one real response per case, validated by a
test, and both clients test against those files.

`POST /api/predict`

- Added: `name`, `exchange`, `conditions`, `comparison[]`, `checks[]`; `source.as_of`, `source.quoted_as`; the 50 and 95%
  range per day; `evaluation.range_held`, `range_held_last_day`, `range_held_50`, `range_held_95`, `range_verdict`,
  `independent_windows`;
  `explanation.drivers` (what set the width) and `explanation.similar` (look-alike periods with their paths).
- Changed: `history` is everything the forecast used (about two years). `summary` holds the range on the last day.
- Removed: `summary.trend`, `summary.signal`, `summary.confidence_tier`, `stats.daily_trend_pct`. They stated a direction
  or a confidence that the tests do not support.
- Degradation codes keep their names and meaning.

`GET /api/quotes?symbols=stock:AAPL,crypto:BTC-USD&horizon=30` (new, at most 12): last close, change, a small price line,
conditions, and the range with its record (`range.held` over all days, `range.held_last_day` for the day it is about). One
failed symbol does not fail the rest. Own rate limit, counted per asset.

`GET /api/range-history?symbol=AAPL&asset_type=stock&horizon=30` (new): every past test of the range. `moves[i][n]` is the
move `n + 1` days after `origins[i]`, where 100 is the edge of the range. Feeds the "Every past test" view.

## Backend structure

| Module | Responsibility |
| --- | --- |
| `services/yahoo.py`, `market_data.py`, `market_series.py`, `quote_units.py`, `trading_calendar.py` | Prices: provider, lookup, storage, units, sessions (done) |
| `services/range_forecast.py` | Volatility range and its backtest. Pure numpy |
| `ml/` | Look-alike periods. Features once per series, not once per test window |
| `services/assessment.py` | Evaluation, quality gate, checks, comparison, verdict. Pure |
| `services/explanation.py` | Feature labels and the narrative. Pure |
| `services/currency_view.py` | A converted copy of a forecast. Pure |
| `services/prediction.py` | Orchestration only: fetch, forecast, compare, convert, log |
| `services/quotes.py` | The quotes and range-history responses |

Identical requests that arrive together share one computation (`SingleFlight`). Provider calls and calculations get
separate thread pools, so a hanging download no longer blocks symbols that are already cached.

## Visual identity: "Plate"

Three directions were built with real data and compared: a map-like synoptic chart, a photographic plate and a nautical
sounding chart. **Plate** was chosen. The others leaned on borrowed decoration (map colours, a spreadsheet of numbers);
Plate has one idea that is the forecast itself:

> Every forecast day holds the same amount of ink. Close to today it is a short, dark bar. Further out it spreads and
> thins.

- **Symbol:** a measured line, then bars of equal ink that grow taller and thinner.
- **Chart:** the past is one sharp line. Each forecast day is a column whose tone is the probability at that price.
- **Range edge:** drawn as a dashed line whose drawn share equals the hold rate.
- **Colour:** silver greys, light and dark being exact negatives. Two inks with fixed meaning: magenta only where a
  forecast was wrong, blue only for what the reader picked. Rising is never green, falling is never red.
- **Type:** Averia Serif Libre (an average of hundreds of typefaces) for estimates, Overpass for everything measured and
  for the interface.
- **Shape:** 3 px corners, one rule weight, no cards, no shadows except on layers that float.
- **Copy:** plain sentences. "Ended inside in 79 of 100 tests", not "79% calibration".

Tokens live in `design/tokens.json`. `scripts/build_tokens.py` writes `frontend/css/tokens.css` and
`mobile/src/theme/tokens.ts`; a test fails when they are out of step.

## Web

Plain ES modules, no build step. Chart.js (208 kB) is replaced by an SVG chart written for this figure.

Views (hash routes, so links and Back work):

- `#/` **Market.** Search, watchlist and suggested assets as rows: price, small line, range, record. Sorted by how much
  they move, never by predicted gain.
- `#/stock/AAPL?days=30` **Asset.** Statement, record, plate, what sets the width, every past test (flat and 3D),
  look-alike periods, midpoint comparison, table, sources.

States: first load, empty, updating, offline with a saved copy, stale, repaired data, fallback, not found, too little
history, rate limited (with a countdown), provider down, unreadable answer, chart failure.

### Motion

One idea: ink spreading. On a new forecast the past line is there at once, then the columns develop from today outward in
700 ms. Changing days ahead morphs the columns. Nothing blocks reading: numbers are in place before the ink moves.
Reduced motion shows the end state.

### Opening

First visit only, skippable, under eight seconds, while the app loads behind it. It replays 19 February 2020 with the
engine Aurion ships: the range it would have drawn for the S&P 500 fund, and the price leaving it within days. It ends
with "A range can be wrong. Aurion shows how often." A real forecast that failed is the strongest honest introduction.

### 3D: every past test

The one thing in Aurion with three real dimensions: when a forecast was made, how many days ahead, and how far the price
moved. The relief shows about 330 past forecasts at once. A clear sheet lies at the edge of the range, and misses break
through it in magenta. It shows what a hold rate hides: misses come together.

Raw WebGL2, loaded on request, no library. The flat view of the same data is the default and the fallback, and a table
sits beneath it. No 3D elsewhere.

## Mobile

Same contract, tokens, words and figure, in native patterns: native stack headers, bottom tabs, sheets, pull to refresh,
haptics, share. No invented prices at runtime: the demo generator leaves the bundle, and saved forecasts are shown with
their date. Details: `mobile/README.md`.

## Limits stated in the product

- Past prices only. No news, earnings dates or fundamentals.
- The asset list in the study was chosen in 2026, so it leans to survivors.
- When the next 30 trading days were more than a quarter wilder than the last 60, the range held on 66% of days, not 80%.

## Not doing

Accounts, alerts, portfolio tracking, intraday prices, paid data, a framework migration, and any deployment.
