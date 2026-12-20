# EnviroShield AI — Flood Monitoring & AI Flood Prediction

Unified project for the EnviroShield AI flood-only platform: React/Capacitor frontend, Zephyr firmware, Renode simulation, Python serial bridge, Node backend, Supabase schema and an AI flood-prediction pipeline.

Air pollution, water pollution and earthquake monitoring are removed from the application. The flood-only telemetry contract is `shared/flood_telemetry_contract.json`; the configurable local risk thresholds are `shared/risk_thresholds.json` (v2).

## Phase 2 NFR quick start (Windows 11 / PowerShell)

The NFR work is implemented and evidenced in the existing architecture. From the project root:

```powershell
.\scripts\enviroshield.ps1 setup     # install backend/frontend npm deps from lockfiles and Risk Engine Python deps
.\scripts\enviroshield.ps1 up        # start Risk Engine (8010), backend (3001) and frontend (8080); waits for health
.\scripts\enviroshield.ps1 status    # show managed processes, health and Supabase/cloud status
.\scripts\enviroshield.ps1 down      # stop only processes started by the script
.\scripts\enviroshield.ps1 test      # backend + integration + Risk Engine pytest + frontend + TypeScript + alert SLA
.\scripts\enviroshield.ps1 coverage  # backend c8 + Risk Engine pytest-cov (60% line threshold enforced)
.\scripts\enviroshield.ps1 perf      # self-contained local performance test (mocked upstream feeds)
```

`up` is idempotent, creates missing `.env` files only from the templates, never overwrites existing `.env` files, generates `.venv` only when absent and writes logs to `logs/` and PID state to `.run/`. Ports and the optional `-WithRenode` flag can be passed as parameters; see the [project runbook](documentation/RUNBOOK.md) and root [RUNBOOK.md](RUNBOOK.md).

Reports and evidence:

- `NFR-IMPLEMENTATION-REPORT.md` — implementation details, architecture and limitations.
- `NFR-TEST-RESULTS.md` — every command, exit code, test count, coverage table and measured output.
- `NFR-PERFORMANCE-REPORT.md` — local performance test hardware, cold/warm results and thresholds.
- `NFR-ACCEPTANCE-MATRIX.md` — NFR and R1–R5 acceptance matrix.
- `NFR-MIGRATION-REPORT.md` — migration inspection, blocked cloud schema features and manual steps.
- `NFR-evidence/` — raw JSON results, alert SLA per-trigger timestamps and setup/start/test/coverage logs.
- HTML coverage: `backend/coverage/index.html` and `risk-engine/coverage/html/index.html`.

Important data honesty notes: alert SLA is measured with a **SIMULATED test WebSocket delivery adapter** (no real SMS/WhatsApp/push was sent); performance uses mocked external feeds; the East Godavari Risk Engine is the primary trained flood model while the legacy Kakinada `ai/model` stays `not_trained`. Supabase migrations are not applied automatically — see `NFR-MIGRATION-REPORT.md`.

## Structure

- `frontend/` — React, TanStack, Vite and Capacitor flood dashboard, offline SVG map and optional Leaflet + OpenStreetMap street map.
- `firmware/` — STM32H753 Zephyr flood telemetry firmware source.
- `renode/` — Renode platform/simulation scripts and the Python UART bridge.
- `backend/` — Express, SQLite and Supabase flood backend (telemetry ingestion, prediction API, alerts, R4 RBAC routes).
- `ai/` — flood prediction training pipeline, ingestion interface and inference script (model currently `not_trained`).
- `shared/` — flood telemetry contract and risk thresholds.
- `supabase/` — Supabase configuration and migrations.
- `documentation/` — runbook, integration notes and security docs.

## Flood telemetry contract

One JSON contract is shared by Renode, firmware, bridge, backend, Supabase and the frontend. Required fields:

