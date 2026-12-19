# EnviroShield AI: setup and run

This is the single source of truth for installing, starting, and checking the local EnviroShield AI simulation. The commands below assume PowerShell is open at the `EnviroShield_AI-unified` project root.

## NFR one-command workflow (PowerShell)

For the local NFR stack (East Godavari Risk Engine on 8010, Node backend on 3001, Vite frontend on 8080):

```powershell
.\scripts\enviroshield.ps1 setup     # prerequisites, .env templates only if absent, npm ci both apps, Risk Engine venv + pip deps
.\scripts\enviroshield.ps1 up        # start stack (installs missing deps first), wait for health; idempotent
.\scripts\enviroshield.ps1 status    # managed PIDs, health URLs, Supabase/cloud status
.\scripts\enviroshield.ps1 down      # stop only processes started by the script
.\scripts\enviroshield.ps1 test      # backend + integration + pytest + frontend + tsc + alert SLA
.\scripts\enviroshield.ps1 coverage  # backend c8 and Risk Engine pytest-cov, 60% line threshold
.\scripts\enviroshield.ps1 perf      # self-contained performance test with mocked upstream feeds
```

Logs go to `logs/` and PID metadata to `.run/`. Health checks: `http://127.0.0.1:8010/api/health`, `http://127.0.0.1:3001/api/health`, `http://127.0.0.1:8080/`. Optional `-WithRenode` starts Renode only if the executable and `firmware/build/zephyr/zephyr.elf` exist. The script never overwrites `.env`, never applies Supabase migrations and never prints secret values. See root [`RUNBOOK.md`](../RUNBOOK.md) for the NFR quick reference (data labels LIVE/STALE/SIMULATED/UNAVAILABLE, safe test-data reset, alert SLA, staging live test) and the NFR reports for evidence.

## Requirements

- Node.js 22.18 or newer and npm (the frontend unit tests execute TypeScript directly through `node --test`)
- Python 3
- Zephyr `west` and the Zephyr SDK, for building the firmware
- Renode
- An internet connection only for the optional **Street map (OSM)**; the **Offline map** and the rest of the app need no map network access

## One-time setup

Install the frontend and backend dependencies from the project root:

```powershell
Push-Location .\backend
npm ci
Pop-Location

Push-Location .\frontend
npm ci
Pop-Location
```

`frontend/package-lock.json` (npm) and `frontend/bun.lock` (Bun) are both committed. This runbook uses **npm**: `npm ci` is authoritative here and the committed `package-lock.json` is in sync with `package.json`. If you prefer Bun, install with `bun install` and run scripts with `bun run`, which uses `bun.lock` — pick one package manager per checkout and never mix them, or the two lockfiles drift apart.

Create separate local environment files from the safe templates:

```powershell
Copy-Item .\.env.example .\backend\.env
Copy-Item .\frontend\.env.example .\frontend\.env
```

In `backend\.env`, configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for server-side telemetry persistence. `SUPABASE_SECRET_KEY` is also accepted for a Supabase server secret key. For local-only operation without cloud sync, leave the Supabase variables empty; telemetry continues to use SQLite.

In `frontend\.env`, configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for browser-side Supabase reads and Realtime. Only use the publishable/anon key in frontend configuration. Never put `SUPABASE_SERVICE_ROLE_KEY` in `frontend\.env`, a `VITE_` variable, or client code.

The backend reads `backend\.env` (with the project-root `.env` retained as a local compatibility fallback). The frontend reads only `frontend\.env`. These files are ignored by Git; keep the example files blank and do not commit real credentials.

## Render preparation (not deployed)

The Express backend can be started by Render with the backend directory as its root, `npm ci` as the build command, and `npm start` as the start command. Render supplies `PORT`. Set `NODE_ENV=production`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `CORS_ORIGINS` in the Render environment settings; use the web app’s exact origin(s) for `CORS_ORIGINS`. Do not upload `.env` files or put credentials in deployment configuration.

In production, telemetry inserts and latest/history reads use the Supabase `flood_telemetry` table created by `supabase/migrations/20261219120000_flood_only_platform.sql`; the local SQLite file is retained for local development and is not the durable production telemetry store. The `/api/health` response reports backend status and Supabase configuration/connectivity separately. Renode control endpoints return `501` in production; remote controls are not implemented. No Render blueprint or service has been created.

