# 🌍 EnviroShield AI

**Environmental monitoring and early-warning platform**

EnviroShield AI is a **flood-only** monitoring and AI flood-prediction platform. It turns river level, rainfall, soil moisture and reservoir readings into real-time flood risk states, alerts and evacuation guidance in a single dashboard.

This README describes the **`frontend/` package**: the React application (web, installable PWA and Android build). The project root one directory up holds the firmware, simulation, backend and database parts. For install, build and troubleshooting commands, `../documentation/RUNBOOK.md` is the single source of truth.

---

## 🚨 Problem

Environmental hazards develop quickly, and delayed information costs response time. Monitoring that depends on manual observation or isolated sensors gives no shared picture of what is happening, and none of it helps a person decide where to go.

---

## 💡 Our Solution

Sensor readings are classified by one shared threshold specification, stored with their real source, and pushed to every connected client over Supabase Realtime:

- 📊 Live flood readings: river water level, rainfall intensity, 24 h/72 h rainfall, rise rate, river discharge, soil moisture, reservoir level/inflow/outflow
- 🚨 Five flood risk levels (NORMAL / LOW / MODERATE / HIGH / CRITICAL) and threshold alerts
- 🌊 AI flood probability for 6, 12, 24 and 48 h horizons (shown as unavailable until a real trained model exists)
- 📈 Stored telemetry history, station monitoring and flood charts
- 🗺️ Offline map with hazard zones and a safe-route navigator for evacuation, plus an optional **Street map (OSM)** built with Leaflet + OpenStreetMap
- 📈 Latest-per-device telemetry with event history
- 👥 Two roles enforced in the database: `owner` (may publish readings) and `viewer` (read-only)
- 📱 One codebase for web, installable PWA and Android (Capacitor)

### What the "AI" part is today

Risk scoring uses a **deterministic rule engine** with configurable local operational thresholds in `../shared/risk_thresholds.json` v2 (generated into firmware, backend and frontend). It is not an official danger level and is labelled as rule-based.

The real AI flood prediction pipeline lives in `../ai/` (Random Forest + XGBoost, chronological split, calibration). It is currently **`not_trained`** because no 2016–2025 Godavari Basin dataset is included. The API and UI return/show no probability (`UNAVAILABLE`) instead of inventing one. See `../ai/README.md`.

---

## 🏗️ System Architecture

Two paths exist. The **cloud path** is the product; the **Renode path** is an optional hardware/simulation integration.

```text
Cloud path (default, no localhost services)

  Supabase Postgres            React app (web / PWA / Android)
  ┌──────────────────┐         ┌───────────────────────────────┐
  │ flood_telemetry  │◄───────►│ owner: Flood Simulation → Save │
  │ flood_predictions│ Realtime│ viewer: read-only dashboard    │
  │ flood_alerts     │         │ flood alerts + AI horizons     │
  │ sensor_devices   │         │                                │
  │ profiles (roles) │         │ map + safe-route navigator      │
  └──────────────────┘         └───────────────────────────────┘

Optional Renode path

  Zephyr firmware (STM32H753, simulated in Renode)
        │ UART → TCP 127.0.0.1:12345
        ▼
  Python serial bridge (renode/serial_bridge.py)
        │ device-authenticated ingest_flood_telemetry RPC
        ▼
  Supabase Postgres (flood_telemetry)  ──►  same dashboard
```

The optional local Express backend (`../backend`) stores telemetry in SQLite and is kept for the local hardware workflow only; it is not required by the app.

---

## 🔧 Hardware

The firmware targets a NUCLEO-H753ZI class STM32H753 board (Zephyr RTOS). The Renode simulation generates flood telemetry (rainfall, river level, rise rate, soil moisture, reservoir values); peripheral models are simulated, not physical sensors. Buttons SW1–SW4 and UART commands change mode/scenario.

**Current status:** `../firmware/src/main.c` is the authoritative implementation and runs in **Renode**. It does not read external physical sensors, and the Renode peripherals are simulation models — not evidence of a deployed sensor node.

---

## 🧪 Renode Simulation

Renode runs the real firmware image so sensor scenarios, button presses and risk classification can be exercised without hardware:

```text
Renode → virtual sensor values → firmware → UART/TCP :12345
       → serial bridge → Supabase (labelled RENODE SIMULATION) → dashboard
```

Readings from this path are always stored with `source = 'renode-simulation'`; owner-entered values are stored as `CLOUD SIMULATION`. Neither is ever presented as a physical measurement, and an owner snapshot takes precedence over the device feed for two minutes.

---

## 💻 Software Stack

