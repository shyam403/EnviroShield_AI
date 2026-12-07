# EnviroShield AI integration

The project is an offline-first environmental monitoring application connected to a local Renode/Zephyr telemetry simulation.

## How the components connect

1. The Zephyr firmware runs on a simulated STM32H753 in Renode.
2. Renode exposes the firmware UART over TCP port `12345`.
3. The Python serial bridge reads UART telemetry and posts it to the Node backend at `http://127.0.0.1:3001/api/telemetry`.
4. The backend stores telemetry locally in SQLite, serves the latest readings and history over HTTP, and broadcasts updates over WebSocket. Supabase persistence is optional.
5. Dashboard controls go from the frontend to the backend and bridge, then over the Renode socket to the firmware.

The Renode sensor readings and scenarios are simulation data, not readings from physical sensors.

## Authentication

The app redirects unauthenticated visitors to `/login.html`. The demo login uses `demo@enviroshield.ai` and `password123`, then records a local browser flag before returning to the dashboard. This frontend-only demo flow is not secure for production; use a backend-managed session or a production identity provider before deployment.

## Run the integration

All dependency installation, firmware build, startup, test, and troubleshooting commands are kept in one place: [RUNBOOK.md](./RUNBOOK.md). Follow that runbook to start the full pipeline; no separate startup guide is needed.
