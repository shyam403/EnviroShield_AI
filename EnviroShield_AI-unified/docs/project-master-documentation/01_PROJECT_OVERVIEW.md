# 01 — Project Overview (EnviroShield AI)

## 1. Project introduction

**EnviroShield AI** is an environmental monitoring and early-warning application. It has a React web/PWA/Android dashboard, a Node.js Express backend, a Supabase PostgreSQL database, an optional Zephyr firmware simulation in Renode, and a Python serial bridge.

Ante simple ga: idi oka **disaster monitoring + safe-route app**. Sensors nunchi readings (flood clearance, earthquake index, air quality, water quality) teesukuni, risk level calculate chesi, alerts and maps chupistundi. Offline lo kuda map and safe route work avutayi.

Important honesty note: **the project currently has no physical sensors installed**. Every reading is either:
- **CLOUD SIMULATION** — an Admin enters values in the app; or
- **RENODE SIMULATION** — values printed by the Zephyr firmware running inside Renode.

The UI labels the real source so a simulation is never shown as a physical measurement.

## 2. Problem statement

Environmental hazards (flood, earthquake, air pollution, water pollution) change fast. People need:
- one shared view of live readings and risk,
- alerts derived from the numbers,
- a map and safe-route guidance that still works when the network is down,
- role control so not every user can change sensor data or locations.

## 3. Project objectives

1. Show live sensor readings and risk levels from one shared threshold rule set.
2. Keep an offline map and safe-route navigator working with no internet.
3. Support two roles enforced in the database:
   - **Citizen** = database role `viewer` (read-only public data + own profile/location/SOS),
   - **Admin** = database role `owner` (also simulation, sensor locations, admin console and audit logs).
4. Protect private locations and audit critical actions (R4).
5. Provide an installable PWA and a Capacitor Android build from the same code.
6. Keep the optional Renode/Zephyr pipeline for simulation work.

## 4. Main features

- **Home dashboard**: latest telemetry, overall risk, AI/rule assessment, Admin Sensor Control (when enabled).
- **Map**: two base maps:
  - **Offline map** — bundled SVG demonstration district, works with no internet.
  - **Street map (OSM)** — Leaflet + OpenStreetMap tiles, needs internet.
  - Hazard zones, road closures, shelters/places, sensor markers, safe-route search and ranking.
- **Alerts**: threshold-driven alerts, synced flood alerts, road closures.
- **Profile**: personal details, emergency contact, notification preferences, **Location Privacy & Sharing** toggle, SOS, offline cache/sync status.
- **Settings**: account and role label, Admin-only Developer Options (Sensor Control toggle, sensor location registry), telemetry/realtime status.
- **Admin Console** (`/admin` and Admin tab for Admin only): user role change (Citizen/Admin), audit log with filters and pagination.
- **R4 security backend**: Supabase token verification, DB role check, Zod validation, rate limiting, audit trail, private location/SOS storage.
- **SOS**: opens device share sheet or copies text; when online it also records an SOS row on the backend without putting coordinates in the audit log.
- **PWA**: service worker precache (17 entries in the current build) and offline shell.
- **Android**: Capacitor project with location/network permissions and native HTTP plugin for login.
- **Firmware/Renode**: Zephyr firmware on STM32H753 simulation outputs JSON telemetry over UART; Python bridge uploads it through Supabase RPC.

## 5. Technology stack (actual versions from package files)

