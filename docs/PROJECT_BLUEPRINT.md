# Aurion Project Blueprint

A short map of the project. The reasons behind it are in [the design document](superpowers/specs/2026-12-22-aurion-transformation-design.md), and how to run it is in [OPERATIONS.md](OPERATIONS.md).

## Current State

Aurion is a portfolio MVP with one prediction contract shared by the backend, the web app and the phone app:

- a FastAPI backend that answers with a range, its record on past days and the reasons for its width
- a web app without a build step for the whole experience: markets, forecasts, every past test, and how it works
- an Expo app for phones with markets, forecasts, a watchlist and saved answers for when there is no connection
- a study that shows what the forecast can and cannot do, in `research/2026-12-range-study`

Aurion never makes up a price. When it cannot do what was asked, it says so and says why.

There is no trained model that is stored, no model registry and no artifact storage. Everything is calculated from recent prices when it is asked for.

## Architecture

### Backend

- `backend/routes/api.py`: predictions, quotes for market rows, past tests of the range, search, top assets, health and metrics.
- `backend/services/range_forecast.py`: the range and its tests on past days.
- `backend/ml/`: similar periods.
- `backend/services/assessment.py`: the checks on similar periods and the verdict on the range.
- `backend/services/prediction.py`: one forecast from start to end. `currency_view.py` converts it.
- `backend/services/market_data.py` and `yahoo.py`: prices, cleaned and cut off at the last finished session.
- `backend/services/cache.py`, `single_flight.py`, `rate_limit.py`: what is kept, what is shared and what is refused.
- `backend/middleware.py` and `response_policy.py`: request ids, body limits and response headers.

### Web

- `frontend/js/main.js` and `router.js`: which view is open. `frontend/js/views/` holds the views.
- `frontend/js/contract.js`: refuses an answer that breaks the contract. `words.js` and `format.js` hold every sentence and number.
- `frontend/js/figures/`: the figures. `past-tests/`: the map and the relief. `opening/`: the introduction.
- `frontend/sw.js`: the copy for offline use. Saved forecasts are dated.

### Phone

- `mobile/src/`: see [mobile/README.md](../mobile/README.md). The same words, rounding and figures as the web app, held together by tests.
- A release build needs `EXPO_PUBLIC_API_BASE_URL`.

### Design

- `design/tokens.json` is the source of colours, type, spacing and motion. `scripts/build_tokens.py` writes them for both apps.

## Constraints

- Prices come from Yahoo through `yfinance`: good enough for an MVP, not a professional feed.
- Similar periods are nearest neighbours on one asset's own past. They did not beat the last price and are not the default.
- There are no accounts and no database.

## Next

1. Test on real phones, in Safari and Firefox, and with people who use a screen reader.
2. Run the Docker image and the Kubernetes files in a real environment.
3. Score live forecasts as their dates pass, so that the record no longer rests on the past alone.
4. A price feed with terms that allow a public service, if Aurion is ever offered to others.
