# NFR Test Results

Date: 2026-12-19 (UTC)

Environment: Windows 11 10.0.26200 x64, Git Bash + Windows PowerShell 5.1.26100.9549, Node v22.23.2, npm 10.9.8, system Python 3.14.11, Risk Engine `.venv` Python 3.12.10. Machine: 12th Gen Intel Core i5-1235U, 12 logical cores, 7.68 GB RAM.

All logs referenced below are under `NFR-evidence/` and were produced by the commands shown. No live production Supabase database was modified or required.

## Command results

| Check | Command (from project root unless noted) | Exit | Passed / failed | Actual measured output | Evidence |
|---|---|---|---|---|---|
| Backend unit/integration suite | `cd backend && npm test` (also run inside `.\scripts\enviroshield.ps1 test`) | 0 | 67 passed / 0 failed | Node test total `# tests 67`, `# pass 67`, `# fail 0`; duration ≈36.4 s | `NFR-evidence/test-run.log` lines 414–422; includes 9 flood, 8 live-fusion, 7 main-flow, 6 migration, 6 edge, 5 phase2, 26 R4 tests |
| NFR-3 main-flow integration | `cd backend && npm run test:integration` | 0 | 7 passed / 0 failed | `# tests 7`, `# pass 7`, `# fail 0`; duration ≈8.5 s | `NFR-evidence/test-run.log` lines 472–480 |
| R1–R5 translation/localization frontend tests | `cd frontend && npm test` | 0 | 38 passed / 0 failed | `# tests 38`, `# pass 38`, `# fail 0` | `NFR-evidence/test-run.log` lines 726–734 |
| Risk Engine pytest | `cd risk-engine && .\.venv\Scripts\python.exe -m pytest tests -q` | 0 | 26 passed / 0 failed | `26 passed, 1 warning in 33.68s`; warning is Starlette `TestClient` httpx deprecation (non-failing) | `NFR-evidence/test-run.log` lines 481–490 |
| TypeScript check | `cd frontend && npx tsc --noEmit` | 0 | no errors | no output; direct exit 0 and orchestrator check passed | `NFR-evidence/test-run.log` lines 735–736 |
| Production build + PWA | `cd frontend && npm run build` | 0 | build succeeded | `✓ built in 1.82s`; PWA `24 entries (2152.43 KiB)`; prerendered `/`; `PWA output OK: 24 precache entries, runtime chunk workbox-57884417.js, shell _shell.html`; `.output/public` = 2,232,125 bytes (2.23 MB, <10 MB) | `NFR-evidence/frontend-build.log` |
| Backend coverage | `cd backend && npm run coverage` (inside `.\scripts\enviroshield.ps1 coverage`) | 0 | threshold passed | All files lines **79%** (stmts 79, branch 64.98, funcs 92.63); `--check-coverage --lines 60` passed | `NFR-evidence/coverage-run.log`; HTML `backend/coverage/index.html` |
| Risk Engine coverage | `cd risk-engine && .\.venv\Scripts\python.exe -m pytest tests -q --cov=risk_engine --cov-report=term-missing --cov-report=html:coverage/html --cov-fail-under=60` (inside coverage command) | 0 | 26 passed, threshold passed | `Required test coverage of 60% reached. Total coverage: 95.69%`; TOTAL 626 stmts / 27 missed (96% rounded) | `NFR-evidence/coverage-run.log`; HTML `risk-engine/coverage/html/index.html` |
| Alert SLA (NFR-1) | `node scripts/alert-sla-test.mjs` | 0 | 20/20 delivered; acceptance PASS | 20 triggers, 20 delivered, 0 missed, 0 failed, 1 dup suppressed, 0 dup delivered, 0 far leaks, 60 delivery rows acked, restart 20/20; min 23 ms / avg 53.15 / p50 49 / p95 73 / max 114 ms; 20/20 ≤60 s; en/te/hi verified | `NFR-evidence/ALERT-SLA-EVIDENCE.md`, `NFR-evidence/alert-sla-results.json`, `test-run.log` lines 737–751 |
| Performance test | `node scripts/perf-test.mjs --duration 3000 --concurrency 4` | 0 | all thresholds PASS | 7 endpoints, 0 failed / 0 timeouts / 0% error; cold Risk predict 1341.8 ms, backend first prediction 680.9 ms; warm p95: backend health 11.93 ms, cached fusion 9.48 ms, backend regional prediction 4503.17 ms (limit 5000), telemetry POST 106.54 ms, alerts history 23.56 ms, Risk health 14.79 ms, Risk predict 1144.51 ms | `NFR-PERFORMANCE-REPORT.md`, `NFR-evidence/performance-results.json` |
| Setup | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/enviroshield.ps1 setup` | 0 | passed | npm ci backend/frontend from lockfiles; pip requirements satisfied; existing `.env` preserved; Risk Engine deps installed | `NFR-evidence/setup.log`; `NFR-evidence/npm-ci-backend.log` |
| Start (1st) | `... -File scripts/enviroshield.ps1 up` | 0 | passed | Started risk-engine/backend/frontend, all health OK; URLs shown | `NFR-evidence/startup-up-1.log` |
| Start (2nd, idempotency) | `... -File scripts/enviroshield.ps1 up` | 0 | passed | `risk-engine is already running`, `backend is already running`, `frontend is already running` with same PIDs | `NFR-evidence/startup-up-2.log` |
| Status | `... -File scripts/enviroshield.ps1 status` | 0 | passed | risk-engine/backend/frontend managed, process alive, health HTTP 200; renode not managed by script (pre-existing PID untouched) | `NFR-evidence/status.log` |
| Stop | `... -File scripts/enviroshield.ps1 down` | 0 | passed | stopped only managed frontend/backend/risk-engine; ports 3001/8010/8080 free; unrelated processes untouched | `NFR-evidence/shutdown-down.log` |
| Migration static tests | included in `cd backend && npm test` (`tests/migration.test.js`) | 0 | 6 passed / 0 failed | migration ordering/name/idempotency/RLS/Realtime checks passed | `NFR-evidence/test-run.log`; see `NFR-MIGRATION-REPORT.md` |
| Orchestrator full test wrapper | `... -File scripts/enviroshield.ps1 test` | 0 | all steps passed | `All test commands passed.` | `NFR-evidence/test-run.log` |
| Orchestrator coverage wrapper | `... -File scripts/enviroshield.ps1 coverage` | 0 | passed | `Coverage thresholds passed.` | `NFR-evidence/coverage-run.log` |
| Final change inspection | Backup extraction + recursive compare against `/c/envirosheild/NFR_working_backup_20261219_185218/working_tree.tar.gz` | 0 | 0 backups files missing | only expected changed/added files; no unwanted deletion | see implementation report / backup archive |

## Health-check responses observed during `status`

- Risk Engine `http://127.0.0.1:8010/api/health` → HTTP 200: `{"status":"ok","service":"east-godavari-flood-risk","version":"2.0.0","model_loaded":true,"live_forecast_configured":true,"evacuation_network_loaded":true,"audit_database":"sqlite"}`
- Backend `http://127.0.0.1:3001/api/health` → HTTP 200: `{"status":"ok","backend":"online","module":"flood-only","supabase":{"configured":true,"status":"schema_incomplete","detail":"Connected to Supabase, but public.flood_telemetry is missing (Phase-2 migrations not applied)."},"bridge":"unknown","renode":"unknown","latestSensorTimestamp":null,"currentStation":"ENVIRO-001","currentFloodRisk":"LOW","aiModel":{"status":"not_trained","trained":false}}`
  - `aiModel` here is the legacy Kakinada model; the primary East Godavari Risk Engine reports `model_loaded:true`.
