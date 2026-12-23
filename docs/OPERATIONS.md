# Development and operations

Run all Python commands from the repository root. Use Python 3.12 and install the hash-locked `requirements-dev.lock` (`python -m pip install --require-hashes -r requirements-dev.lock`) for local testing. A virtual environment moved from another machine or Python installation must be recreated; do not repair it by editing its interpreter path. Copy `.env.example` to `.env` for Compose; keep real credentials out of Git.

## Request and data contracts

- GET compatibility and POST prediction requests share symbol/currency validation. Invalid input returns the `invalid_request` envelope with HTTP 422. Error details omit raw body values and list at most 20 issues. A request body may be 16 kB; more gives 413 `payload_too_large`.
- Every error under `/api/` uses the envelope `{"error": {...}}`, including the framework's own: 404 `endpoint_not_found` for an address without an endpoint and 405 `method_not_allowed` with an `Allow` header. `not_found` keeps meaning "no such symbol". Other paths answer with a short line of text.
- Prediction quotas apply per engine and client. `RATE_LIMIT_MAX_REQUESTS_PREDICT` takes precedence over legacy `RATE_LIMIT_MAX_REQUESTS_STAT`. Ticker search and both top-assets aliases share the search quota. Market rows (`/api/quotes`) and past tests (`/api/range-history`) share `RATE_LIMIT_MAX_ASSETS_QUOTES`, which counts assets and not requests: a request for 12 rows uses 12. Set it to at least 12, or 0 to switch it off. 429 responses include a conservative `Retry-After` equal to the configured window.
- A coin asked for as a stock, or a share as crypto, gives 400 `wrong_asset_type` with the right type in `details.asset_type`. Forecasting it anyway would use the wrong calendar.
- Requests for the same thing at the same moment share one download and one calculation. When a client disconnects, its work stops unless another request is waiting for it. Python cannot interrupt a thread, so a download that has started runs until its own time limit; until then, new requests for that asset join it instead of starting another. One exception: a forecast does not wait for the download of a market row, which may still be in the queue, and starts its own.
- Three of the `EXECUTOR_MAX_WORKERS` download threads are never used for market rows or past tests, so a forecast finds a thread while many rows are being loaded. The rows wait for each other instead.
- A request waits at most `BLOCKING_TASK_TIMEOUT_SECONDS` for market data (504 `market_data_timeout`) and for each calculation (504 `forecast_timeout`). When comparing similar periods takes too long, the range is still served: without them, and with `ml_engine_timeout` when the ML engine was asked for.
- A failed exchange rate keeps all prices in the native currency and adds a visible warning. The failure is remembered for 60 seconds. Absolute evaluation errors (MAE/RMSE) are converted with prices; percentages are not.
- API prices retain floating-point precision; clients format for display. Non-positive, infinite and duplicate market observations are removed and mark the data `degraded`; days without a close are dropped and mark it at least `patched`. Both are reported in `data_warnings`, in sentences that clients show as they are. When the newest finished session is the one without a close, the sentence starts with `Yahoo has no closing price for`; clients rely on that start. Malformed history caches trigger a provider refetch.
- Suggested coins come from CoinGecko's hundred largest, limited to those in `backend/coin_symbols.py`. That table names the Yahoo symbol of each coin, because Yahoo adds a number when two coins share a code (`UNI7083-USD`). A new coin has to be added there by hand, after comparing its price with CoinGecko's. Coins tied to a currency are left out; search still finds Tether, USDC and Dai.
- The cache in the process is read first. Redis is used for misses and shared writes; cache reads do not extend the original TTL. The process cache stops growing at `MEMORY_CACHE_MAX_MB` or `MEMORY_CACHE_MAX_ITEMS`, whichever comes first, and drops what was used longest ago.

## Production configuration