| Layer | What it actually uses |
| --- | --- |
| Frontend | **TypeScript**, React 19, TanStack Router + TanStack Start, Vite 8, Tailwind CSS 4, shadcn/ui + Radix, Recharts, `vite-plugin-pwa` (installable PWA), Capacitor 8 (Android), **Leaflet 1.9.4 + react-leaflet 5.0.0** with OpenStreetMap tiles (optional street basemap) |
| Backend (optional, local) | Node.js, **Express 5**, REST endpoints + WebSocket (`ws`), **SQLite** for local telemetry, optional Supabase sync |
| Database | **Supabase Postgres** — `flood_telemetry`, `flood_predictions`, `flood_alerts`, `sensor_devices`, `profiles`; migrations in `../supabase/migrations` |
| Auth | **Supabase Auth** (email/password) via `src/integrations/supabase`; roles in `profiles` enforced by RLS and owner-only RPCs |
| Realtime | Supabase Realtime channels for telemetry and sensor-device metadata |
| Frontend data access | `@supabase/supabase-js` (publishable key only — no service key in the client) |
| Embedded / simulation | Zephyr RTOS on STM32H753, Renode, Python 3 UART bridge |
| Risk engine | Shared threshold spec generated into firmware (`firmware/src/risk_thresholds.h`), backend and frontend; deterministic, offline, no ML model |

---

## 📁 Project Structure

This file documents the repository as a whole; the frontend package is the directory this README sits in.

```text
EnviroShield_AI/
│
├── frontend/          # This package — React/TypeScript dashboard, PWA, Android
│   ├── src/           # components, routes, lib (risk engine, routing), integrations
│   ├── public/        # login.html (Supabase sign-in), manifest, robots.txt
│   └── android/       # Capacitor Android project
│
├── firmware/          # Zephyr application for STM32H753 (main.c, risk_thresholds.h)
├── renode/            # Renode platform + scripts + Python serial bridge
├── backend/           # Optional local Express + SQLite telemetry service
├── supabase/          # Migrations and project configuration
├── shared/            # risk_thresholds.json (single threshold spec)
├── scripts/           # Threshold generation and build checks
└── documentation/     # RUNBOOK.md (setup/run), INTEGRATION.md (legacy wiring)
```

---

## 🚀 Getting Started

Requirements: **Node.js 22.18 or newer** (the unit tests run TypeScript directly through `node --test`), npm.

### 1. Clone and install

```bash
git clone https://github.com/shyam403/EnviroShield_AI.git
cd EnviroShield_AI/EnviroShield_AI-unified/frontend
npm ci
```

`package-lock.json` is committed and is the documented lockfile. `bun.lock` is also committed, so `bun install` works too — pick one package manager and don't mix them. Run all commands from `frontend/`, not from the repository root.

### 2. Configure the environment

```bash
cp .env.example .env
```

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (publishable/anon key only). Never put a service-role key or the device-ingestion secret in this file, in any `VITE_` variable, or in client code.

### 3. Apply the database migrations

Apply the SQL files in `../supabase/migrations` to your Supabase project once, in filename order, using the Supabase CLI or the SQL editor. `20261204090000_sensor_device_locations.sql` creates the sensor registry the map markers come from; until it is applied the app says the registry is not installed and plots no pins.

### 4. Run the app

```bash
npm run dev
```

Vite serves the app at **http://localhost:8080** (port 8080 is pinned in the shared Vite config).

### 5. Sign in

Authentication is **Supabase Auth** — there is no shared demo account. Create an account, then:

- New sign-ups are **viewers**: they can read telemetry but cannot change it, enforced by RLS, not the UI.
- To publish readings, promote your account to owner once in the SQL editor:
  ```sql
  select public.promote_owner('you@example.com');
  ```
- Sign out from the app returns you to `/login.html`.

### 6. Optional local backend

```bash
cd ../backend
npm ci
npm start
```

It listens on `http://127.0.0.1:3001` and needs `backend/.env` (see the root `.env.example`). It is required for the R4 security features (Admin Console, private location sharing, server-side SOS and profile sync) and for the optional Renode/hardware workflow. Set `VITE_BACKEND_URL` in `frontend/.env` when the backend is not on `http://localhost:3001` (for example, a LAN address for a phone build).

---

## 🗺️ Map: Offline map and Leaflet + OpenStreetMap

The **Map** tab has a base-map switch:

- **Offline map** (default): the bundled SVG demonstration district in `src/components/MapCanvas.tsx`. It needs no network and keeps hazard zones, places, safe routing and sensor markers working offline.
- **Street map (OSM)**: `src/components/StreetMap.tsx` loads `src/components/OsmMapCanvas.tsx` on demand in a browser-only effect (client-only dynamic import, so Leaflet never runs during server rendering). It uses Leaflet + react-leaflet with the OpenStreetMap tile layer `https://tile.openstreetmap.org/{z}/{x}/{y}.png`. Leaflet's CSS is imported with the component and is part of the built CSS chunk and PWA precache.

The street map shows the same overlay data as the offline map: registered `sensor_devices` markers (only active devices with published coordinates; simulated devices use a dashed ring and a SIMULATED DEVICE badge), demonstration places, hazard zones, reported road closures, the active safe route and the user/manual pin. Popups show readings and risk levels and have an **Open details panel** button. Zoom controls, a layer panel and a **Fit map to all markers** button are included.

