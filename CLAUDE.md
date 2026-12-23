# Aurion

FastAPI forecasting backend (`backend/`) that also serves a no-build PWA (`frontend/`), plus an Expo client (`mobile/`). `README.md` covers architecture and the API; this file covers what to know before changing code.

## Commands

Run everything from the repo root: the code imports the `backend` package. CI and Docker use Python 3.12. In cloud sessions `.claude/hooks/session-start.sh` creates `.venv`, installs all dependencies and puts the venv on `PATH`. It runs in the background and takes about a minute on a fresh container, so early commands can fail with a missing module. `.tmp/session-setup.status` appears when it finishes and holds its exit code (0 means ready); if it isn't 0, the reason is in `.tmp/session-setup.log`.

Hooks in `.claude/settings.json` also run in every session: edited Python files under `backend/` and `tests/` are fixed and formatted with ruff, and any lint error ruff can't fix is reported back. When a turn ends with uncommitted changes, the fast checks for what changed run: mypy and the backend tests for `backend/`, the backend tests for `tests/`, and the mobile typecheck for `mobile/`. A failure sends you back once to fix it or explain it.

Real `.env` files are off limits: the file tools can't read them, and shell commands that name one (`cat .env`, `source .env.production`, `cp .env.example .env`) are refused. `.env.example` is fine. If a task needs a real `.env`, ask the user. The app and tests still load `.env` themselves when one exists.

These mirror `.github/workflows/ci.yml`, which also checks that `make lock` changes nothing. All of them must pass:

```bash
python -m ruff check backend tests
python -m ruff format --check backend tests
python -m mypy backend
python -m pytest tests --ignore=tests/test_frontend_smoke.py --ignore=tests/test_mobile_web_smoke.py -q
node --test tests/web/*.test.mjs                    # web modules, no install needed
python -m pytest tests/test_frontend_smoke.py -q    # Playwright, starts its own server
(cd mobile && npm run typecheck && npm test && npm audit --audit-level=critical)
python -m pip_audit -r backend/requirements.lock --require-hashes --disable-pip
python -m pip_audit -r requirements-dev.lock --require-hashes --disable-pip
```

The mobile smoke test needs a fresh Expo web export of the current code. Without `MOBILE_WEB_EXPORT_DIR` it skips:

```bash
(cd mobile && EXPO_PUBLIC_API_BASE_URL=http://api.aurion.test npx expo export --platform web --output-dir ../build/mobile-web)
MOBILE_WEB_EXPORT_DIR=build/mobile-web python -m pytest tests/test_mobile_web_smoke.py -q
```

Run the app with `python -m uvicorn backend.app:create_app --factory --reload --no-proxy-headers`. It serves the PWA at http://localhost:8000. Keep `--no-proxy-headers`: Aurion parses the trusted proxy chain itself.

## The prediction contract

The backend, the web client and the mobile client share one `/api/predict` response shape. A change to a field, an enum value or a degradation code has to land in all of these in the same change:

- `backend/models.py`: the Pydantic models are the source of truth (`EngineUsed`, `degradation_code`, ...).
- `backend/services/prediction.py`: where engines are chosen and degradation codes are emitted.
- `frontend/js/contract.js`: `normalizePredictResponse()` checks the raw payload and refuses one that breaks the contract.
- `mobile/src/api/types.ts` and `validate.ts`: the TypeScript mirror and the same checks.
- `tests/fixtures/api/*.json`: one real answer per case, read by the tests of all three. Rebuild them with `python tests/build_api_fixtures.py`.
- `frontend/js/words.js` and `mobile/src/utils/words.ts`: the sentences about a forecast. The mobile tests fail when the two differ.
- `README.md`: the degradation table and example responses document the codes publicly.

## Conventions

- Python dependencies are locked with hashes. Edit `backend/requirements.txt` or `requirements-dev.txt`, then run `make lock`; never edit the `.lock` files by hand. CI fails if the lockfiles are stale.
- Tests never touch the network. Patch `backend.services.market_data.fetch_daily_bars` as `tests/test_market_data.py` does, and keep the suite passing offline.
- Read Yahoo only through `backend/services/yahoo.py`. `yf.download` keeps results in module-level state, so concurrent requests can receive each other's prices.
- New settings: read them in `backend/config.py`, document them in `.env.example`, and add the name to `APP_ENV_VARS` in `tests/conftest.py` so every test starts from a clean environment. `backend/config.py` also loads a repo-root `.env` if one exists.
- The service worker in `frontend/sw.js` fetches network-first and refreshes its cache on every fetch, so ordinary frontend changes need no cache bump. Bump `CACHE_VERSION` only when you remove or rename a file in `ASSETS`, so offline caches drop the old copy.
- The frontend is plain JavaScript with no build step or `package.json`. Don't add a bundler or framework unless asked.
- Ruff uses line length 100 with rules E, F, I and B. Mypy checks `backend/` only.

## Ask before running

- `scripts/generate_backtest.py` downloads live market data, so its output changes with the market. It prints to the screen and writes a file only with `--output`. Only regenerate it when the task is about backtests.
- `make smoke-test` needs a running server, and `scripts/docker_smoke.sh` needs Docker.
