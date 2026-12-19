# EnviroShield AI — Runbook

This is the quick reference for Windows 11 (PowerShell). The detailed component notes live in
[`documentation/RUNBOOK.md`](documentation/RUNBOOK.md); the NFR evidence is in
[`NFR-IMPLEMENTATION-REPORT.md`](NFR-IMPLEMENTATION-REPORT.md),
[`NFR-TEST-RESULTS.md`](NFR-TEST-RESULTS.md),
[`NFR-PERFORMANCE-REPORT.md`](NFR-PERFORMANCE-REPORT.md),
[`NFR-ACCEPTANCE-MATRIX.md`](NFR-ACCEPTANCE-MATRIX.md) and
[`NFR-MIGRATION-REPORT.md`](NFR-MIGRATION-REPORT.md).

## Supported environment and versions

- Windows 11, PowerShell 5.1+.
- Node.js 22.18+ (verified on v22.23.2, npm 10.9.8).
- Python 3.10+ on PATH (verified with system Python 3.14.11; Risk Engine uses its own `.venv`, Python 3.12.10).
- Optional: Zephyr SDK/`west` and Renode (only for the optional firmware/Renode path).
- Internet only for Supabase cloud features and the optional OSM street map; the offline map and local pytest/Node tests need no internet.

## One-command setup, start, stop

Run from the project root:

```powershell
.\scripts\enviroshield.ps1 setup
.\scripts\enviroshield.ps1 up
.\scripts\enviroshield.ps1 status
.\scripts\enviroshield.ps1 down
```

`setup` checks Node/Python, creates `.env` from templates **only when absent** (existing `.env` files are never overwritten), runs `npm ci` in `backend/` and `frontend/`, creates `risk-engine/.venv` when missing, and installs `risk-engine/requirements.txt` + `requirements-dev.txt`.

`up` performs any missing setup steps, checks ports, starts the Risk Engine (`http://127.0.0.1:8010`), Node backend (`http://127.0.0.1:3001`) and Vite frontend (`http://127.0.0.1:8080`), waits for health, and writes logs to `logs/` and PID metadata to `.run/`. Running `up` twice reuses the healthy managed processes instead of starting duplicates. `down` stops only the processes recorded in `.run/` after checking PID, start time and command match; unrelated processes (for example a separately started Renode) are untouched.

Health checks:

```powershell
Invoke-RestMethod http://127.0.0.1:8010/api/health
Invoke-RestMethod http://127.0.0.1:3001/api/health
(Invoke-WebRequest http://127.0.0.1:8080/ -UseBasicParsing).StatusCode
```

Optional parameters: `-BackendPort`, `-FrontendPort`, `-RiskPort`, `-WithRenode` (starts Renode only when `renode` and `firmware/build/zephyr/zephyr.elf` exist; missing optional tools never fail the stack).

## Tests, coverage and performance

```powershell
.\scripts\enviroshield.ps1 test
.\scripts\enviroshield.ps1 coverage
.\scripts\enviroshield.ps1 perf
```

Equivalent direct commands:

```powershell
cd backend; npm test; npm run test:integration; npm run coverage; cd ..
cd risk-engine; .\.venv\Scripts\python.exe -m pytest tests -q --cov=risk_engine --cov-report=term-missing --cov-report=html:coverage/html --cov-fail-under=60; cd ..
cd frontend; npm test; npx tsc --noEmit; npm run build; cd ..
node scripts/alert-sla-test.mjs
node scripts/perf-test.mjs --duration 3000 --concurrency 4
```

HTML coverage reports: `backend/coverage/index.html` and `risk-engine/coverage/html/index.html`.

## Required and optional environment variables

Templates: `.env.example` (backend; copy to `backend/.env`) and `frontend/.env.example` (copy to `frontend/.env`). Never commit real values.

- Backend required for local stack: none (defaults work). For cloud persistence: `SUPABASE_URL` plus `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`, or `SUPABASE_PUBLISHABLE_KEY`/`SUPABASE_ANON_KEY` for token verification). `PORT` (default 3001), `RISK_ENGINE_URL` (default `http://127.0.0.1:8010`), `CORS_ORIGINS`, optional `SQLITE_DB_PATH` (default `backend/local_store.db`), optional rate-limit overrides.
- Frontend: `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (publishable key only) for Supabase Auth/cloud; `VITE_RISK_API_URL` (default `http://127.0.0.1:8010`), `VITE_BACKEND_URL` (default `http://localhost:3001`).
- Test-only deterministic overrides (normally unset): `ENVIROSHIELD_WEATHER_URL`, `ENVIROSHIELD_RIVER_URL`, `ENVIROSHIELD_USGS_URL`.