- Frontend `http://127.0.0.1:8080/` → HTTP 200.

`status` also reported `renode: port 12345 in use by PID 27716 (renode)` — a pre-existing process not started by the script; `down` left it running.

## Coverage detail

### Backend (c8, lines)

| File | Lines % | Uncovered lines (examples) |
|---|---|---|
| `server.js` | 66.03 | rare/production branches incl. 1933–1937 validation edges |
| `env-data.js` | 95.34 | late fallback branches |
| `location-alerts.js` | 90.71 | 38–41, 50, 109–121 |
| `flood-prediction.js` | 52.3 | 29–30, 89–186 (trained/legacy helpers) |
| `r4-routes.js` | 85.14 | some route error branches |
| `auth.js` | 84.4 | some error paths |
| `validation.js` | 100 | — |
| `rate-limit.js` | 100 | — |
| `audit.js` | 84.28 | some insert/error branches |
| `supabase-rest.js` | 87.2 | error/fallback branches |
| `errors.js` | 100 | — |
| `risk-thresholds.generated.js` | 85 | generated helper branches |
| **All files** | **79** | branch 64.98%, functions 92.63% |

Coverage includes all listed business-logic files; no business-logic file was excluded to reach 60%. Excluded: dependencies, test files, generated HTML coverage output, build output, logs and local databases.