`station_id`, `rainfall_intensity_mm_h`, `rainfall_24h_mm`, `rainfall_72h_mm`, `river_water_level_m`, `soil_moisture_pct`, `reservoir_level_m`, plus optional `water_level_rise_rate_m_h`, `river_discharge_m3_s`, `reservoir_inflow_m3_s`, `reservoir_outflow_m3_s`, `latitude`, `longitude`, `sensor_timestamp`, `provenance`, `mode`.

See `shared/flood_telemetry_contract.json` for units, ranges, required flags and the example payload. Values are read from a simulated sensor or marked `derived` / `external_weather`; a virtual sensor is never presented as a physical one.

## Normal workflow: cloud simulation (no Renode)

The app runs on its own against Supabase. Renode, the Python serial bridge and the local backend are **not** required for the cloud path.

1. Apply the Supabase migrations, including `supabase/migrations/20261219120000_flood_only_platform.sql`.
2. Configure `frontend/.env` with `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (publishable/anon key only).
3. Sign in with an owner account (new sign-ups are viewers until promoted: `select public.promote_owner('you@example.com');`).
4. **Settings → Developer Options → Sensor Control** → switch it **ON** (off by default and owner-only).
5. **Home → Flood Simulation Control** → edit rainfall intensity, river water level, water level rise rate, soil moisture and reservoir level → **Save**.
6. The snapshot is written through the owner-only `owner_set_flood_telemetry` RPC into `public.flood_telemetry`, labelled **CLOUD SIMULATION**, and pushed to signed-in apps over Supabase Realtime.

Owner-entered values are always labelled `CLOUD SIMULATION` and never presented as physical sensor measurements. Viewers can read telemetry but cannot change it; the role is re-checked in the database.

## Flood risk levels and alerts

Flood risk has five levels: `NORMAL`, `LOW`, `MODERATE`, `HIGH`, `CRITICAL`. They are computed from river water level in metres using configurable local operational thresholds in `shared/risk_thresholds.json` v2 (NORMAL < 3 m, LOW >= 3 m, MODERATE >= 4.5 m, HIGH >= 6 m, CRITICAL >= 8 m). These are **not** official river danger levels.

Alerts are generated at MODERATE, HIGH and CRITICAL, are traceable to the triggering telemetry row (`trigger_telemetry_id`) and contributing parameters, and are deduplicated per station + risk + hour.

## AI flood prediction (honest status)

- Target region: Kakinada District / Godavari Basin, historical period 2016–2025.
- Pipeline: `ai/ingest_historical_data.py`, `ai/train_flood_model.py` (Random Forest + XGBoost, chronological 70/15/15 split, sigmoid probability calibration), `ai/predict.py`.
- Current status: **`model_status: not_trained`** because no historical 2016–2025 dataset is present in the repository. The backend returns `flood_probability_pct: null` and `warning_status: "UNAVAILABLE"` for the 6/12/24/48 h horizons, and the frontend shows **MODEL NOT TRAINED / UNAVAILABLE**. No random probability or threshold formula is labelled AI.
- The rule-based dashboard assessment (`frontend/src/lib/ai-monitor.ts`) is labelled rule-based and is separate from the trained AI model.

Do not claim validated accuracy until a real dataset is ingested and `model_metadata.json` reports a trained, non-synthetic model.

## Optional Renode integration

The files in `renode/`, the Zephyr firmware and `backend/` form the optional hardware/simulation path:

- Renode socket: `127.0.0.1:12345`
- Serial bridge command HTTP server: `127.0.0.1:3002`
- Local backend and WebSocket: `127.0.0.1:3001`

The firmware uses the board's Zephyr `USART3` console at `115200` baud, connected by the Renode script to TCP port `12345`. Start the bridge after Renode:

```bash
cd renode && python serial_bridge.py
```

Bridge behaviour:

- Reads the flood JSON contract from UART, rejects obsolete pollution/earthquake fields, validates ranges/units/timestamps and uploads through the flood telemetry RPC as **RENODE SIMULATION** (`source = 'renode-simulation'`).
- An identical re-printed reading is skipped and re-sent only as a keepalive (`BRIDGE_KEEPALIVE_SECONDS`, default 30 s).
- Duplicate/gap handling uses a local spool and reconnects to Renode and Supabase; optional backend mirror URL via `TELEMETRY_BACKEND`.
- Firmware values are simulated and derived only; there is no physical sensor hardware.

## Flood map

The **Map** tab has two base maps:

- **Offline map** (default) is the bundled SVG demonstration district. It works offline and keeps hazard zones, safe-route navigation and sensor markers.
- **Street map (OSM)** uses Leaflet + OpenStreetMap tiles and shows the same overlay data: registered stations with the newest flood readings, demonstration shelters/places, flood hazard zones, road closures and the active safe route.

Data honesty: field markers are not real installed sensors. Simulated devices use a dashed ring and a **SIMULATED DEVICE** badge. The bundled demonstration coordinates sit around the Bhubaneswar area; sensor coordinates are owner-published from `sensor_devices`, not the viewer's phone GPS. The OSM tile server needs internet access; the **Offline map** needs none.

## Setup

See the [project runbook](documentation/RUNBOOK.md) for dependency installation, migration, firmware build, startup, testing and troubleshooting, and [documentation/INTEGRATION.md](documentation/INTEGRATION.md) for component connections.

## Production Configuration (Android / Mobile)

A real Android device cannot reach `localhost` or `127.0.0.1`. For production APK builds, the following environment variables **must** be set to public HTTPS URLs:

| Variable | Purpose | Production value |
|----------|---------|------------------|
| `VITE_BACKEND_URL` | R4 security backend (fusion, alerts, SOS, profile, role APIs) | `https://api.enviroshield.example.com` |
| `VITE_RISK_API_URL` | East Godavari Risk Engine (prediction, scenarios, locations) | `https://risk.enviroshield.example.com` |
| `VITE_SUPABASE_URL` | Supabase project URL | `https://<project>.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable/anon key | `sb_publishable_...` |
| `CAPACITOR_SERVER_URL` | Capacitor WebView origin (pinned to prevent session drops) | `https://app.enviroshield.example.com` |

