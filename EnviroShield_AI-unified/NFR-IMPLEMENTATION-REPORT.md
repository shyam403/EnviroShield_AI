# NFR Implementation Report

Date: 2026-12-19 (UTC evidence generated 2026-12-19T13:47Z–14:10Z)

Project: `C:\envirosheild\EnviroShield_Merged\EnviroShield_AI-unified`

## Scope and safety

This work completes the Phase 2 NFR evidence in the existing merged architecture:

1. **NFR-1** — Alert delivery path, trace IDs, targeted delivery, acknowledgement, duplicate/missed/leak detection and a reproducible 20-trigger SLA test.
2. **NFR-2** — Automated coverage for Node backend, Python Risk Engine and frontend regression tests, with enforced 60% line thresholds and HTML reports.
3. **NFR-3** — One-command main-flow integration test using the real East Godavari Risk Engine model and mocked external HTTP feeds.
4. **NFR-4** — PowerShell one-command setup/start/status/stop/test/coverage/perf orchestrator.
5. **Performance, migration verification, docs and acceptance evidence.**

Safety constraints observed:

- No new replacement app; existing modules and the 3D/map code were not modified.
- No R4 control (auth/RBAC/location privacy/rate limiting/audit/RLS) was weakened.
- No production Supabase migration was applied; cloud schema remains incomplete and is reported in `NFR-MIGRATION-REPORT.md`.
- No model was retrained; the East Godavari Risk Engine remains the primary trained model and legacy Kakinada `ai/model` remains `not_trained`.
- No commit, push, tag or history change; the repo root has no `.git` directory (and `frontend/.git` is a broken gitfile), so final change inspection used a backup comparison instead of `git diff`.
- Working backup preserved: `/c/envirosheild/NFR_working_backup_20261219_185218/working_tree.tar.gz` (14 MB, 502 entries, verified key source files). Existing backup `C:\envirosheild\EnviroShield_Merged_backup_20261219_143743` was not touched.
- Backup-to-current comparison found **0 files removed** that existed in the backup; changes are limited to the files listed below plus generated reports/coverage/log/build artifacts.
- No secrets are printed in reports, logs or generated files.

## Files changed and added

### Backend (Node.js)

- `backend/server.js`
  - Added `trace_id` to local `flood_alerts` and `trace_id`, `acked_at` to local `alert_deliveries` (additive ALTERs + index for existing local SQLite databases). Production Supabase schema is unchanged locally; the matching cloud schema is in the pending migration.
  - `evaluateFloodAlerts` now creates a UUID `trace_id` per alert, persists and returns the stored alert record (`id`, `trace_id`, `dedup_key`, status/dedup flag, delivery information, timestamps), suppresses re-delivery of duplicate triggers, writes `alert_deliveries` rows and performs location-targeted WebSocket delivery only to matching subscribers.
  - `/api/telemetry` includes the `alert` result in both local and production branches.
  - `/api/alerts/match-location` returns `trace_id`, `triggered_at` and `alert_params`; privacy filtering is unchanged.
  - WebSocket `subscribe_alerts` keeps recipient coordinates in memory only; sends targeted `alert_new`; `alert_ack` sets `alert_deliveries.acked_at` and emits acknowledgement. No coordinates are written to delivery rows.
  - Test-only graceful shutdown route `POST /api/__test__/shutdown` enabled only when `NODE_ENV=test` and `ENVIROSHIELD_TEST_SHUTDOWN=1`, so coverage can flush cleanly.