## Supabase and migrations

Cloud persistence requires the ordered migrations in `supabase/migrations/`. The current live health response reports `schema_incomplete` because `public.flood_telemetry` is missing. Do **not** assume cloud features work until an authorized operator applies the missing migrations manually in timestamp order (at minimum `20261219120000_flood_only_platform.sql`, then `20261219150000_phase2_r1_r2_complete.sql`, after the earlier migrations they depend on). See [`NFR-MIGRATION-REPORT.md`](NFR-MIGRATION-REPORT.md). The script never applies migrations or prints secret values.

Optional live/staging Supabase test (only on a throwaway sandbox project; creates and deletes test users/rows):

```powershell
cd backend; npm run test:live; cd ..
```

## Data labels

- **LIVE**: a real upstream request succeeded recently (weather/river/earthquake), with source and units shown.
- **STALE**: cached data exists but is older than its freshness window; shown as stale, not live.
- **SIMULATED**: synthetic telemetry, Renode simulation, cloud simulation, or test fixtures; always labelled SIMULATED/TEST.
- **UNAVAILABLE**: no verified data or model output (for example missing verified CWC river level is not fabricated as metres, and the legacy Kakinada `ai/model` is `not_trained`).

GloFAS discharge is labelled discharge (`m³/s`), never as actual river water level. The East Godavari Risk Engine (`risk-engine/`) is the primary trained flood model; its chronological validation hit rate is 25% and is displayed transparently.

## Optional Renode instructions

Build firmware with `west build -d firmware/build firmware -b nucleo_h753zi`, then run `renode .\enviroshield.resc` from `renode/` and `python .\renode\serial_bridge.py` from the root. Renode exposes UART on `127.0.0.1:12345`; the bridge command endpoint is `127.0.0.1:3002`. Renode/Zephyr is optional; missing tooling does not block the local app stack. Do not start Renode through `-WithRenode` if an unrelated Renode is already using port 12345.

## Resetting test data safely

1. Stop the local stack first: `.\scripts\enviroshield.ps1 down`.
2. Back up or remove only local SQLite files you intend to reset: `backend/local_store.db` (or `SQLITE_DB_PATH`) and `risk-engine/data/risk_engine.db`. Prefer renaming to `.bak-<timestamp>` over deleting.
3. Remove stale script state/logs only if no stack is running: `logs/*.log` and `.run/*.json` (keep `.run/risk-deps.installed` to avoid a slow reinstall).
4. Automated tests always use isolated temporary databases; running `test` or `coverage` does not touch the development database.
5. Never reset or truncate the live Supabase database or delete test data there without explicit authorization. `npm run test:live` is only for a dedicated sandbox project and cleans up its own rows.

## Alert SLA measurement

`node scripts/alert-sla-test.mjs` runs 20 controlled synthetic triggers through the real backend validation, threshold and location-matching path to a local WebSocket in-app delivery adapter. It records UTC trigger/visible/ack timestamps, trace IDs, languages (en/te/hi), duplicate suppression, far-recipient leakage, restart persistence and delivery rows. Results: `NFR-evidence/alert-sla-results.json` and `NFR-evidence/ALERT-SLA-EVIDENCE.md`. External SMS/WhatsApp/push are not configured and their real-world SLA is NOT verified.

## Troubleshooting

- **Port occupied**: `status` and `up` report the port and, where available, the owning PID/process. Stop the other process or pass different `-BackendPort`/`-FrontendPort`/`-RiskPort`.
- **Backend exits with `PORT must be an integer`**: a parent shell may export `PORT=0`; the orchestrator explicitly sets `PORT` for the backend child. Run via `enviroshield.ps1 up` or set `PORT=3001` before `npm start`.
- **Risk Engine unhealthy**: check `logs/risk-engine.err.log`; confirm `.\.venv\Scripts\python.exe -m pip install -r risk-engine\requirements.txt`.
- **Frontend unhealthy**: check `logs/frontend.out.log` / `frontend.err.log`; verify `frontend/node_modules` exists (`setup` reinstalls with `npm ci`).
- **Cloud login/health says schema_incomplete**: apply the migrations manually as above. Local SQLite mode still works.
- **PowerShell execution policy**: run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\enviroshield.ps1 up`.