Frontend authentication is **Supabase Auth** (email/password); there is no shared demo account. New sign-ups are viewers (R4 Citizen) until promoted to owner (R4 Admin) with `select public.promote_owner('you@example.com');` or from the Admin Console.

R4 security on the local Express backend: user routes (`/api/me`, `/api/profile/me`, `/api/location/*`, `/api/sos*`, `/api/admin/*`, `/api/auth/*`) require a Supabase Bearer token, and the role is read from `public.profiles` on every request. `POST /api/telemetry` is the bridge ingestion endpoint: it validates the flood contract and rate-limits readings, while the Renode bridge authenticates each reading to Supabase with the device secret from `renode/.env` before calling `ingest_flood_telemetry`. `POST /api/sensors/manual`, `/api/sensors/mode` and `/api/control` require an Admin token and return `501` in production. CORS is not an authentication mechanism. Use HTTPS and explicit `CORS_ORIGINS` before exposing the backend. See [R4-RBAC-SECURITY.md](./R4-RBAC-SECURITY.md) for the endpoint and role matrix.

Build the firmware before the first simulation run, and again after changing firmware:

```powershell
west build -d firmware/build firmware -b nucleo_h753zi
```

Renode loads `firmware/build/zephyr/zephyr.elf`. If that file already exists and the firmware has not changed, you can skip the build.

## Normal workflow: cloud simulation (no Renode, bridge or local backend)

> R4 note: the Admin Console (`/admin`), private location sharing and server-side SOS records use the local security backend on port `3001`. Start it with `cd backend && npm start` when you demo those features; the dashboard, maps, alerts and local SOS share/copy still work without it.

The Android/web app uses Supabase directly and needs only `frontend/.env` configured. Sign in with an owner account, open **Settings → Developer Options**, switch **Sensor Control** on, then open **Home → Flood Simulation Control**, edit rainfall intensity (mm/h), river water level (m), water level rise rate (m/h), soil moisture (%) and reservoir level (m), and press **Save**. Developer Options (and the control panel) are hidden for viewer accounts and are off by default for owners. The snapshot is written by the owner-only `owner_set_flood_telemetry` RPC into `flood_telemetry`, labelled **CLOUD SIMULATION**, and pushed to every signed-in app over Supabase Realtime. Viewers are read-only, enforced in the database.

### Sensor locations (map markers)

Sensor pins come from `public.sensor_devices`, a metadata table whose `device_id` matches `station_id` in `flood_telemetry` (for example `ENVIRO-001`). It is created by `supabase/migrations/20261204090000_sensor_device_locations.sql`, which is additive and idempotent. Apply it once in the Supabase SQL editor (paste the file) or with the Supabase CLI before expecting a sensor marker. Until then the app shows **“Sensor location registry not installed”** and plots nothing.

Access: signed-in accounts can `SELECT`; only an account whose `profiles.role` is `owner` can insert, update or delete, enforced by RLS (`public.is_owner()`), not by hiding the UI. A trigger stamps `updated_by` from `auth.uid()` and `last_location_at` whenever coordinates change, so a client cannot attribute a write to another account.

Enter coordinates in **Settings → Developer Options → Sensor locations**, either as decimal latitude/longitude or with **Pick on map**. Values are validated in the browser (-90…90 / -180…180, both-or-neither) and again by table constraints. A device with no coordinates, an inactive device, or a device outside the bundled offline map extent stays unplotted and is labelled that way; no fallback coordinate and no viewer GPS position is ever used.

The map opens one Realtime channel for `flood_telemetry` (newest row kept per `station_id`) and one for `sensor_devices`. Reconnects and returning to the foreground trigger a small snapshot query instead of polling; while the registry table does not exist the registry channel is not joined at all, so there is no retry loop.

### Map modes: Offline map and Street map (Leaflet + OpenStreetMap)

The **Map** tab has a base-map switch under the title bar:

- **Offline map** (default): bundled SVG demonstration district in `frontend/src/components/MapCanvas.tsx`. No internet is needed. Hazard zones, places, road closures, sensor markers, safe-route navigation and the legend all work offline.
- **Street map (OSM)**: Leaflet 1.9.4 + react-leaflet 5.0.0 map in `frontend/src/components/OsmMapCanvas.tsx`, loaded on demand by `frontend/src/components/StreetMap.tsx` (client-only dynamic import inside a browser effect, so it is safe with TanStack Start server rendering). It uses the standard OpenStreetMap tile layer `https://tile.openstreetmap.org/{z}/{x}/{y}.png`.

Street map network requirement and attribution:

- Tiles need internet access to `tile.openstreetmap.org` over HTTPS (port 443). No paid map service and no API key are used.
- **© OpenStreetMap contributors** with a link to `https://www.openstreetmap.org/copyright` is always shown in the map corner (Leaflet attribution control).
- Use the public OSM tile server for normal interactive viewing only; do not bulk-download tiles or use it as an offline tile store.
- If tiles fail, the map shows **“Street map tiles did not load”** with **Retry tiles**. Marker overlays, zones and the Offline map keep working. On a phone or laptop with no internet, use **Offline map**.

What the street map overlays show:

- **Sensor markers** from `sensor_devices` (active devices with published coordinates only). Simulated devices use a dashed ring and a **SIMULATED DEVICE** badge. A popup shows the station name, risk level, the latest flood readings (river water level, rainfall intensity, rise rate, soil moisture, reservoir level), freshness and the demonstration note, plus **Open details panel**.
- **Places** (shelters, hospitals, safe zones and other bundled demonstration places), **hazard zones** from `hazard_zones` or the bundled dataset, **road closures** from `road_closures` and the **active safe route**. Popups label the demonstration/illustrative data.
- **Fit map to all markers** (expand icon in the right-hand map controls), Leaflet zoom controls and the existing custom +/− zoom buttons, layer switches and legend.
- The bundled demonstration coordinates sit in the Bhubaneswar area, so OpenStreetMap shows real streets under the labelled synthetic overlay. These are demonstration positions, not verified physical sensor installations.

Renode, the serial bridge and the local backend are optional and are not part of this workflow. The section below is kept for that optional hardware/simulation integration.

## Optional: legacy local Renode pipeline

The backend, Renode, serial bridge, and frontend can also run together for firmware work. Open four PowerShell terminals at the project root and run one command in each, in this order.

### 1. Backend

```powershell
Set-Location .\backend
npm start
```

The backend serves HTTP and WebSocket traffic on `http://127.0.0.1:3001` and stores telemetry in `backend\local_store.db`. Supabase is optional.

### 2. Renode simulation

```powershell
Set-Location .\renode
renode .\enviroshield.resc
```

If `renode` is not on `PATH`, run the Renode executable installed on your machine and pass it `.\enviroshield.resc` while in the `renode` directory. The script opens the simulated UART on port `12345` and loads the firmware built above.

### 3. Serial bridge

```powershell
python .\renode\serial_bridge.py
```

The bridge connects Renode's UART to Supabase (`ingest_flood_telemetry`, device-authenticated), optionally mirrors readings to `TELEMETRY_BACKEND`, and exposes its command endpoint on `127.0.0.1:3002`. It retries the Renode connection if Renode is not ready yet. Identical consecutive readings are suppressed and only refreshed as a keepalive (`BRIDGE_KEEPALIVE_SECONDS`, default 30 s), so a steady Renode value does not overwrite a newer owner cloud-simulation reading every two seconds.

### 4. Frontend

```powershell
Set-Location .\frontend
npm run dev
```

Vite serves the app at `http://localhost:8080` (port 8080 is pinned in the shared Vite config; Vite prints the URL). Sign-in is **Supabase Auth** — there is no shared demo account. Create an account in your Supabase project and sign in; new accounts are viewers until promoted with `select public.promote_owner('you@example.com');`. Authentication and the owner/viewer split are enforced by Supabase (RLS plus owner-only RPCs), not by the client.

## Change simulated values from the app (cloud path, no Renode)

1. Open **Settings → Developer Options** and switch **Sensor Control** on (owner only, off by default).
2. Open the Home tab and find **Flood Simulation Control**.
3. Set flood values (this writes a `CLOUD SIMULATION` snapshot straight to Supabase `flood_telemetry`):
   - **Rainfall intensity:** mm/h
   - **River water level:** metres
   - **Water-level rise rate:** m/h (optional)
   - **Soil moisture:** %
   - **Reservoir level:** metres
4. Press **Save**. Both the owner app and every viewer app update over Realtime; the panel reports if delivery fails.
5. Switch **Sensor Control** off again to remove the panel from Home. The setting persists on the device.

Example: enter rainfall intensity `42`, river water level `6.4`, rise rate `0.35`, soil moisture `78` and reservoir level `14.2`, then apply. The Home cards should show `HIGH` risk (configured local thresholds, not official danger levels).

### Risk classification thresholds