- `backend/env-data.js` — added optional deterministic upstream URL overrides `ENVIROSHIELD_WEATHER_URL`, `ENVIROSHIELD_RIVER_URL`, `ENVIROSHIELD_USGS_URL` (unset by default; tests/perf use local fixtures).
- `backend/package.json` / `backend/package-lock.json` — added `test`, `test:integration`, `test:live` (optional staging R4 check) and `coverage` scripts; added `c8` dev dependency; coverage threshold `--lines 60` enforced.
- `backend/tests/flood.test.js`, `phase2.test.js`, `r4.test.js`, `live-fusion-prediction.test.js` — updated graceful shutdown for clean coverage collection.
- **New tests:**
  - `backend/tests/main-flow-integration.test.js` — NFR-3 main-flow integration test (7 tests).
  - `backend/tests/migration.test.js` — static migration/schema verification, no live Supabase needed (6 tests).
  - `backend/tests/nfr-edge.test.js` — malformed payloads, stale cache, timeout, partial provider failure, earthquake filtering, no fabricated river level (6 tests).

### Python Risk Engine

- `risk-engine/tests/conftest.py`, `risk-engine/tests/test_risk_engine.py`, `risk-engine/requirements-dev.txt` — 26 pytest tests covering API, service, model metadata/prediction, scenarios, top factors, live data handling, assistant, evacuation/locations and SQLite storage; pytest-cov line threshold 60 enforced; HTML report at `risk-engine/coverage/html/index.html`.

### Frontend

- `frontend/src/lib/routing.ts` — relative imports for `city.ts`; fixed safe-route A* normal search to skip flooded/unsafe edges when `allowDanger=false` so all-dangerous routes are correctly marked compromised.
- `frontend/src/lib/routing.test.ts` — 6 routing/safe-path tests (frontend total 38 tests).

### Orchestrator and evidence scripts

- `scripts/enviroshield.ps1` — PowerShell 5.1-compatible commands: `setup`, `up`, `status`, `down`, `test`, `coverage`, `perf`; optional `-BackendPort`, `-FrontendPort`, `-RiskPort`, `-WithRenode`.
  - Checks Node/npm/Python, project files and ports; creates missing `.env` from templates only and never overwrites existing `.env`; creates `risk-engine/.venv` only when missing; installs npm deps with `npm ci` and Risk Engine deps from requirements files.
  - Starts Risk Engine, backend and frontend, waits for health, logs to `logs/<name>.out.log`/`.err.log`, tracks state in `.run/<name>.json` (PID, start ticks, command match, port, URL).
  - Idempotent `up`; `down` stops only managed processes after PID/start-time/command verification (never unrelated processes); pass-through Supabase status without printing secrets; never applies migrations.
  - Backend child is started with explicit `PORT` override because the runner shell exported `PORT=0` (dotenv does not override existing environment variables). This is a robustness fix; default config remains `PORT=3001`.
- `scripts/alert-sla-test.mjs` — reproducible 20-trigger simulated-delivery SLA test; writes `NFR-evidence/alert-sla-results.json` and `NFR-evidence/ALERT-SLA-EVIDENCE.md`.
- `scripts/perf-test.mjs` — self-contained load test with local mock weather/GloFAS/USGS fixture server; writes `NFR-evidence/performance-results.json` and `NFR-PERFORMANCE-REPORT.md`.

### Documentation and templates

- `.env.example` — removed invalid `[TEMPLATE]` line; documented `RISK_ENGINE_URL`, optional `SQLITE_DB_PATH`, rate limits and test-only upstream URL overrides.
- `README.md` — added Phase 2 NFR quick start, report links, evidence/limitations notes.
- `RUNBOOK.md` (root, new) and `documentation/RUNBOOK.md` — one-command workflow, versions, URLs/health, env vars, migration prerequisites, tests/coverage/perf/SLA, data labels, optional Renode, safe test-data reset, staging live test, troubleshooting.
- New reports: `NFR-IMPLEMENTATION-REPORT.md`, `NFR-TEST-RESULTS.md`, `NFR-PERFORMANCE-REPORT.md`, `NFR-ACCEPTANCE-MATRIX.md`, `NFR-MIGRATION-REPORT.md`.

## NFR-1 implementation summary

Measured path: `trigger_created_at` (client UTC before HTTP POST) → backend validation → threshold/risk classification → alert creation with UUID `trace_id` → location/zone matching → language selection → targeted WebSocket delivery (`alert_new`) → recipient visibility (`alert_visible_at`) → optional acknowledgement (`alert_ack` → `alert_deliveries.acked_at`).

