# 09 — Installation and Execution

All commands below use the actual scripts in `frontend/package.json` and `backend/package.json`. Run from `EnviroShield_AI-unified/`. PowerShell examples are shown because the project runbook uses PowerShell.

## 1. Prerequisites

- **Node.js 22.18 or newer** + npm (verified environment: Node 22.23.2, npm 10.9.8).
- **Python 3** — only for the optional Renode serial bridge.
- **Zephyr `west` + Zephyr SDK** — only to rebuild firmware.
- **Renode** — only for firmware simulation.
- **Supabase project** — for auth, telemetry, hazard data and R4 tables.
- Internet only for Supabase and the optional Street map (OSM tiles). Offline map needs no map network.

## 2. Install dependencies

```powershell
Push-Location .\backend
npm ci
Pop-Location

Push-Location .\frontend
npm ci
Pop-Location
```

Both `frontend/package-lock.json` (npm) and `frontend/bun.lock` are committed. The runbook uses **npm**; do not mix package managers in one checkout.

## 3. Configure environment

```powershell
Copy-Item .\.env.example .\backend\.env
Copy-Item .\frontend\.env.example .\frontend\.env
Copy-Item .\renode\.env.example .\renode\.env   # only if using Renode
```

Minimum local values:

- `backend/.env`: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CORS_ORIGINS` (already contains `http://localhost:8080`).
- `frontend/.env`: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, optional `VITE_BACKEND_URL=http://localhost:3001`.
- `renode/.env`: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `DEVICE_INGEST_SECRET` (only for Renode).

See `03_ENVIRONMENT_CONFIGURATION.md` for every variable. Never commit `.env` files.

## 4. Database setup (Supabase)

Apply the SQL files in `supabase/migrations/` in filename order on your Supabase project:

```powershell
supabase db push
```

Or paste each migration into the Supabase Dashboard → SQL Editor in filename order. The last R4 migration is `20261218090000_r4_rbac_location_privacy_audit.sql`.

New accounts get `profiles.role = 'viewer'` (Citizen). To make an account Admin:

```sql
UPDATE public.profiles SET role = 'owner' WHERE email = 'you@example.com';
-- or service-role only:
select public.promote_owner('you@example.com');
```

## 5. Start the backend (R4 + local API)

```powershell
Set-Location .\backend
npm start
```

- Listens on `http://127.0.0.1:3001` (or `PORT`).
- Check: `Invoke-RestMethod http://127.0.0.1:3001/api/health`.
- SQLite file `backend/local_store.db` is created automatically.
- In `NODE_ENV=production`, telemetry uses Supabase only and Renode controls return 501.

## 6. Start the frontend

```powershell
Set-Location .\frontend
npm run dev
```

- Opens at `http://localhost:8080` (verified; the shared Vite config pins port 8080).
- Sign in through `/login.html` with a Supabase account.
- Keep the backend running when you demo Admin Console, private location sharing, server SOS or profile sync.

## 7. Build commands

```powershell
Set-Location .\frontend
npm run build
```

- `build` runs `vite build`, copies `_shell.html` → `index.html`, then runs `node ../scripts/check-pwa-output.mjs`.
- Expected output: `.output/public` with `sw.js`, `workbox-*.js`, `index.html`, `_shell.html`, `assets/*`, and `PWA output OK: 17 precache entries` (count may change as assets change).
- `npm run build:dev` builds in development mode.

## 8. Test commands

```powershell
# Backend R4 tests (26 tests, mock Supabase, no credentials)
Set-Location .\backend
npm test

# Optional LIVE Supabase sandbox verification (creates/deletes throwaway users)
node tests/r4-live.js

# Frontend tests (14 tests), type check, lint, build
Set-Location ..\frontend
npm test
npx tsc --noEmit
npx eslint src
npm run build
```

Notes:
- `npm run lint` (`eslint .`) may walk generated Android folders and be slow; `npx eslint src` is the practical command and currently passes with 0 errors (23 warnings).
- `tests/r4-live.js` needs a working `backend/.env`; it cleans up its test users/rows in `finally`. Do not run it casually against a production project.

## 9. Optional Renode + firmware pipeline

1. Build firmware (only if changed):
   ```powershell
   west build -d firmware/build firmware -b nucleo_h753zi
   ```
2. Start Renode from `renode/`:
   ```powershell
   Set-Location .\renode
   renode .\enviroshield.resc
   ```
   It opens UART TCP `127.0.0.1:12345` and loads `../firmware/build/zephyr/zephyr.elf`.
3. Start bridge:
   ```powershell
   python .\renode\serial_bridge.py
   ```
   It uploads to Supabase via `ingest_telemetry`, spools failed uploads, polls cloud commands, and exposes local command HTTP `127.0.0.1:3002`.
4. Optional local mirror: set `TELEMETRY_BACKEND=http://127.0.0.1:3001/api/telemetry` in `renode/.env` and run the backend.

Local control endpoints (`/api/control`, `/api/sensors/manual`, `/api/sensors/mode`) need an Admin token and are disabled in production.

## 10. Optional Android build

```powershell
Set-Location .\frontend
npx cap sync android
Set-Location .\android
.\gradlew assembleDebug
```

Requirements: Android SDK/JDK configured, a device or emulator for `npx cap run android`. Set `VITE_BACKEND_URL` to a host reachable from the phone before building if you need R4 backend features. The synced assets in `android/app/src/main/assets/public` were not rebuilt in this audit.

## 11. Troubleshooting

| Symptom | Check / fix |
| --- | --- |
| Login redirects forever | `frontend/.env` has valid `VITE_SUPABASE_URL` and publishable key; `/login.html` constants match the same project. |
| Backend health says Supabase `not_configured` / `unavailable` | `backend/.env` URL/keys and internet connectivity; Supabase project active. |
| Admin Console says backend unreachable | Backend not running on 3001 or wrong `VITE_BACKEND_URL`; check CORS `CORS_ORIGINS` includes your app origin. |
| Admin API 403 | Account role is not `owner` in `public.profiles`; sign out/in after change. |
| Viewer sees no sensor markers | `sensor_devices` table/migration not applied, device inactive, missing coordinates, or outside offline map bounds. |
| Renode bridge keeps retrying | Renode not running or port 12345 unavailable; start `enviroshield.resc` from `renode/`. |
| Renode readings not stored | Owner cloud simulation active (2-minute hold), wrong `DEVICE_INGEST_SECRET`, or duplicate identical reading suppressed until keepalive (30 s). |
| Street map tiles missing | Phone/PC cannot reach `tile.openstreetmap.org`; use Offline map or press Retry tiles. |
| `npm run lint` hangs | Run `npx eslint src` instead. |
| PWA build fails in `check-pwa-output` | Inspect `.output/public/sw.js` precache; ensure build completed and VitePWA `outDir`/`globDirectory` match `.output/public`. |

## 12. Verification commands used in this audit

```text
cd backend && npm test                     -> 26 pass, exit 0
cd backend && node server.js + GET /api/health -> HTTP 200, supabase connected
cd frontend && npm test                    -> 14 pass, exit 0
cd frontend && npx tsc --noEmit            -> exit 0
cd frontend && npx eslint src              -> 0 errors, 23 warnings, exit 0
cd frontend && npm run build               -> exit 0, PWA 17 precache entries
cd frontend && npm run dev                 -> http://localhost:8080, HTTP 200
```