Build-time validation (`frontend/scripts/validate-env.mjs`) runs as part of `npm run build` and **fails the production build** if any URL is missing, points to `localhost`/`127.0.0.1`, or uses cleartext HTTP.

Development defaults (`http://localhost:3001`, `http://127.0.0.1:8010`) work only on the dev machine; they are never shipped in a production APK.

A temporary LAN-development procedure is documented separately in `documentation/RUNBOOK.md` (option `-BackendPort`, `-FrontendPort`, `-RiskPort` on `enviroshield.ps1 up`), but it is **not** the production path.

## Architecture

```mermaid
graph TD
    APK[Android APK / Web App] -->|HTTPS API| LB[TLS Reverse Proxy]
    LB -->|/api| BE[Node Backend Express]
    LB -->|/api/risk| RE[Python Risk Engine FastAPI]
    BE -->|Supabase REST| SB[(Supabase Postgres + Auth)]
    BE -->|WebSocket| APK
    RE -->|joblib + CSV| MD[(model artifacts + dataset)]
    RE -->|Open-Meteo / GloFAS / USGS| EP[(External providers)]
    Renode[Renode + Serial Bridge] -->|telemetry| BE
```

### Data flow
1. Frontend (Capacitor Android) calls `VITE_BACKEND_URL/api/*` with a Supabase Bearer token.
2. Backend verifies the token against Supabase Auth, enforces R4 RBAC, and persists telemetry/alerts to Supabase (mandatory in production).
3. `/api/environment/*` is computed by `backend/env-data.js` from Open-Meteo weather, GloFAS river discharge, and USGS earthquakes — never fabricated.
4. `/api/risk/*` is proxied to the Python Risk Engine (`VITE_RISK_API_URL`), which returns trained-model predictions, top-3 factors, scenarios, and separate LOEO/chronological validation metrics.
5. Android `CapacitorHttp` routes fetch/XHR through the native HTTP client so sign-in and sync work in the WebView.

## Setup

---