### Python Risk Engine (pytest-cov, lines)

| File | Missed statements | Lines % |
|---|---|---|
| `risk_engine/__init__.py` | 0 | 100 |
| `risk_engine/api.py` | 10 | 89 |
| `risk_engine/assistant.py` | 4 | 96 |
| `risk_engine/live.py` | 2 | 99 |
| `risk_engine/service.py` | 11 | 95 |
| `risk_engine/storage.py` | 0 | 100 |
| **TOTAL** | **27 / 626** | **95.69%** |

Uncovered critical areas: `api.py` error branches (117–118, 135–136, 151–152, 170–173), a few assistant paths (50, 96–97, 185), live edge lines (208, 245), service fallback paths (430–466, 510–511).

### Frontend

38 tests pass across 8 files: alert-localization (3), critical-percent (5), flood-parameters (3), i18n (7), risk-thresholds (6), roles (3), routing (6), telemetry-risk (5). Frontend line coverage is not reported.

## Alert SLA metrics

| Metric | Value |
|---|---|
| Triggers | 20 |
| Delivered alerts | 20 |
| Missed / failed | 0 / 0 |
| Duplicate triggers suppressed | 1 / 1 |
| Duplicate alerts delivered | 0 |
| Far/outside recipient leaks | 0 |
| Delivery rows persisted | 60 (en 20, te 20, hi 20) |
| Delivery rows acknowledged | 60 (20 unique traces) |
| Languages verified | en, te, hi |
| Visible after backend restart | 20 / 20 |
| Latency min / avg / p50 / p95 / max | 23 / 53.15 / 49 / 73 / 114 ms |
| Delivered within 60 s | 20 / 20 |

**Adapter label:** `SIMULATED_TEST_DELIVERY` via local WebSocket in-app delivery; synthetic test stations/recipients/telemetry (`SLA-TEST-*`). No real SMS/WhatsApp/push sent; their SLA is NOT TESTED.

## Performance metrics

Full report: `NFR-PERFORMANCE-REPORT.md`. Machine: win32 10.0.26200 x64, i5-1235U 12 logical cores, 7.68 GB RAM, Node v22.23.2. Concurrency 4, duration 3000 ms per endpoint, mocked local fixture feeds, rate limits raised only on isolated test backend, no notifications. All thresholds PASS.