Attribution and network requirement: the map always shows **© OpenStreetMap contributors** with a link to `https://www.openstreetmap.org/copyright`. Tiles need internet access to `tile.openstreetmap.org` over HTTPS; no API key or paid service is used. The public OSM tile server is for normal interactive use only — do not bulk-download tiles. Without internet the map shows a **“Street map tiles did not load”** notice with a **Retry tiles** button, while markers, zones and the Offline map continue to work.

Demo data honesty: the bundled demonstration district uses coordinates in the Bhubaneswar area, so OSM shows real streets under the labelled synthetic overlay. Place popups say *Demonstration dataset — illustrative*, and simulated device popups say that coordinates and readings are demonstration/simulation data, not a measured physical installation. Sensor positions are the owner-published coordinates from `sensor_devices`, never the viewer's phone GPS.

---

## 🧪 Tests

```bash
npm test
```

Runs the `node:test` suites in `src/lib` (`risk-thresholds.test.ts`, `telemetry-risk.test.ts`, `roles.test.ts`) — 14 tests covering threshold classification, generated-header parity, the "never classify an unknown label as SAFE" rule and R4 role mapping. Lint and type checks:

```bash
npm run lint
npx tsc --noEmit
```

Renode end-to-end checks are described in `../documentation/RUNBOOK.md`.

---

## 🔔 Risk Classification

Flood risk is classified from river water level in metres against one shared specification (`../shared/risk_thresholds.json` v2), regenerated into the firmware header, backend and frontend — never edit `firmware/src/risk_thresholds.h` by hand.

| Level | River water level (m) |
| --- | --- |
| CRITICAL | `>= 8.0` |
| HIGH | `>= 6.0` |
| MODERATE | `>= 4.5` |
| LOW | `>= 3.0` |
| NORMAL | `< 3.0` |

These are **configurable local operational thresholds**, not official river danger levels. Numeric river level is authoritative: backend and frontend recompute the label from the number and ignore any stale client label. Missing/unrecognised input never resolves to NORMAL.

---

## 🎯 Key Features

- 🌊 Flood risk from river water level, with configurable metre thresholds
- 🧠 AI flood probability for 6/12/24/48 h (unavailable until trained)
- 🔥 Fire-weather and hazard-zone overlays on the offline map
- 🗺️ Safe-route navigation that avoids flooded and closed roads while offline
- 🛰️ Optional **Street map (OSM)** with Leaflet, OpenStreetMap tiles, sensor markers, hazard zones, popups and fit-to-markers
- 📡 Sensor readings tagged by real source (`CLOUD SIMULATION`, `RENODE SIMULATION`)
- 🚨 Threshold-driven alerts with a full-screen emergency overlay
- 📊 Live dashboard over Supabase Realtime (no polling)
- 🧪 Renode simulation of the actual firmware binary
- 📱 Installable PWA and Capacitor Android build from the same source
- 🔐 Database-enforced owner/viewer roles

---

## 🔮 Roadmap

- Train and ship a real anomaly/prediction model behind the existing scoring interface, with a documented dataset and measured accuracy
- Physical sensor deployment on the STM32H753 board and calibration against reference instruments
- Public hosted demo link and a recorded end-to-end walkthrough
- SMS / push emergency notifications
- Multi-city sensor networks and long-term trend analysis

---

## 🌱 Vision

> **Sense. Analyze. Alert. Protect.**

Connect sensors, embedded systems and real-time dashboards so people learn about a hazard before it reaches them — and can act on it offline when the network is already down.

---

## 👥 Team

**Team:** FRIENDS

**Project:** EnviroShield AI

---

## 📜 License

This project is developed for educational, research, and demonstration purposes.

---

## Integrated R2 Capabilities (EnviroShield_Merged)

- **Multi-language UI (en, 	e, hi)**: rontend/src/lib/i18n-core.ts, rontend/src/lib/i18n.tsx, rontend/src/components/LanguageMenu.tsx, rontend/src/lib/translations/{en,hi,te}.ts — extended with R1's 5-level flood risk labels (NORMAL, LOW, MODERATE, HIGH, CRITICAL) and flood telemetry field labels.
- **In-app & OS notifications**: @capacitor/local-notifications, rontend/src/lib/alert-notifications.ts, rontend/src/lib/phone-notifications.ts, rontend/src/components/InAppAlertModal.tsx, Android notification icon and manifest updates.
- **Critical percentage scoring & alert decision rules**: rontend/src/lib/critical-percent.ts (aligned with shared/risk_thresholds.json v2 and shared/flood_telemetry_contract.json).
- **Flood parameters breakdown & rise-rate fallback**: rontend/src/lib/flood-parameters.ts + previousTelemetry tracking in rontend/src/lib/cloud-telemetry.ts.
- **Glassmorphism, motion system & ambient background**: rontend/src/components/AmbientBackground.tsx and rontend/src/styles.css.