## Integrated R2 Capabilities (EnviroShield_Merged)

- **Multi-language UI (en, 	e, hi)**: rontend/src/lib/i18n-core.ts, rontend/src/lib/i18n.tsx, rontend/src/components/LanguageMenu.tsx, rontend/src/lib/translations/{en,hi,te}.ts — extended with R1's 5-level flood risk labels (NORMAL, LOW, MODERATE, HIGH, CRITICAL) and flood telemetry field labels.
- **In-app & OS notifications**: @capacitor/local-notifications, rontend/src/lib/alert-notifications.ts, rontend/src/lib/phone-notifications.ts, rontend/src/components/InAppAlertModal.tsx, Android notification icon and manifest updates.
- **Critical percentage scoring & alert decision rules**: rontend/src/lib/critical-percent.ts (aligned with shared/risk_thresholds.json v2 and shared/flood_telemetry_contract.json).
- **Flood parameters breakdown & rise-rate fallback**: rontend/src/lib/flood-parameters.ts + previousTelemetry tracking in rontend/src/lib/cloud-telemetry.ts.
- **Glassmorphism, motion system & ambient background**: rontend/src/components/AmbientBackground.tsx and rontend/src/styles.css.

---

## East Godavari Flood Intelligence (Risk Tab — Integrated from Folder B)

The **Risk** tab connects to the standalone Python FastAPI service in `risk-engine/` (`http://127.0.0.1:8010`):

- **Trained & validated model**: Regularised logistic regression trained on 2,192 verified daily ERA5 + GloFAS v4 rows (2019–2024) covering 4 official East Godavari flood events (CWC, APSDMA, APSAC, NRSC).
- **Honest validation**: Leave-one-event-out hit rate **95.0%** (19/20 event days, 4/4 events detected, ROC AUC 0.9823); chronological 2023–2024 holdout hit rate **100.0%** (4/4 event days, ROC AUC 0.9541, 95% CI [0.3976, 1.0000]). Both metrics are displayed separately; LOEO does not substitute for chronological.
  - The alert threshold (0.15) is selected on 2019–2022 LOEO validation data only. The 2023–2024 chronological test set is never used for fitting, scaling, threshold selection, or model choice.
  - The chronological metric is produced by a model trained only through 2022; the final deployed artifact is retrained on all available 2019–2024 labeled data after evaluation.
- **Top factors & 3 rainfall scenarios**: Per-prediction top influencing factors and 3 percentile-based rainfall scenario simulations (`/api/risk/scenarios`).
- **Live town forecasts & evacuation network**: 10 towns with live Open-Meteo weather/soil forecasts and shared GloFAS discharge near Dowlaiswaram, plus 48 candidate OSM facilities and 75 OSRM-routed edges with offline schematic/Dijkstra fallback.
- **Grounded disaster assistant & audit log**: `/api/assistant/chat` and SQLite audit history in `risk-engine/data/risk_engine.db`.

See `risk-engine/DATA_VERIFICATION.md` and `documentation/RUNBOOK.md` for sources, limitations, and startup commands.

---

## Submission Checklist