Every tier of the system classifies flood readings with one shared specification,
`shared/risk_thresholds.json` v2. The firmware header, backend and frontend files are generated from it — do not edit them by hand. After changing the JSON, run:

```
node scripts/gen_risk_thresholds.mjs
```

| Level | River water level (m) |
| --- | --- |
| CRITICAL | `>= 8.0` |
| HIGH | `>= 6.0` |
| MODERATE | `>= 4.5` |
| LOW | `>= 3.0` |
| NORMAL | `< 3.0` |

Notes:

- These are **configurable local operational thresholds**, not official river danger levels.
- Numeric river level is authoritative. Backend and frontend recompute the label from the number and ignore any stale label sent by a client.
- Missing or unrecognised input never resolves to NORMAL.
- Alerts are generated at MODERATE/HIGH/CRITICAL, deduplicated per station + risk + hour, and traceable to the triggering telemetry row.

## Verify the simulation

Check backend health and the latest telemetry from another PowerShell terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:3001/api/health
Invoke-RestMethod http://127.0.0.1:3001/api/telemetry/latest
```

Confirm the values and `received_at` timestamp change after applying a command. The latest endpoint returns `null` until the first telemetry message is received. Check predictions with `Invoke-RestMethod http://127.0.0.1:3001/api/flood/predictions` — while the model is `not_trained` it returns `flood_probability_pct: null` and `warning_status: UNAVAILABLE` for 6/12/24/48 h. Check alerts with `Invoke-RestMethod http://127.0.0.1:3001/api/flood/alerts`.

## Optional Android run

With the backend, Renode, and bridge running, connect an Android device or start an emulator, then run:

```powershell
Set-Location .\frontend
npx cap run android
```

The Android emulator uses `10.0.2.2` to reach the host backend. Android tooling and a configured Capacitor project are required.

## Hackathon demo checklist and script

Before the demo:

1. `cd frontend` then `npm ci`, then `npm run dev`; open `http://localhost:8080`.
2. Sign in with your Supabase account (Citizen or Admin). Keep **Offline map** as the fallback if the venue Wi-Fi blocks `tile.openstreetmap.org`.
3. Optional: `cd backend`, `npm start` for the local SQLite API (health: `http://127.0.0.1:3001/api/health`).
4. Verify `npm test` passes and `grep`-free secret hygiene: never show `frontend/.env`, `backend/.env` or `renode/.env` on screen.

Suggested 5-minute flow:

1. **Home**: live readings, risk state, AI/rule-engine assessment. Say clearly that readings are synthetic/simulated.
2. **Map**: show the default **Offline map**; switch to **Street map (OSM)**; click a sensor marker and a shelter marker to show popups and **Open details panel**; test zoom and **Fit map to all markers**; open **Layers**; switch back to **Offline map** to show offline capability.
3. **Alerts**: threshold-driven alerts.
4. **Settings → Developer Options**: owner-only Sensor Control and Sensor locations (Pick on map).
5. Optional **Renode/Zephyr** mention: explain the firmware/simulation pipeline and show `renode/` files; only claim live Renode ingestion if you actually verified the full Renode → bridge → Supabase path.

Known limitations to state honestly:

- OpenStreetMap tiles need internet; the app has a bundled offline demonstration map, not offline OSM tiles.
- All field data is simulated or owner-entered (`CLOUD SIMULATION`, `RENODE SIMULATION`); no physical sensor hardware is deployed.
- The Android APK must be rebuilt after frontend changes (`npm run build`, `npx cap sync android`, then Gradle `assembleDebug`) and tested on a real device before judging; map tiles need internet on the phone too.
- The FastAPI/Supabase-style cloud features depend on the Supabase project being reachable; if the endpoint returns HTTP 5xx/526, cloud login/data fail (the app shows a clear network message).

## Troubleshooting

