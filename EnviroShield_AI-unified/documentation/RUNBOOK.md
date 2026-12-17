# EnviroShield AI: setup and run

This is the single source of truth for installing, starting, and checking the local EnviroShield AI simulation. The commands below assume PowerShell is open at the `EnviroShield_AI-unified` project root.

## Requirements

- Node.js 22.18 or newer and npm (the frontend unit tests execute TypeScript directly through `node --test`)
- Python 3
- Zephyr `west` and the Zephyr SDK, for building the firmware
- Renode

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

In production, telemetry inserts and latest/history reads use the existing Supabase `sensor_telemetry` table; the local SQLite file is retained for local development and is not the durable production telemetry store. The `/api/health` response reports backend status and Supabase configuration/connectivity separately. Renode control endpoints return `501` in production; remote controls are not implemented. No Render blueprint or service has been created.

The current demo login is a browser-local flag, not production authentication. Backend API routes, including telemetry ingestion, do not yet enforce user or bridge authentication; CORS is not an authentication mechanism. Do not expose the backend publicly until authentication and authorization are implemented in a later approved phase.

Build the firmware before the first simulation run, and again after changing firmware:

```powershell
west build -d firmware/build firmware -b nucleo_h753zi
```

Renode loads `firmware/build/zephyr/zephyr.elf`. If that file already exists and the firmware has not changed, you can skip the build.

## Normal workflow: cloud simulation (no Renode, bridge or local backend)

The Android/web app uses Supabase directly and needs only `frontend/.env` configured. Sign in with an owner account, open **Settings → Developer Options**, switch **Sensor Control** on, then open **Home → Sensor Control**, edit the four values and press **Save**. Developer Options (and the Sensor Control panel) are hidden for viewer accounts and are off by default for owners. The snapshot is written by the owner-only `owner_set_telemetry` RPC, labelled **CLOUD SIMULATION**, and pushed to every signed-in app over Supabase Realtime. Viewers are read-only, enforced in the database.

A saved snapshot takes precedence over the Renode feed for two minutes: `ingest_telemetry` returns `accepted: false` for device readings during that window, so a running bridge cannot replace the owner's values seconds later. Renode resumes automatically afterwards (the bridge logs `HELD … reading not stored` and does not spool those readings).

### Sensor locations (map markers)

Sensor pins come from `public.sensor_devices`, a metadata table keyed by the same `device_id` that `sensor_telemetry` uses. It is created by `supabase/migrations/20261204090000_sensor_device_locations.sql`, which is additive and idempotent. Apply it once in the Supabase SQL editor (paste the file) or with the Supabase CLI before expecting a sensor marker. Until then the app shows **“Sensor location registry not installed”** and plots nothing.

Access: signed-in accounts can `SELECT`; only an account whose `profiles.role` is `owner` can insert, update or delete, enforced by RLS (`public.is_owner()`), not by hiding the UI. A trigger stamps `updated_by` from `auth.uid()` and `last_location_at` whenever coordinates change, so a client cannot attribute a write to another account.

Enter coordinates in **Settings → Developer Options → Sensor locations**, either as decimal latitude/longitude or with **Pick on map**. Values are validated in the browser (-90…90 / -180…180, both-or-neither) and again by table constraints. A device with no coordinates, an inactive device, or a device outside the bundled offline map extent stays unplotted and is labelled that way; no fallback coordinate and no viewer GPS position is ever used.

The map opens one Realtime channel for `sensor_telemetry` (all devices, newest row kept per device) and one for `sensor_devices`. Reconnects and returning to the foreground trigger a small snapshot query instead of polling; while the registry table does not exist the registry channel is not joined at all, so there is no retry loop.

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

The bridge connects Renode's UART to Supabase (`ingest_telemetry`, device-authenticated) and exposes its command endpoint on `127.0.0.1:3002`. It retries the Renode connection if Renode is not ready yet. Identical consecutive readings are suppressed and only refreshed as a keepalive (`BRIDGE_KEEPALIVE_SECONDS`, default 30 s), so a steady Renode value does not overwrite a newer owner cloud-simulation reading every two seconds.

### 4. Frontend

```powershell
Set-Location .\frontend
npm run dev
```