1. Set `APP_ENV=production`, a `REDIS_URL`, real `CORS_ALLOW_ORIGINS`, and a random `METRICS_TOKEN`. Placeholder domains and tokens fail startup. The Kubernetes Secret uses `stringData`: plain strings, not manually base64-encoded values. Inject secrets outside source control.
2. A setting that cannot be used, such as `RATE_LIMIT_MAX_REQUESTS_PREDICT=100/min`, is ignored and named in a warning at start, never with its value. Production refuses to start when that setting decides who gets in, how much they may ask or which forecast they see. An unknown `APP_ENV` counts as production.
3. Call `/api/metrics`, `/api/metrics/prometheus` and `/api/validation-summary` with `Authorization: Bearer <token>`. Wrong/missing credentials return 403; an unconfigured production token yields 503. Health probes remain accessible.
4. Configure `TRUSTED_PROXY_IPS` to the exact ingress addresses or narrow CIDRs for your deployment. The sample `10.0.0.0/8` is a placeholder to review, not a universal safe choice. Proxies must append to `X-Forwarded-For`, or add a line of their own; all lines are read as one chain. The app walks right-to-left to the nearest untrusted valid address. IPv6 clients count per /64 block, because one user owns all of it.
5. Launch Uvicorn with `--no-proxy-headers`, as the Dockerfile and `make dev` do. Aurion then owns client-IP validation; Uvicorn must not rewrite the peer address using a separate trust configuration. HTTPS still terminates at the ingress. Configure TLS hosts and replace the sample image/domain before applying manifests.
6. The image uses UID/GID 1000, matching Kubernetes. The code belongs to root, and the file system is read-only except for `/tmp` and `/home/appuser/.cache`, where yfinance keeps its files.

## Response headers

- The content policy allows scripts, styles, fonts and requests from the app's own origin only, and no inline styles. A page that needs another origin has to change `backend/response_policy.py`.
- `Strict-Transport-Security` is sent in production only, for one year and without `includeSubDomains` or `preload`: other names on your domain may not have HTTPS. Browsers ignore it over plain HTTP. Once a browser has seen it, that host has to keep working over HTTPS for a year.
- `Cross-Origin-Resource-Policy: same-origin` stops other sites from embedding responses. Origins in `CORS_ALLOW_ORIGINS` and the mobile app are not affected.
- `X-XSS-Protection` is not sent. Browsers have removed the filter it controlled, and in old ones the filter could itself be used to leak data.
- `/docs` and `/openapi.json` exist outside production, with a policy of their own because Swagger UI loads from a CDN. Production answers 404: the page needs weaker rules, and the README documents the API.
- Files under `/fonts/` and `/icons/` may be kept for a year. **A changed font or icon needs a new file name.** Everything else is revalidated with an ETag on each visit.

## Health, metrics and scaling

`/api/health` answers whether the process is alive. It asks nothing of Redis and reports what the last call showed. `/api/health/ready` pings Redis and asks the calculation threads for an answer within two seconds. `executor: busy` means that they are at work and is ready: taking a busy replica away would only make the others busier. `timeout` means that nothing has started or finished for `BLOCKING_TASK_TIMEOUT_SECONDS`, and is not. In production, and elsewhere with `RATE_LIMIT_FAIL_OPEN=false`, a replica without Redis is not ready.

**When Redis is slow or away** the cache falls back to memory, and production refuses limited requests with 503 (`rate_limit_backend_unavailable`), because the replicas can no longer count together. It also does not start without Redis. `RATE_LIMIT_FAIL_OPEN=true` cannot switch this off in production. After a failed connection, or two timeouts in a row of at most `REDIS_SOCKET_TIMEOUT_SECONDS` each, nobody waits for Redis for five seconds, and then one call tries again. A single late reply costs only the request that waited for it. Outside production each process counts for itself meanwhile and keeps serving, unless `RATE_LIMIT_FAIL_OPEN=false`.

Replicas share rate limits through Redis; process caches, the latest evaluation and metrics are per process, so scrape each replica. Cache and limits share one Redis in the example, with `allkeys-lru`. Counters of active clients are used all the time and are therefore the last to be dropped. To rule it out, point `RATE_LIMIT_REDIS_URL` at a second Redis.

| Metric | Labels | Question it answers |
| --- | --- | --- |
| `aurion_http_requests_total`, `aurion_http_request_duration_seconds` | route, status | Which endpoint is slow or failing? Status 499: the client left first. |
| `aurion_errors_total` | code | Which error do people get? |
| `aurion_provider_requests_total`, `aurion_provider_request_duration_seconds` | provider, outcome | Is Yahoo or CoinGecko failing, timing out or slow? |
| `aurion_cache_lookups_total` | cache, result | How often is an answer in memory, in Redis or missing? |
| `aurion_shared_requests_total` | work | How many requests joined work already under way? |
| `aurion_quotes_total` | outcome | Which market rows fail? |
| `aurion_redis_available`, `aurion_redis_failures_total` | component | Is Redis reachable for the cache and for limits? |
| `aurion_cache_size`, `aurion_cache_bytes` | layer | How full is the cache in this process? |