- **Renode cannot load the ELF:** build the firmware from the project root using the command in One-time setup.
- **Renode reports a `LoadELF` parameter error:** start Renode from the `renode` directory and confirm `enviroshield.resc` points to `@../firmware/build/zephyr/zephyr.elf`.
- **Bridge keeps retrying Renode:** make sure Renode is running `renode\enviroshield.resc` and port `12345` is available.
- **No telemetry in the app:** check that the processes are running (Renode, bridge, optional backend); verify the backend at `/api/health`, then check the bridge and backend logs.
- **Frontend cannot reach the backend:** confirm port `3001` is available and the backend is running.
- **Cloud sync reports a configuration warning:** local SQLite telemetry continues to work; configure Supabase only if cloud persistence is needed.
- **Street map shows “Street map tiles did not load”:** the device cannot reach `tile.openstreetmap.org` over HTTPS (offline, firewall or DNS). Check the connection and press **Retry tiles**, or use **Offline map**, which needs no network. Markers and zones still work on a blank map background.
- **Street map is slow or blocked on venue Wi-Fi:** OpenStreetMap tiles are fetched over the internet on every first view. Use **Offline map** for the demo; cached tiles may still show after a previous online view.
- **Login or cloud sync fails with a network message:** check that the Supabase project is active and reachable; an HTTP 526/5xx response from the Supabase host blocks cloud login and data until the service is back.
- **`npm run lint` appears to hang:** `eslint .` also walks the generated `android/` folders. Run `npx eslint src` instead (about 10 s). It now passes with 0 errors and 23 non-blocking warnings (React fast-refresh and hook dependency warnings).

## Pipeline overview

Zephyr firmware runs in Renode and emits flood telemetry JSON over UART using `shared/flood_telemetry_contract.json`. The serial bridge validates that output and uploads each reading to Supabase through the device-authenticated `ingest_flood_telemetry` RPC (labelled `RENODE SIMULATION`), and exposes a command endpoint on `127.0.0.1:3002` for dashboard control commands. The optional local Express backend validates the same contract, stores telemetry in SQLite, serves HTTP/WebSocket on `127.0.0.1:3001`, and provides `/api/flood/predictions` and `/api/flood/alerts`. The app's normal cloud path reads Supabase directly.

## Flood schema migration and AI prediction

1. Apply `supabase/migrations/20261219120000_flood_only_platform.sql` in the Supabase SQL editor or with the Supabase CLI. It creates `flood_telemetry`, `flood_predictions`, extends `flood_alerts`, adds the flood risk classifier, ingestion/owner RPCs, RLS, indexes and Realtime publication. Legacy `sensor_telemetry` is kept only as a non-client-readable archive.
2. Risk thresholds are configurable local operational thresholds in `shared/risk_thresholds.json` v2 (5 levels on river water level); regenerate with `node scripts/gen_risk_thresholds.mjs` after edits. They are not official danger levels.
3. AI model status is `ai/model/model_metadata.json`. It is currently `not_trained` because no historical Kakinada/Godavari 2016–2025 dataset is included. The API returns `flood_probability_pct: null` and `warning_status: "UNAVAILABLE"` for 6/12/24/48 h; the UI shows MODEL NOT TRAINED.
4. To train honestly: install `pip install -r ai/requirements.txt`, populate `ai/data/` using `python ai/ingest_historical_data.py --help`, run `python ai/train_flood_model.py --data <csv>`, and verify `model_metadata.json` reports `model_status: "trained"` with `validation.synthetic_smoke_only` false before claiming any accuracy.

---

## Integrated R2 Capabilities (EnviroShield_Merged)

- **Multi-language UI (en, 	e, hi)**: rontend/src/lib/i18n-core.ts, rontend/src/lib/i18n.tsx, rontend/src/components/LanguageMenu.tsx, rontend/src/lib/translations/{en,hi,te}.ts — extended with R1's 5-level flood risk labels (NORMAL, LOW, MODERATE, HIGH, CRITICAL) and flood telemetry field labels.
- **In-app & OS notifications**: @capacitor/local-notifications, rontend/src/lib/alert-notifications.ts, rontend/src/lib/phone-notifications.ts, rontend/src/components/InAppAlertModal.tsx, Android notification icon and manifest updates.
- **Critical percentage scoring & alert decision rules**: rontend/src/lib/critical-percent.ts (aligned with shared/risk_thresholds.json v2 and shared/flood_telemetry_contract.json).
- **Flood parameters breakdown & rise-rate fallback**: rontend/src/lib/flood-parameters.ts + previousTelemetry tracking in rontend/src/lib/cloud-telemetry.ts.
- **Glassmorphism, motion system & ambient background**: rontend/src/components/AmbientBackground.tsx and rontend/src/styles.css.

---

## Running the East Godavari Flood-Risk API (`risk-engine/`)

`powershell
Set-Location .\risk-engine
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn risk_engine.api:app --host 127.0.0.1 --port 8010
`

Health check: `http://127.0.0.1:8010/api/health`
Set `VITE_RISK_API_URL=http://127.0.0.1:8010` in `frontend/.env` (also the default when unset).
