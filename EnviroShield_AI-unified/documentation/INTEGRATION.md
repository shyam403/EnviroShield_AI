# EnviroShield AI integration

The project is an offline-first **flood only** monitoring and AI flood-prediction platform connected to a local Renode/Zephyr flood telemetry simulation.

## How the components connect

1. The Zephyr firmware runs on a simulated STM32H753 in Renode and prints flood telemetry JSON over UART (`USART3` console, 115200 baud).
2. Renode exposes the firmware UART over TCP port `12345`.
3. The Python serial bridge (`renode/serial_bridge.py`) reads the UART, validates the shared `shared/flood_telemetry_contract.json`, uploads to Supabase using the device-authenticated `ingest_flood_telemetry` RPC, and can mirror readings to the Node backend at `http://127.0.0.1:3001/api/telemetry`.
4. The backend validates the same contract, stores telemetry in SQLite and Supabase, serves `/api/telemetry/latest`, `/api/telemetry/history`, `/api/flood/alerts`, `/api/flood/predictions` and `/api/flood/predictions/run`, and broadcasts updates over WebSocket.
5. The frontend reads flood telemetry/predictions from Supabase (and/or backend APIs), displays the dashboard/map/alerts, and shows the AI model as unavailable while no trained model exists.
6. Owner controls go from the frontend to the backend and bridge, then over the Renode socket to the firmware.

The Renode sensor readings and scenarios are simulation data, not readings from physical sensors.

## Schema

- `public.flood_telemetry` — canonical flood telemetry (see `supabase/migrations/20261219120000_flood_only_platform.sql`).
- `public.flood_predictions` — per-horizon prediction rows (6/12/24/48 h), including unavailable rows while the model is not trained.
- `public.flood_alerts` — threshold alerts with dedup key, traceability to telemetry/prediction and contributing parameters.
- `public.sensor_devices` — existing station/location registry (`device_id` ↔ `station_id`).
- Legacy `sensor_telemetry` is retained as a historical archive only; client RPC access, Realtime publication and read policies are revoked.

## Authentication

The app redirects unauthenticated visitors to `/login.html`. Sign-in uses **Supabase Auth** (email/password). Roles are stored in `public.profiles.role` (database `owner` = Admin, `viewer` = Citizen), enforced with Row Level Security and owner-only RPCs. The R4 security backend (`backend/r4-routes.js`) checks the Supabase Bearer token and loads the role from the database for `/api/me`, profile, location, SOS and admin routes. See [R4-RBAC-SECURITY.md](./R4-RBAC-SECURITY.md) for the role and endpoint matrix.

## AI prediction

See `ai/README.md`. The model is intentionally `not_trained` until a real Kakinada District / Godavari Basin 2016–2025 dataset is supplied and trained through `ai/ingest_historical_data.py` and `ai/train_flood_model.py`. The API returns `flood_probability_pct: null` with `warning_status: "UNAVAILABLE"` until then.

## Run the integration

All dependency installation, migration, firmware build, startup, test and troubleshooting commands are in [RUNBOOK.md](./RUNBOOK.md).