Vite serves the app at `http://localhost:8080` (port 8080 is pinned in the shared Vite config; Vite prints the URL). Sign-in is **Supabase Auth** — there is no shared demo account. Create an account in your Supabase project and sign in; new accounts are viewers until promoted with `select public.promote_owner('you@example.com');`. Authentication and the owner/viewer split are enforced by Supabase (RLS plus owner-only RPCs), not by the client.

## Change simulated values from the app (cloud path, no Renode)

1. Open **Settings → Developer Options** and switch **Sensor Control** on (owner only, off by default).
2. Open the Home tab and find **Sensor Control**.
3. Set the four values (this writes a `CLOUD SIMULATION` snapshot straight to Supabase):
   - **Water clearance:** `0–200` cm
   - **Earthquake:** `0–100` percent
   - **Air quality:** `0–100` percent
   - **Water quality:** `0–100` percent
4. Press **Save**. Both the owner app and every viewer app update over Realtime; the panel reports if delivery fails.
5. Switch **Sensor Control** off again to remove the panel from Home. The setting persists on the device.

Example: enter water clearance `45`, earthquake `10`, air quality `75`, and water quality `90`, then apply. The Home cards should report these values. Entering `10` cm water clearance or `30` earthquake should show high risk for that sensor.

### Risk classification thresholds

Every tier of the system classifies sensor readings with one shared specification,
`shared/risk_thresholds.json`. The firmware header `firmware/src/risk_thresholds.h`
is generated from it — do not edit the header by hand. After changing the JSON, run:

```
node scripts/gen_risk_thresholds.mjs
```

| Level | Flood clearance | Air quality | Water quality | Earthquake level |
| --- | --- | --- | --- | --- |
| CRITICAL | `<= 8` cm | — | — | — |
| HIGH | `9–12` cm | `<= 54` % | `<= 64` % | `>= 25` |
| MEDIUM | `13–20` cm | `55–69` % | `65–79` % | `18–24` |
| LOW | `>= 21` cm | `>= 70` % | `>= 80` % | `< 18` |

Notes:

- Flood uses **water clearance in centimetres**, not a water height: a smaller
  number means water is closer to the sensor and is more dangerous.
- Air and water quality are **purity percentages**: smaller is worse.
- The earthquake level is a **0–100 seismic index**, not a Richter magnitude.
- Bounds are inclusive on the dangerous side, so exactly 12 cm is HIGH and
  exactly 20 cm is MEDIUM.
- Numeric readings are authoritative. The backend and frontend recompute every
  classification from the numbers and ignore any risk label sent by a client.
  A label that cannot be recognised is treated as MEDIUM, never as SAFE.

## Verify the simulation

Check backend health and the latest telemetry from another PowerShell terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:3001/api/health
Invoke-RestMethod http://127.0.0.1:3001/api/telemetry/latest
```

Confirm the values and `received_at` timestamp change after applying a command. The latest endpoint returns `null` until the first telemetry message is received.

## Optional Android run

With the backend, Renode, and bridge running, connect an Android device or start an emulator, then run:

```powershell
Set-Location .\frontend
npx cap run android
```

The Android emulator uses `10.0.2.2` to reach the host backend. Android tooling and a configured Capacitor project are required.

## Troubleshooting

- **Renode cannot load the ELF:** build the firmware from the project root using the command in One-time setup.
- **Renode reports a `LoadELF` parameter error:** start Renode from the `renode` directory and confirm `enviroshield.resc` points to `@../firmware/build/zephyr/zephyr.elf`.
- **Bridge keeps retrying Renode:** make sure Renode is running `renode\enviroshield.resc` and port `12345` is available.
- **No telemetry in the app:** check that all four processes are running; verify the backend at `/api/health`, then check the bridge and backend logs.
- **Frontend cannot reach the backend:** confirm port `3001` is available and the backend is running.
- **Cloud sync reports a configuration warning:** local SQLite telemetry continues to work; configure Supabase only if cloud persistence is needed.

## Pipeline overview

Zephyr firmware runs in Renode and emits UART telemetry. The serial bridge forwards that telemetry to the local Node backend, which stores it in SQLite, optionally syncs it to Supabase, and serves it to the frontend over HTTP/WebSocket. The bridge also forwards dashboard control commands to Renode.
