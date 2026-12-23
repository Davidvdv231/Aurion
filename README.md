# Aurion

> Market forecasting that tells you when it doesn't know.

[![CI](https://github.com/Davidvdv231/Aurion/actions/workflows/ci.yml/badge.svg)](https://github.com/Davidvdv231/Aurion/actions/workflows/ci.yml)
![Python 3.12](https://img.shields.io/badge/python-3.12-blue)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

Aurion shows how far the price of a share or a coin could move in the next 7 to 45 days, and how often a range like that held in the past. It does not say which way the price will go: nothing we tested could tell.

Each forecast is a range built to hold 8 times in 10, with its own record next to it. When Aurion cannot test the range, uses old prices, or gives you something other than what you asked for, it says so.

![The forecast for Apple on a desktop, light theme](docs/screenshots/forecast-light.png)

It consists of a FastAPI backend, a web app without a build step, and an Expo app for phones. All three share one contract.

## What it does

- **Markets**: trending shares and the largest coins (without those tied to a currency), each with its last 60 days, its range for the next 30 days and how often such a range held. Your watchlist stays on your device.
- **Forecast**: the range as a sentence and a figure, its record, what set its width, every past test, and the prices behind it. In the asset's own currency or in one of seven others.
- **Past tests**: every forecast Aurion would have made on this asset over the past two years, as a map or a relief you can turn. Misses stand out, and you can see that they come together.
- **Similar periods**: the stretches of the asset's own past that look most like now, and what followed. As history. In tests they did not point the right way more often than chance.
- **How it works**: the method, the study behind it, and what it cannot do.

| Every past test, in relief | A market list that leads with the uncertainty |
| --- | --- |
| ![Past tests of Bitcoin as a relief, dark theme](docs/screenshots/past-tests-dark.png) | ![The market list, light theme](docs/screenshots/market-light.png) |

| Markets on a phone | A forecast on a phone |
| --- | --- |
| ![The phone app, list of markets](docs/screenshots/mobile-markets.png) | ![The phone app, a forecast in the dark theme](docs/screenshots/mobile-forecast.png) |

The web screenshots show prices from Yahoo Finance on 23 December 2026, before the market opened. The phone screenshots show invented prices from the test data.

## How good is it?

We tested the method on 48 shares, funds and coins, on 2,831 past days from 2022 to 2026 that were not used to choose it, with forecasts of 7, 14 and 30 days from each. The study, its code and its results are in [research/2026-12-range-study](research/2026-12-range-study/README.md).

| Question | Answer |
| --- | --- |
| Does the 80% range hold 80% of the time? | It held on 79.7% of days (95% interval 77.2 to 82.0%). For 30 days ahead it was 78.4%, and on the last of those days alone 77.1%. |
| Is it better than what it replaced? | Its score is 3.6% better than that of the two old engines, and 1.9% better than the last price give or take 60-day volatility. |
| When does it fail? | When markets turn. If the next 30 trading days were more than a quarter wilder than the last 60, the range held on 66% of days. |
| Can it tell the direction? | No. Similar periods missed by 2.1% more than the last price and pointed the right way about half of the time. |

The assets were chosen in 2026, so they lean to those that survived, and the real record may be worse.

## How a forecast is made

```mermaid
flowchart LR
    Client["Web app / phone app"] --> Limits["Validation and rate limits"]
    Limits --> Prices["Daily closes<br/>memory, Redis, then Yahoo"]
    Prices --> Range["Range from volatility"]
    Range --> Tests["The same range on every past day"]
    Prices --> Similar["Similar periods"]
    Similar --> Checks{"Asked for, and<br/>passes three checks?"}
    Checks -- yes --> Middle["Middle: similar periods"]
    Checks -- no --> Last["Middle: last price<br/>and why, if you asked"]
    Tests --> Answer["Range, record, reasons"]
    Middle --> Answer
    Last --> Answer
```

1. **Width.** The typical daily move, 60% from recent days and 40% from the whole period, a little more for shares after a fall. After `n` days the range is `sqrt(n)` times as wide.
2. **Middle.** The last price. With `"engine": "ml"` it is what followed similar periods, if that passes the checks below.
3. **Record.** The same range is drawn from every past day with enough history before it and compared with what happened: about 330 tests for 30 days ahead. They overlap, so the answer also says how many fit side by side.

The default engine is called `stat` and the one with similar periods `ml`. The names are older than the method and stay, so that existing requests keep working.

### When you get something else than you asked for

`degraded` is `true` only when you asked for `ml` and got the last price as the middle. `engine_used` is then `stat_fallback`, and the range is as wide as it would have been.

| Condition | `degradation_code` |
| --- | --- |
| Fewer than 3 separate past periods to test similar periods on | `model_validation_insufficient` |
| Similar periods pointed the right way on less than 45% of test days | `model_quality_insufficient` |
| Similar periods missed by more than the last price did on this asset | `model_baseline_underperforming` |
| Comparing similar periods took longer than `BLOCKING_TASK_TIMEOUT_SECONDS` | `ml_engine_timeout` |
| Comparing similar periods failed | `ml_engine_unavailable` |

Passing the checks is no promise. In the study, similar periods missed by 3.8% more than the last price where they passed, and by 1.8% more where they did not. That is why they are not the default.

Two more fields tell you what to make of an answer:

- `evaluation.range_verdict`: `as_intended`, `too_narrow`, `too_wide`, or `untested` when there is too little history. The first means that luck can explain the difference from 80%, not that there is none.
- `source.data_quality`: `clean`, `patched` or `degraded`, with the reasons in `data_warnings`, and `stale` when the last price is old.

## API

| Endpoint | Purpose |
| --- | --- |
| `POST /api/predict` | A forecast for one asset, with its record, reasons and prices |
| `GET /api/quotes?symbols=stock:AAPL,crypto:BTC-USD&horizon=30` | Last price, last 60 closes, range and record for up to 12 assets. One unknown symbol does not fail the others |
| `GET /api/range-history?symbol=AAPL&asset_type=stock&horizon=30` | Every past test of the range on one asset |
| `GET /api/tickers?query=app&asset_type=stock` | Search in the built-in list |
| `GET /api/top-assets?asset_type=crypto&limit=10` | Trending shares or the largest coins, kept for 15 minutes |
| `GET /api/health`, `GET /api/health/ready` | Is the process alive, and can it take requests? |
| `GET /api/metrics`, `/api/metrics/prometheus`, `/api/validation-summary` | For operators. Need `METRICS_TOKEN` in production |

Outside production, `/docs` shows the full schema. [backend/models.py](backend/models.py) is the source of truth, and [tests/fixtures/api](tests/fixtures/api) holds one complete answer for each case.

### Request

| Field | Values | Default |
| --- | --- | --- |
| `symbol` | A Yahoo ticker such as `AAPL`, `ASML.AS` or `BTC-USD` | required |
| `asset_type` | `stock` or `crypto` | `stock` |
| `horizon` | 7 to 45: trading days for shares, calendar days for coins | `30` |
| `engine` | `stat` (last price) or `ml` (similar periods) | `stat` |
| `display_currency` | `USD`, `EUR`, `GBP`, `JPY`, `CHF`, `CAD`, `AUD`, or `NATIVE` for the asset's own | `USD` |

### Answer

Shortened: an invented share from the test data, asked for with `"engine": "ml"`.

```json
{
  "symbol": "XWLD",
  "name": "Example Wild Holdings",
  "currency": "USD",
  "horizon_days": 30,
  "engine_requested": "ml",
  "engine_used": "stat_fallback",
  "degraded": true,
  "degradation_code": "model_baseline_underperforming",
  "degradation_message": "On this asset's past, the similar-periods midpoint missed by more than the last price did, so the midpoint is the last price.",
  "summary": {
    "expected_price": 116.48,
    "range_low": 96.1461601603842,
    "range_high": 141.1142200309145,
    "range_low_pct": -17.46,
    "range_high_pct": 21.15
  },
  "evaluation": {
    "range_level": 0.8,
    "range_held": 0.8111,
    "range_held_last_day": 0.8006,
    "range_verdict": "as_intended",
    "validation_windows": 331,
    "independent_windows": 12,
    "mape": 6.08,
    "directional_accuracy": null,
    "beats_no_change": null
  },
  "checks": [
    {"code": "validation_windows", "value": 10.0, "threshold": 3.0, "passed": true},
    {"code": "directional_accuracy", "value": 0.5142, "threshold": 0.45, "passed": true},
    {"code": "error_vs_no_change", "value": 1.0326, "threshold": 1.0, "passed": false}
  ],
  "forecast": [
    {
      "date": "2027-02-04", "predicted": 116.48,
      "lower_50": 105.82582263078116, "upper_50": 128.20680305350774,
      "lower": 96.1461601603842, "upper": 141.1142200309145,
      "lower_95": 82.72644100875672, "upper_95": 164.00548886859343
    }
  ]
}
```

`range_held` counts every day of every test. `range_held_last_day` counts only the last day, the one that `summary` is about. `directional_accuracy` and `beats_no_change` are `null` when the middle is the last price: that picks no direction, and it is the forecast it would be compared with. The full answer also holds `history`, `stats`, `comparison`, `conditions`, `explanation`, `source` and a disclaimer.

### Errors

Every error under `/api/` looks like `{"error": {"code": "...", "message": "...", "retryable": false, "provider": null, "details": null}}`. `details` holds more where there is more to say.

| Status | Codes |
| --- | --- |
| 400 | `insufficient_history`, `no_recent_prices` (it has stopped trading), `wrong_asset_type` (the right one is in `details.asset_type`) |
| 403, 404 | `forbidden` (metrics token), `not_found` (no such symbol), `endpoint_not_found` |
| 405, 413, 422 | `method_not_allowed`, `payload_too_large`, `invalid_request` |
| 429 | `rate_limited`, with a `Retry-After` header |
| 502, 503, 504 | `provider_unavailable`, `invalid_market_data`, `rate_limit_backend_unavailable`, `market_data_timeout`, `forecast_timeout`, `top_assets_timeout` |

## Quick start

With Docker, which includes Redis:

```bash
git clone https://github.com/Davidvdv231/Aurion.git
cd Aurion
cp .env.example .env
docker compose -f infra/docker-compose.yml up --build
```

Without Docker, with Python 3.12 and from the root of the repository:

```bash
python -m venv .venv
# Activate: source .venv/bin/activate (Windows: .venv\Scripts\Activate.ps1)
python -m pip install --require-hashes -r requirements-dev.lock
# Aurion checks client addresses itself, so Uvicorn must not rewrite them
python -m uvicorn backend.app:create_app --factory --reload --no-proxy-headers
```

The web app is then at http://localhost:8000. Ask for a forecast directly:

```bash
curl -X POST http://localhost:8000/api/predict \
  -H "Content-Type: application/json" \
  -d '{"symbol": "ASML.AS", "horizon": 14, "display_currency": "NATIVE"}'
```

For the phone app see [mobile/README.md](mobile/README.md). It needs `EXPO_PUBLIC_API_BASE_URL`, the address of the backend.

## Testing

Nothing in the tests uses the network: prices are invented or stubbed.

```bash
# Backend
python -m ruff check backend tests
python -m ruff format --check backend tests
python -m mypy backend
python -m pytest tests --ignore=tests/test_frontend_smoke.py --ignore=tests/test_mobile_web_smoke.py -q

# Web: modules, then the real app in a browser
node --test tests/web/*.test.mjs
python -m playwright install --with-deps chromium
python -m pytest tests/test_frontend_smoke.py -q

# Phone: types, modules, then the web export in a browser
npm --prefix mobile ci
npm --prefix mobile run typecheck
npm --prefix mobile test
(cd mobile && EXPO_PUBLIC_API_BASE_URL=http://api.aurion.test npx expo export --platform web --output-dir ../build/mobile-web)
MOBILE_WEB_EXPORT_DIR=build/mobile-web python -m pytest tests/test_mobile_web_smoke.py -q
```

CI runs all of this, checks that the lockfiles match, and audits the dependencies. Python packages are locked with hashes: edit `backend/requirements.txt` or `requirements-dev.txt` and run `make lock`.

## How it is built

| Part | Where | Notes |
| --- | --- | --- |
| Range | [backend/services/range_forecast.py](backend/services/range_forecast.py) | The width and its past tests |
| Similar periods | [backend/ml](backend/ml) | Nearest neighbours on the asset's own past |
| Checks and verdicts | [backend/services/assessment.py](backend/services/assessment.py) | What passes, and what a record is worth |
| One forecast from start to end | [backend/services/prediction.py](backend/services/prediction.py) | Prices, engines, fallback, currency, answer |
| Prices | [backend/services/market_data.py](backend/services/market_data.py) | Cleaning, last finished session, pence. Yahoo only through `yahoo.py` |
| Web app | [frontend/js](frontend/js) | Plain JavaScript modules, loaded as the page needs them |
| Phone app | [mobile/src](mobile/src) | Expo 58, React Native 0.88 |
| Colours, type, spacing, motion | [design/tokens.json](design/tokens.json) | `scripts/build_tokens.py` writes them for both apps |

What we chose, and what it costs:

- **The last price as the middle.** It says nothing about direction, which can disappoint. Every alternative we tried missed by more.
- **No build step for the web app.** Nothing to install or compile. In return the browser fetches about 60 small files, so put HTTP/2 and compression in front of it.
- **Figures drawn by our own code.** 76 kB instead of a chart library of 208 kB, and text, keyboard and print are under our control. We have to maintain it.
- **Production refuses rather than guesses.** Without Redis the replicas cannot count requests together, so limited endpoints answer 503. In development each process counts for itself.
- **Requests for the same thing share the work.** Eight people asking for one symbol cost one download and one calculation.
- **Nothing is stored about anyone.** No accounts and no database. Watchlists and saved forecasts live on the device.

More: [design and architecture](docs/superpowers/specs/2026-12-22-aurion-transformation-design.md), [running it](docs/OPERATIONS.md) with measurements, [the engineering audit](docs/ENGINEERING_AUDIT.md) as a record of version 0.5.

## Limits

- **The range is about usual times.** News, results and crashes are not in it, and misses come together.
- **Two years of prices**, a year and a half for coins. For 30 days ahead only about 12 past tests fit side by side, so the record of one asset is rough.
- **Yahoo Finance is not a professional feed.** Prices are daily, can have gaps and can change afterwards. Check their terms before you offer Aurion to others.
- **Not tested on real phones, in Safari or Firefox, or with a screen reader by someone who uses one.** The browser tests run in Chromium, and the phone app is tested as a web export.
- **Known advisories in the Expo toolchain** (none critical) have no fix that keeps the current version.
- **Not financial advice.**

## License

MIT