| Area | Criterion | Status | Evidence |
|------|-----------|--------|----------|
| R1 | Weather / river / earthquake with source, timestamp, units, freshness, fallback, persistence | PARTIAL | `backend/env-data.js`, `backend/tests/live-fusion-prediction.test.js` |
| R1 | Targeted alerts, deduplication, EN/TE/HI localization, 30-day paginated history | PARTIAL | `backend/location-alerts.js`, `frontend/src/lib/alert-localization.ts`, `backend/tests/main-flow-integration.test.js` |
| R1 | No fabricated CWC river level; `river_water_level_m: null` | PASS | `backend/env-data.js`, `risk-engine/DATA_VERIFICATION.md` |
| R2 | Chronological 2023–2024 holdout ≥ 70% | PARTIAL | `risk-engine/model/validation_report.json` (100% / 4-4 days, one event only) |
| R2 | Threshold selected on 2019–2022 LOEO only, no test-set leakage | PASS | `risk-engine/scripts/train_model.py`, `risk-engine/tests/test_risk_engine.py` |
| R2 | LOEO and chronological reported separately | PASS | `risk-engine/model/validation_report.json` |
| R2 | Binomial confidence intervals on chronological hit rate | PASS | `risk-engine/model/validation_report.json` |
| R3 | Safe routing, no-safe-route outcome, shelter selection | PASS | `frontend/src/lib/routing.ts`, `frontend/src/lib/routing.test.ts` |
| R3 | SOS: consent, one-tap, 30s updates × 15 min, stop, background limitation | PARTIAL | `frontend/src/lib/sos-tracking.ts`, `frontend/src/routes/index.tsx` |
| R3 | Offline pack < 10 MB | NOT VERIFIED | — |
| R4 | Citizen/Admin RBAC across API and UI | PASS | `backend/tests/r4.test.js`, `backend/auth.js` |
| R4 | Auth failures, 429 rate limits, location privacy, audit logs | PASS | `backend/tests/r4.test.js` |
| R4 | Supabase leaked-password protection (manual toggle) | NOT VERIFIED | Manual Supabase Dashboard action required |
| R5 | en / te / hi translations, language persists | PASS | `frontend/src/lib/i18n.tsx`, `frontend/src/lib/i18n.test.ts` |
| R5 | TTS selected-language, "voice unavailable" state | PARTIAL | `frontend/src/lib/tts.ts`, `frontend/src/lib/tts.test.ts` |
| R5 | Onboarding ≤ 5 steps, replayable | PASS | `frontend/src/lib/onboarding.ts`, `frontend/src/lib/onboarding.test.ts` |
| R5 | 360 px width, no horizontal overflow | PASS | `frontend/src/styles.css` |
| NFR | ≥ 60% coverage backend + risk engine | PASS | 95.13% risk engine, backend c8 |
| NFR | One-command setup/start/status/stop/test/coverage | PASS | `scripts/enviroshield.ps1` |
| Android | `VITE_BACKEND_URL` / `VITE_RISK_API_URL` production HTTPS | PARTIAL | `frontend/src/lib/api.ts`, `frontend/src/lib/risk-prediction.ts` |
| Android | Build-time validation fails on localhost / missing URL | PASS | `frontend/scripts/validate-env.mjs` |
| Android | `INTERNET` permission, no weakened cleartext | PARTIAL | Capacitor Android config |
| Submission | `phase2-final` Git tag (created by user) | NOT VERIFIED | User action required |

### Manual actions required (do not claim until performed)
1. **Public HTTPS backend deployment** — Deploy Node backend behind TLS; set `VITE_BACKEND_URL`, `CORS_ORIGINS`, `NODE_ENV=production`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.
2. **CWC / official river-level provider access** — If available, add a provider adapter returning `river_water_level_m`; otherwise retain `null` and `UNAVAILABLE`.
3. **Supabase leaked-password protection** — Enable via Authentication → Password Security → Enable Leaked Password Protection in Supabase Dashboard.
4. **Real Android device tests** — Install APK on a physical device; verify environmental values load over public HTTPS backend.
5. **15-minute SOS test** — Verify periodic location updates on a real device.
6. **Renode live E2E** — Run Renode → serial bridge → backend → database ingestion end-to-end.
7. **Clean VM setup** — Verify `enviroshield.ps1 setup` works on an untouched VM.
8. **Three-minute demo recording** — Record from real app behavior (not simulated).
9. **Final Git tag/commit** — User creates `phase2-final` tag after review.

### Blockers (cannot be resolved without external input)
- **Public HTTPS backend URL** — Required for production Android APK; `localhost` defaults are rejected at build time.
- **CWC river-level feed** — Not available as a reproducible public provider; `river_water_level_m` remains `null`.
- **Supabase account permission** — Leaked-password protection toggle requires Supabase Dashboard access.
- **Physical Android device** — Required for live-values, TTS playback, SOS 15-minute test, and demo recording.