| Endpoint | RPS | OK | Failed | Err rate | p50 ms | p95 ms | p99 ms | Max ms | Timeouts |
|---|---|---|---|---|---|---|---|---|---|
| Backend GET /api/health | 549.77 | 1657 | 0 | 0% | 6.87 | 11.93 | 15.18 | 20.28 | 0 |
| Backend GET /api/environment/fusion (cached) | 611.39 | 1836 | 0 | 0% | 6.32 | 9.48 | 13.20 | 17.86 | 0 |
| Backend GET /api/environment/prediction (cached feeds, warm) | 1.55 | 7 | 0 | 0% | 1828.03 | 4503.17 | 4503.17 | 4503.17 | 0 |
| Backend POST /api/telemetry | 46.50 | 140 | 0 | 0% | 85.06 | 106.54 | 122.92 | 128.06 | 0 |
| Backend GET /api/flood/alerts (30-day, paginated) | 245.26 | 738 | 0 | 0% | 15.40 | 23.56 | 28.96 | 35.88 | 0 |
| Risk Engine GET /api/health | 399.27 | 1199 | 0 | 0% | 9.56 | 14.79 | 19.43 | 45.14 | 0 |
| Risk Engine POST /api/risk/predict (warm) | 8.28 | 28 | 0 | 0% | 294.96 | 1144.51 | 1427.50 | 1427.50 | 0 |

Cold-start separately: Risk first predict 1341.8 ms; backend first fusion refresh 115.3 ms; backend first prediction 680.9 ms. Alert delivery timing is in the SLA table above (p95 73 ms simulated in-app).

## R1–R5 regression test evidence

- **R1** — PASS: `main-flow-integration.test.js` (provenance/units/no fabricated CWC, location matching, EN/TE alerts, 30-day/pagination), `alert-sla-test.mjs` (location targeting, dup/leak, restart), `nfr-edge.test.js` (partial provider failure, stale cache, malformed payloads, timeout), `phase2.test.js`, `alert-localization.test.ts`, `i18n.test.ts`, `critical-percent.test.ts`, `risk-thresholds.test.ts`. Caveat: external notification channels NOT TESTED, live CWC gauge unavailable.
- **R2** — PASS: `test_risk_engine.py` (model metadata LOEO 0.8/chronological 0.25, 9-feature validation, prediction probability/risk/top-3 factors, 3 scenarios, scenarios/evacuation/history endpoints, live freshness/partial data), `live-fusion-prediction.test.js`, `main-flow-integration.test.js`; health `model_loaded:true`; legacy `ai/model` remains `not_trained`.
- **R3** — PARTIAL: `routing.test.ts` 6/6 (safe routing, high-risk/flooded avoidance, compromised route flag), offline build 2.23 MB (<10 MB), emergency contact/SOS one-shot endpoints tested in `r4.test.js` (26 tests). Periodic SOS location updates (30 s for 15 min) are not implemented in `frontend/src/routes/index.tsx`; not tested/absent.
- **R4** — PASS locally mocked: `r4.test.js` 26/26 (role checks, 401/403, validation, 429, audit trail, location privacy, SOS), `roles.test.ts` 3/3, integration 401 checks. Live Supabase R4 test (`backend/tests/r4-live.js` / `npm run test:live`) NOT TESTED (needs authorized sandbox).
- **R5** — PARTIAL: translation parity and placeholder checks (`i18n.test.ts` 7/7), alert localization in en/te/hi (`alert-localization.test.ts` 3/3). No TTS (`speechSynthesis`) or onboarding UI implementation exists in `frontend/src` (only translation keys), and 360 px browser layout without horizontal scrolling was NOT TESTED.

## Not tested / blocked

- Production Supabase migration application — BLOCKED pending explicit authorization; cloud tables missing (`schema_incomplete`).
- Optional staging Supabase integration (`npm run test:live`) — NOT TESTED.
- Real SMS/WhatsApp/push delivery SLA — NOT TESTED (no credentials/delivery channel).
- Optional Renode/Zephyr pipeline and Android device/APK — NOT TESTED in this phase.
- Browser-level 360 px layout, TTS playback, onboarding flow — NOT TESTED (implementation gaps noted for TTS/onboarding).
- Separate clean VM setup — not performed; one-command setup/start/stop executed on the current Windows 11 machine.
