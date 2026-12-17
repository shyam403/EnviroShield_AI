# 🌍 EnviroShield AI

**Environmental monitoring and early-warning platform**

EnviroShield AI monitors environmental hazards — **flooding, forest fire conditions, air pollution and abnormal environmental readings** — and turns them into real-time risk states, alerts and evacuation guidance in a single dashboard.

This README describes the **`frontend/` package**: the React application (web, installable PWA and Android build). The project root one directory up holds the firmware, simulation, backend and database parts. For install, build and troubleshooting commands, `../documentation/RUNBOOK.md` is the single source of truth.

---

## 🚨 Problem

Environmental hazards develop quickly, and delayed information costs response time. Monitoring that depends on manual observation or isolated sensors gives no shared picture of what is happening, and none of it helps a person decide where to go.

---

## 💡 Our Solution

Sensor readings are classified by one shared threshold specification, stored with their real source, and pushed to every connected client over Supabase Realtime:

- 📊 Live sensor readings for water clearance, seismic index, air quality and water quality
- 🚨 Risk levels and alerts derived from those numbers (CRITICAL / HIGH / MEDIUM / LOW)
- 🌊 Flood monitoring by **water clearance**, not water height
- 🗺️ Offline map with hazard zones and a safe-route navigator for evacuation
- 📈 Latest-per-device telemetry with event history
- 👥 Two roles enforced in the database: `owner` (may publish readings) and `viewer` (read-only)
- 📱 One codebase for web, installable PWA and Android (Capacitor)

### What the "AI" part is today

Risk scoring is a **deterministic, offline rule engine**, not a trained model. The thresholds live in one shared spec, `../shared/risk_thresholds.json`, and are generated into the firmware header, the backend and the frontend so all three layers classify identically. `src/lib/intelligence.ts` documents the seam a learned model can slot into later — no model file, dataset or training code ships with this project yet. Labelling it as rule-based is deliberate; see the roadmap.

---

## 🏗️ System Architecture

Two paths exist. The **cloud path** is the product; the **Renode path** is an optional hardware/simulation integration.

```text
Cloud path (default, no localhost services)

  Supabase Postgres            React app (web / PWA / Android)
  ┌──────────────────┐         ┌───────────────────────────────┐
  │ sensor_telemetry │◄───────►│ owner: Sensor Control → Save   │
  │ sensor_devices   │ Realtime│ viewer: read-only dashboard    │
  │ profiles (roles) │         │ map + safe-route navigator      │
  └──────────────────┘         └───────────────────────────────┘

Optional Renode path

  Zephyr firmware (STM32H753, simulated in Renode)
        │ UART → TCP 127.0.0.1:12345
        ▼
  Python serial bridge (renode/serial_bridge.py)
        │ device-authenticated ingest_telemetry RPC
        ▼
  Supabase Postgres  ──►  same dashboard
```

The optional local Express backend (`../backend`) stores telemetry in SQLite and is kept for the local hardware workflow only; it is not required by the app.

---

## 🔧 Hardware

The firmware targets a NUCLEO-H753ZI class STM32H753 board (Zephyr RTOS). The prototype hardware story is: HC-SR04 ultrasonic sensor for water clearance, status LEDs, a buzzer for alerts, and environmental sensors where available.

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
| Frontend | **TypeScript**, React 19, TanStack Router + TanStack Start, Vite 8, Tailwind CSS 4, shadcn/ui + Radix, Recharts, `vite-plugin-pwa` (installable PWA), Capacitor 8 (Android) |
| Backend (optional, local) | Node.js, **Express 5**, REST endpoints + WebSocket (`ws`), **SQLite** for local telemetry, optional Supabase sync |
| Database | **Supabase Postgres** — `sensor_telemetry`, `sensor_devices`, `profiles`; 10 migrations in `../supabase/migrations` |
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

It listens on `http://127.0.0.1:3001` and needs `backend/.env` (see the root `.env.example`). Required only for the Renode/hardware workflow.

---

## 🧪 Tests

```bash
npm test
```

Runs the `node:test` suites in `src/lib` (`risk-thresholds.test.ts`, `telemetry-risk.test.ts`) — 11 tests covering threshold classification, generated-header parity and the "never classify an unknown label as SAFE" rule. Lint and type checks:

```bash
npm run lint
npx tsc --noEmit
```

Renode end-to-end checks are described in `../documentation/RUNBOOK.md`.

---

## 🔔 Risk Classification

All four readings are classified against one shared specification (`../shared/risk_thresholds.json`), regenerated into the firmware header — never edit `firmware/src/risk_thresholds.h` by hand.

| Level | Flood clearance | Air quality | Water quality | Seismic index |
| --- | --- | --- | --- | --- |
| CRITICAL | `<= 8` cm | — | — | — |
| HIGH | `9–12` cm | `<= 54` % | `<= 64` % | `>= 25` |
| MEDIUM | `13–20` cm | `55–69` % | `65–79` % | `18–24` |
| LOW | `>= 21` cm | `>= 70` % | `>= 80` % | `< 18` |

Smaller clearance means water is closer to the sensor and more dangerous. The seismic figure is a 0–100 index, not a Richter magnitude. Numeric readings are authoritative: the backend and frontend recompute every label from the numbers and ignore any label sent by a client, and an unrecognised label resolves to MEDIUM, never SAFE.

---

## 🎯 Key Features

- 🌍 Environmental monitoring across four measured values
- 🌊 Flood risk from water clearance, with centimetre-level thresholds
- 🔥 Fire-weather and hazard-zone overlays on the offline map
- 🗺️ Safe-route navigation that avoids flooded and closed roads while offline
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