- Recipient subscription coordinates stay in memory; far/outside recipients never receive an alert (`far_recipient_leaks: 0`).
- Delivery rows persist zone, distance band, language, timestamps, trace ID and latency; precise GPS coordinates are not stored in delivery rows.
- Alerts persist in SQLite locally, so history and match-location survive a backend restart (`20/20` visible after restart).
- Duplicate triggers are deduplicated and not re-delivered.
- Localized alert text was verified for English, Telugu and Hindi (official R1 English/Telugu requirement remains satisfied; Hindi is additional).
- **Delivery adapter is a SIMULATED local in-app WebSocket test delivery path.** No real SMS, WhatsApp, push or email was sent; external channel credentials are not configured, so the real-world provider SLA is NOT verified.

Measured results (final run): 20 triggers, 20 delivered, 0 missed, 0 failed, 1 duplicate trigger suppressed, 0 duplicate alerts delivered, 0 far leaks, 60 delivery rows (en/te/hi) all acknowledged, latency min 23 ms / avg 53.15 ms / p50 49 ms / p95 73 ms / max 114 ms, 20/20 within 60 s. Full per-trigger UTC timestamps and trace IDs are in `NFR-evidence/ALERT-SLA-EVIDENCE.md`.

## NFR-2 coverage summary

- Backend Node: **79% line coverage** (also 79% statements, 64.98% branches, 92.63% functions) across `server.js`, `env-data.js`, `location-alerts.js`, `flood-prediction.js`, `r4-routes.js`, `auth.js`, `validation.js`, `rate-limit.js`, `audit.js`, `supabase-rest.js`, `errors.js`, `risk-thresholds.generated.js`; c8 `--check-coverage --lines 60`.
- Python Risk Engine: **95.69% line coverage** (96% rounded table) across `risk_engine/` API, service, live handling, assistant and storage; `--cov-fail-under=60`.
- Frontend: 38 Node assertion tests pass (existing framework retained); no line-coverage percentage is claimed for frontend.
- Lowest covered critical modules: `backend/flood-prediction.js` 52.3% lines (trained branch and legacy helper branches), `backend/server.js` 66.03% lines (some production/rare routes), `backend/supabase-rest.js` 87.2%, `r4-routes.js` 85.14%; etc. See `NFR-TEST-RESULTS.md` for the full table.

## NFR-3 main-flow integration test

`backend/tests/main-flow-integration.test.js` (7 tests, run via `npm run test:integration` or `enviroshield.ps1 test`) uses a local mock HTTP upstream (Open-Meteo/GloFAS/USGS), the real Risk Engine process with the existing trained East Godavari model, and isolated temporary SQLite databases. It verifies:

- Weather/rainfall, GloFAS discharge and earthquake provenance/units; missing CWC river level is never replaced with fabricated metres and GloFAS discharge is never presented as river water level.
- 9-feature model schema, trained model probability/risk output, top 3 factors, 3 scenarios, LOEO 0.8 / chronological 0.25 metadata.
- Qualifying simulated telemetry trigger, near/far location matching, EN/TE localized alert text, duplicate suppression, 30-day history/pagination, expired alert handling.
- R4 401 behaviour and honest Risk Engine unavailable (503) handling.

## NFR-4 one-command verification

Executed on this Windows 11 machine with PowerShell 5.1:

- `setup` exit 0 (npm ci both apps, pip requirements; existing `.env` preserved).
- `up` exit 0; all three health endpoints HTTP 200 (see `NFR-TEST-RESULTS.md`).
- Second `up` exit 0 reusing the same PIDs (no duplicates).
- `status` exit 0; `down` exit 0; ports 3001/8010/8080 free afterwards; a pre-existing unrelated Renode PID 27716 was untouched.
- Logs: `NFR-evidence/setup.log`, `startup-up-1.log`, `startup-up-2.log`, `status.log`, `shutdown-down.log`.
- **Limitation:** this was not a separate never-used VM; the `.env`-creation and `.venv`-creation branches were not triggered because both already existed on this machine. The script code for those branches follows the same tested setup flow.

