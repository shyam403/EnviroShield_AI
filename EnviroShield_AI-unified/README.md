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
- **Honest validation**: Leave-one-event-out hit rate **80.0%** (4/4 events detected, ROC AUC 0.9823); chronological 2023–2024 holdout hit rate **25.0%** (ROC AUC 0.9541). Both are displayed transparently.
- **Top factors & 3 rainfall scenarios**: Per-prediction top influencing factors and 3 percentile-based rainfall scenario simulations (`/api/risk/scenarios`).
- **Live town forecasts & evacuation network**: 10 towns with live Open-Meteo weather/soil forecasts and shared GloFAS discharge near Dowlaiswaram, plus 48 candidate OSM facilities and 75 OSRM-routed edges with offline schematic/Dijkstra fallback.
- **Grounded disaster assistant & audit log**: `/api/assistant/chat` and SQLite audit history in `risk-engine/data/risk_engine.db`.

See `risk-engine/DATA_VERIFICATION.md` and `documentation/RUNBOOK.md` for sources, limitations, and startup commands.
