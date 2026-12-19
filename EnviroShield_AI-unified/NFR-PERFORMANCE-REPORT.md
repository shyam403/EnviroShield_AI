# NFR Performance Report

Generated: 2026-12-19T17:29:05.750Z

Command: `node scripts/perf-test.mjs --duration 3000 --concurrency 4`

## Test environment

- OS: win32 10.0.26200 (x64)
- CPU: 12th Gen Intel(R) Core(TM) i5-1235U (12 logical cores)
- RAM: 7.68 GB
- Node.js: v22.23.2
- Load: concurrency 4, duration 3000 ms per endpoint
- External feeds: local HTTP fixture server (Open-Meteo, GloFAS, USGS mocked). No public API was load-tested.
- Notifications: none (no subscribers / external channels).
- Rate limits: raised only on the isolated temporary backend instance; production defaults are unchanged.

> This is a single-host local test on a laptop-class machine with synthetic data. It does not prove production-scale capacity or a real-world SMS/WhatsApp delivery SLA.

## Cold-start measurements (separate from warm averages)

| Stage | Cold latency (ms) | HTTP status |
|---|---|---|
| Risk Engine first warm-up model prediction | 2123.39 | 200 |
| Backend first /api/environment/fusion refresh | 102.39 | 200 |
| Backend first /api/environment/prediction | 308.64 | 200 |

## Warm endpoint results

| Endpoint | Requests/s | OK | Failed | Err rate | p50 ms | p95 ms | p99 ms | Max ms | Timeouts |
|---|---|---|---|---|---|---|---|---|---|
| GET Backend GET /api/health | 388.48 | 1167 | 0 | 0.00% | 9.85 | 17.38 | 21.77 | 26.18 | 0 |
| GET Backend GET /api/environment/fusion (cached) | 1433.52 | 4302 | 0 | 0.00% | 2.27 | 5.42 | 13.33 | 18.24 | 0 |
| GET Backend GET /api/environment/prediction (cached feeds, warm Risk Engine) | 5.33 | 18 | 0 | 0.00% | 628.62 | 1474.24 | 1474.24 | 1474.24 | 0 |
| POST Backend POST /api/telemetry (alert creation/processing) | 81.17 | 244 | 0 | 0.00% | 48.51 | 68.49 | 71.46 | 72.21 | 0 |
| GET Backend GET /api/flood/alerts (30-day history, paginated) | 599.6 | 1803 | 0 | 0.00% | 6.31 | 10.26 | 12.96 | 22.85 | 0 |
| GET Risk Engine GET /api/health | 642.02 | 1928 | 0 | 0.00% | 5.01 | 15.85 | 23.88 | 28.08 | 0 |
| POST Risk Engine POST /api/risk/predict (warm) | 20.77 | 64 | 0 | 0.00% | 134.11 | 486.22 | 666.53 | 666.53 | 0 |

## Threshold checks

| Check | Measured | Limit | Result |
|---|---|---|---|
| Backend health p95 <= 500 ms | 17.38 | 500 | PASS |
| Cached regional fusion p95 <= 2000 ms | 5.42 | 2000 | PASS |
| Backend regional prediction p95 <= 5000 ms | 1474.24 | 5000 | PASS |
| Warm Risk Engine prediction p95 <= 5000 ms | 486.22 | 5000 | PASS |
| Backend GET /api/health error rate <= 1% | 0 | 0.01 | PASS |
| Backend GET /api/environment/fusion (cached) error rate <= 1% | 0 | 0.01 | PASS |
| Backend GET /api/environment/prediction (cached feeds, warm Risk Engine) error rate <= 1% | 0 | 0.01 | PASS |
| Backend POST /api/telemetry (alert creation/processing) error rate <= 1% | 0 | 0.01 | PASS |
| Backend GET /api/flood/alerts (30-day history, paginated) error rate <= 1% | 0 | 0.01 | PASS |
| Risk Engine GET /api/health error rate <= 1% | 0 | 0.01 | PASS |
| Risk Engine POST /api/risk/predict (warm) error rate <= 1% | 0 | 0.01 | PASS |

Overall: **PASS**

## HTTP status distribution

- Backend GET /api/health: 200: 1167
- Backend GET /api/environment/fusion (cached): 200: 4302
- Backend GET /api/environment/prediction (cached feeds, warm Risk Engine): 200: 18
- Backend POST /api/telemetry (alert creation/processing): 200: 244
- Backend GET /api/flood/alerts (30-day history, paginated): 200: 1803
- Risk Engine GET /api/health: 200: 1928
- Risk Engine POST /api/risk/predict (warm): 200: 64

## Notes and limitations

- Warm averages exclude the cold measurements above.
- The training model artifact is the existing East Godavari logistic regression model. No model was retrained.
- Alert creation endpoint used unique synthetic station IDs so each request exercises alert creation/processing without sending any notification.
- Raw results: `NFR-evidence/performance-results.json`.