Label values come from the code, never from a request. Log lines are JSON and carry the `request_id` that the response has in `X-Request-Id`.

**Processor time** is what limits the number of new forecasts. Calculations are mostly Python, which runs one thread at a time per process, so `COMPUTE_MAX_WORKERS` stays at 2: one thread for comparing similar periods, which takes the most time, and one that is kept free for everything short. For more forecasts per second, add replicas. With eight threads on one processor, eight forecasts at once all passed the time limit in three of five runs. With this division, 24 at once were all answered.

A stopping pod waits five seconds for the ingress, finishes its requests and then waits for downloads in progress, which end within `BLOCKING_TASK_TIMEOUT_SECONDS`. Keep `terminationGracePeriodSeconds` above the sum. The autoscaler looks at CPU only: the caches fill up and stay full, so a memory target would add pods and never remove them.

## Measurements

Version 0.5 (commit `f45597f`) against this version, on one Windows laptop on 2026-12-22, over HTTP with one server process. The provider was replaced by a fixed delay of 300 ms, so this shows the cost of Aurion itself and not of Yahoo. Each cell holds the p50 of two runs, and their p95 in brackets, in milliseconds. Compare the columns with each other, not with another computer.

| Situation | Before | Now |
| --- | --- | --- |
| Cached forecast | 28 to 43 (51 to 62) | 19 to 33 (28 to 44) |
| Cached forecast, ML engine | 53 to 83 (68 to 182) | 22 to 31 (34 to 40) |
| 8 identical requests at once | 630 to 691 (635 to 694), 8 downloads | 397 to 474 (400 to 484), 1 download |
| 8 identical, ML engine | 3,602 to 16,102 (3,720 to 16,799), 8 downloads | 398 to 400 (403 to 412), 1 download |
| 24 different symbols at once | 1,698 to 4,188 (1,726 to 4,862) | 1,729 to 2,490 (2,245 to 3,476) |
| 24 different, ML engine | 16,696 to 16,718 (16,964 to 21,576) | 1,532 to 2,310 (2,176 to 3,114) |
| Longest pause of the event loop in those bursts | 167 to 255 | 91 to 97 |
| Cached symbol while 8 other downloads hang, one run | 9,352 | 23 |
| Memory after 200 symbols, one run | 267 MB | 153 MB |

For 24 different symbols with the default engine the two versions cannot be told apart: the new forecast compares similar periods for every request, which takes back what the rest gains. In the old version, 24 and 12 of the 72 ML answers in those bursts ran out of time: they came without the ML forecast, or as a 504. Now none do.

The response grew from 17 kB to 40 kB (12.6 kB compressed). About 24 kB of it is price history.

Two situations that the reviews of this version turned up. Version 0.5 had no market rows, so "first" is an earlier state of this version:

| Situation | First | Now |
| --- | --- | --- |
| New forecast while another client asks for 12 unknown shares every two seconds, four times in a minute | 10.6 to 14.7 s | 0.5 to 0.8 s |
| One Redis answer that takes 0.7 s, at 25 requests per second | 126 of 200 requests refused | 1 of 200 refused |

The first one protects forecasts only: market rows of other visitors still wait while the downloads that such a client's quota allows are under way.

## Verification limits

Automated tests use deterministic market data and do not establish live feed availability or forecast accuracy. `docs/backtest_results.md` describes the engines of version 0.5; the evidence for the current forecast is in `research/2026-12-range-study`. Forecast days follow each exchange's own holidays where Aurion knows the exchange, which includes the main index of New York (also Dow Jones and Nasdaq), Amsterdam, Paris, Frankfurt and London. Other symbols skip weekends only.

Local validation covers backend, PWA browsers and an Expo web bundle. Docker requires a running engine; Kubernetes and native Android/iOS runtime validation remain separate environment checks. No production changes are performed by these test commands.

Primary references for the proxy/header review: [MDN X-Forwarded-For](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-For), [Uvicorn proxy settings](https://www.uvicorn.org/settings/), [Starlette middleware ordering](https://starlette.dev/middleware/), [ingress-nginx rate limits](https://kubernetes.github.io/ingress-nginx/user-guide/nginx-configuration/annotations/#rate-limiting).