## Performance summary

See `NFR-PERFORMANCE-REPORT.md` and `NFR-evidence/performance-results.json`. Single-host synthetic test on i5-1235U, 12 logical cores, 7.68 GB RAM, Node v22.23.2; concurrency 4, 3000 ms per endpoint, mocked upstream feeds. All configured thresholds passed; warm Risk Engine predict p95 1144.51 ms, cached fusion p95 9.48 ms, backend health p95 11.93 ms, backend regional prediction p95 4503.17 ms (limit 5000 ms, close to limit under concurrency 4), error rate 0%. Dominant cost is regional prediction path including scenario/occlusion work on a single Risk Engine process. Not production capacity evidence.

## R1–R5 regression status (honest baseline gaps)

- **R1 PASS** (automated local tests): sources, units/provenance, no fabricated CWC level, location-specific alerts, simulated 60 s delivery, EN/TE (and HI) alerts, 30-day history/pagination, partial upstream isolation. Live CWC gauge and real external notification channels are not verified.
- **R2 PASS**: East Godavari trained model is primary; schema, freshness/stale handling, top 3 factors, 3 scenarios, LOEO 80% and chronological 25% retained transparently; no model retraining.
- **R3 PARTIAL**: safe routing/high-risk-zone avoidance tests pass (`routing.test.ts`, 6 tests), emergency contacts/SOS one-shot backend and share/copy exist and R4 SOS tests pass, offline output is 2.23 MB (<10 MB). **Missing:** periodic SOS location updates every 30 seconds for 15 minutes are not implemented in `frontend/src/routes/index.tsx` (only one-shot `POST /api/sos` + device share/copy).
- **R4 PASS** (automated local mocked suite): role checks, 401/403, validation, 429 rate limiting, password/auth handling via Supabase, secrets not exposed, audit trail, location privacy and SOS/audit tests pass; `r4.test.js` (26 tests), `roles.test.js` (3 tests), integration 401 checks. Live Supabase R4/staging test is NOT TESTED because it requires an authorized sandbox project; no R4 control changed.
- **R5 PARTIAL**: translation key/placeholder parity for en/te/hi passes (`i18n.test.ts`, 7 tests; alert localization tests pass). **Missing/unverified:** no browser `speechSynthesis` TTS implementation found in `frontend/src` despite translation keys; no onboarding UI/component found despite translation keys; 360 px layout without horizontal scrolling not verified in a browser.

## Cloud migration status

See `NFR-MIGRATION-REPORT.md`: migrations inspected by static tests (6/6 pass) and no production migration was applied. Live health reports `schema_incomplete` (`public.flood_telemetry` missing, Phase-2 migrations not applied). Cloud persistence, owner cloud simulation RPC, cloud R1 tables (`weather_observations`, `earthquake_events`, `alert_zones`, `alert_deliveries`) and cloud Realtime for those tables are blocked until an authorized operator applies the SQL manually.

## Remaining limitations and next actions

1. Apply pending Supabase migrations manually in timestamp order after authorization, then run the optional staging integration check (`cd backend; npm run test:live`) on a sandbox project and verify cloud health turns healthy.
2. Configure safe real notification channels if an external SMS/WhatsApp/push SLA must be proven; current evidence covers only the in-app/test WebSocket path.
3. Implement/verify R3 periodic SOS updates (30 s × 15 min) and R5 TTS/onboarding UI, then re-run R3/R5 regression checks; perform a browser check at 360 px.
4. Verify on a clean Windows VM if a strict clean-machine audit is required.
5. Chronological validation remains 25% (honest existing metric); verified live CWC river gauge remains unavailable; optional Renode/Android were not exercised in this phase.