| Layer | Technology |
| --- | --- |
| Frontend | TypeScript, React 19, TanStack Router 1.170 + TanStack Start 1.168, Vite 8.1.5, Tailwind CSS 4, Radix/shadcn UI, Recharts, Leaflet 1.9.4 + react-leaflet 5 |
| PWA | `vite-plugin-pwa` 1.3.0 (Workbox, `generateSW`) |
| Android | Capacitor 8 (`@capacitor/android`, `@capacitor/core`, `@capacitor/geolocation`, `@capacitor/network`) |
| Backend | Node.js 22, Express 5.2, `ws`, `sqlite3`, `@supabase/supabase-js`, `zod`, `express-rate-limit`, `cors`, `dotenv` |
| Database | Supabase PostgreSQL (hosted) + local SQLite file for the optional backend |
| Auth | Supabase Auth (email/password); roles in `public.profiles` with RLS |
| Realtime | Supabase Realtime (telemetry, sensor devices, hazard tables) |
| Embedded simulation | Zephyr RTOS on simulated STM32H753, Renode, Python 3 serial bridge |
| Risk engine | Shared JSON thresholds generated into firmware header, backend JS and frontend TS |

## 6. Overall architecture

```text
                 ┌─────────────────────────────────────────────┐
                 │  React app (web / PWA / Android WebView)    │
                 │  frontend/src                               │
                 └───────────────┬─────────────────────────────┘
                                 │
              Supabase JS client │ (publishable key + user JWT)
                                 ▼
                 ┌─────────────────────────────────────────────┐
                 │  Supabase (Auth + Postgres + Realtime)      │
                 │  profiles, sensor_telemetry, sensor_devices,│
                 │  hazard_zones, shelters, flood_alerts,      │
                 │  road_closures, security_audit_logs,        │
                 │  user_locations, user_location_history,     │
                 │  sos_events, user_profiles, ...             │
                 └───────────────▲──────────────┬──────────────┘
                                 │ service key  │ RLS reads
                                 │ (R4 only)    │
                 ┌───────────────┴──────────────┴──────────────┐
                 │  Local Express backend (optional)           │
                 │  backend/server.js + R4 routes, port 3001   │
                 │  SQLite local_store.db (local telemetry)    │
                 └───────────────▲─────────────────────────────┘
                                 │ HTTP telemetry / control
                 ┌───────────────┴─────────────────────────────┐
                 │  Python serial bridge (renode/serial_bridge.py)
                 │  TCP 12345 ← Renode UART, HTTP commands :3002
                 └───────────────▲─────────────────────────────┘
                                 │ UART socket
                 ┌───────────────┴─────────────────────────────┐
                 │  Renode simulation → Zephyr firmware ELF    │
                 └─────────────────────────────────────────────┘
```

### Two paths

1. **Normal cloud path**: the app talks directly to Supabase for auth, telemetry, hazard data, Realtime and owner-only RPCs. No Renode, bridge or local backend is needed.
2. **R4 security path**: the app calls the local backend (`VITE_BACKEND_URL`, default `http://localhost:3001`) with its Supabase access token for profile sync, private location sharing, SOS records, Admin Console and audit logs.
3. **Optional simulation path**: Renode runs the firmware, the bridge reads UART lines and uploads them to Supabase via `ingest_telemetry`, and optionally mirrors them to the local backend `/api/telemetry`.

## 7. Roles at a glance

| R4 name | DB `profiles.role` | Key permissions |
| --- | --- | --- |
| Citizen | `viewer` | Read public data, own profile, own location, own SOS; cannot change role/simulation |
| Admin | `owner` | All Citizen actions + Admin Console, role management, audit logs, cloud simulation, sensor locations, local control endpoints |

Role is always read from the database by the backend; the frontend never sends a trusted role. See `07_SECURITY_AND_RBAC.md`.

## 8. Current status summary (verified in this audit)

- Backend unit tests: 26/26 pass.
- Frontend tests: 14/14 pass; TypeScript check passes; build passes; lint has 0 errors (23 warnings).
- Backend `/api/health`: HTTP 200 with Supabase `connected`.
- Frontend dev server: starts on port 8080, HTTP 200.
- Live Supabase R4 migration is applied (verified in the earlier R4 live checks).
- Not verified in this audit: real Android device/emulator run, real browser GPS permission grant, browser UI end-to-end interaction.
