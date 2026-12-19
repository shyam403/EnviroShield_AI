# 02 — Project Structure

Repo root: `EnviroShield_AI/` (git root). The working project folder is `EnviroShield_AI-unified/`. All commands below start from `EnviroShield_AI-unified/` unless stated.

## 1. Top-level tree

```text
EnviroShield_AI/
├── README.md                     # repository landing page (GitHub Pages step)
├── .gitignore                    # ignores .env, build output, node_modules, db/log files
├── .github/workflows/jekyll-gh-pages.yml
└── EnviroShield_AI-unified/
    ├── .env.example              # backend env template (copy to backend/.env)
    ├── .gitignore
    ├── README.md                 # project overview + normal cloud workflow
    ├── backend/                  # Express API + SQLite + R4 security routes
    ├── documentation/            # RUNBOOK, INTEGRATION, STARTUP, R4-RBAC-SECURITY
    ├── docs/project-master-documentation/  # this master documentation set
    ├── firmware/                 # Zephyr STM32H753 firmware source
    ├── frontend/                 # React/TanStack/Vite/PWA/Capacitor app
    ├── renode/                   # Renode platform + script + Python bridge
    ├── scripts/                  # threshold generator, PWA check, secret setup
    ├── shared/                   # shared/risk_thresholds.json (single threshold spec)
    └── supabase/                 # config + SQL migrations
```

## 2. Backend (`backend/`)

| File | Purpose |
| --- | --- |
| `server.js` | Main Express + HTTP + WebSocket server. Loads env, configures CORS/security headers/JSON limit, SQLite tables `telemetry` and `alerts`, legacy endpoints, alert engine, Renode control forwarding, registers R4 routes, central JSON 404/error handler, listens on `PORT` (default 3001). |
| `r4-routes.js` | All R4 endpoints (auth events, `/api/me`, profile, location, SOS, admin users/roles, audit logs). |
| `auth.js` | Bearer token extraction, JWT payload/expiry check, Supabase `/auth/v1/user` verification, profile role fetch, `authenticateUser`, `authorizeRole`, `requireAdmin`, role mapping. |
| `audit.js` | Builds and writes rows to `security_audit_logs` with sanitized metadata; `writeAudit` (critical) and `auditBestEffort` (non-critical). |
| `validation.js` | Zod schemas for UUIDs, location, SOS, roles, profiles, audit queries; rejects privilege fields on profile update. |
| `rate-limit.js` | Creates all rate limiters from `RATE_LIMIT_*` env vars; IP or account-aware keys; `trust proxy` is false. |
| `supabase-rest.js` | Low-level `fetch` helper for Supabase REST/Auth with timeout and service/public key selection. |
| `errors.js` | `AppError` class and consistent `{ error, code, details? }` payload. |
| `risk-thresholds.generated.js` | Generated classifier from `shared/risk_thresholds.json` — do not edit by hand. |
| `package.json` / `package-lock.json` | Backend dependencies and scripts (`npm start`, `npm test`). |
| `.env` | Local secrets/config (git-ignored). Never commit or print. |
| `local_store.db` | Local SQLite file (git-ignored), created at runtime. |
| `tests/r4.test.js` | 26 backend unit/integration tests with a mock Supabase server (no real credentials). |
| `tests/r4-live.js` | Optional live Supabase sandbox verification; creates and cleans up throwaway users. |

## 3. Frontend (`frontend/`)

### Config and root files

| File | Purpose |
| --- | --- |
| `package.json`, `package-lock.json`, `bun.lock` | Scripts and dependencies; npm lock is authoritative in the runbook; bun lock also present. |
| `vite.config.ts` | Lovable/TanStack config + PWA plugin (precache `.output/public`, Workbox, runtime caching). Port 8080 comes from the shared config (verified at runtime). |
| `tsconfig.json` | Strict TypeScript config, `@/*` alias to `src/*`. |
| `eslint.config.js` | ESLint + TypeScript + React hooks + Prettier integration. |
| `capacitor.config.ts` | Android app id `com.enviroshield.floodsafe`, webDir `.output/public`, `androidScheme: "https"`, `CapacitorHttp` enabled. |
| `.env`, `.env.example` | Public `VITE_*` config (real `.env` git-ignored). |
| `.git` | Leftover worktree pointer file from the original template; the real git repo is the parent. Not used by builds. |
| `components.json`, `.prettierrc`, `.prettierignore` | UI generator and formatting config. |
| `AGENTS.md`, `README.md`, `INTEGRATION.md`, `RUNBOOK.md` | Contributor notes and docs (main runbook is `../documentation/RUNBOOK.md`). |
| `public/` | Static files copied to output: `login.html`, `manifest.webmanifest`, `robots.txt`, icons/logos. |

### `public/`

| File | Purpose |
| --- | --- |
| `login.html` | Standalone Supabase sign-in/sign-up page. Stores the real session in `localStorage` under the Supabase auth key; redirects to `/`. Sends best-effort login/login-failed audit events to `http://localhost:3001` (hardcoded). Supports Capacitor native HTTP. |
| `manifest.webmanifest` | PWA name, start URL, theme colors, icons. |
| `robots.txt` | Crawler rules. |
| logos/icons | Branding and PWA icons. |

### `src/` entry and routing

| File | Purpose |
| --- | --- |
| `start.ts` | TanStack Start instance: error middleware, CSRF middleware, attaches Supabase auth when configured. |
| `server.ts` | SSR fetch wrapper that converts swallowed h3 errors into a friendly error page. |
| `router.tsx` | Creates TanStack router with the generated route tree and QueryClient. |
| `routeTree.gen.ts` | Generated route tree (routes `/` and `/admin`). Do not edit by hand. |
| `routes/__root.tsx` | Root HTML shell, meta tags, fonts, theme init script, QueryClientProvider, ThemeProvider, Outlet, 404/error components. |
| `routes/index.tsx` | Main authenticated app: session gate, tabs (Home/Map/Alerts/Profile/Settings/Admin), profile state, dataset/telemetry hooks, role fetch, location sharing, SOS, profile save, logout, emergency overlay, Disaster Hub. |
| `routes/admin.tsx` | Direct `/admin` route: checks Supabase session, then renders `AdminScreen`. |
| `styles.css` | Tailwind theme variables, light/dark tokens, Leaflet/global styles. |
| `data/city.ts` | Bundled deterministic demonstration district: bounds, zones, river/canal, generated 15×15 road graph, places, buildings, risk/point-in-polygon/distance helpers, `isInsideOfflineMap`. |

### Components (`src/components/`)

| File | Responsibility |
| --- | --- |
| `HomeDashboard.tsx` | Greeting, status banner, sensor summary cards, sensor detail modal, Sensor Control panel (when Admin enabled it). |
| `MapScreen.tsx` | Main map screen: base map switch, layers, route selection, places/search/route/sensor/details tabs, sensor registry markers, manual pin, legend, location notes. |
| `MapCanvas.tsx` | Offline SVG map with pan/pinch/zoom, zones, roads, buildings, places, closures, route, markers, user pin; exposes imperative handle. |
| `OsmMapCanvas.tsx` | Leaflet + react-leaflet street map with OSM tiles, overlays, markers, popups, fit-to-markers, tile error/retry. |
| `StreetMap.tsx` | Client-only dynamic loader for `OsmMapCanvas` with loading/error fallback and stable handle. |
| `AlertsDashboard.tsx` | Alert list with severity tabs, road closures section, counts and empty state. |
| `EmergencyOverlay.tsx` | Full-screen emergency mode: position, nearest safe places with routes, helpline numbers, safety instructions. |
| `ProfileScreen.tsx` | Personal details, emergency contact, notification toggles, Location Privacy & Sharing switch, SOS section, sync status, logout. |
| `SettingsScreen.tsx` | Account card, simulation disclosure, Admin-only Developer Options (Sensor Control switch + `SensorLocationManager`), data notes. |
| `AdminScreen.tsx` | R4 Admin Console: verifies `/api/me` admin role, lists users, changes roles (not self), loads/filters/paginates audit logs, 403/error states. |
| `SensorControlPanel.tsx` | Admin cloud simulation form with range validation and live risk preview; calls `onSave`. |
| `SensorLocationManager.tsx` | Admin CRUD for `sensor_devices` coordinates: decimal input, pick-on-map modal, validation, RLS-aware errors. |
| `SensorReadings.tsx` | Shared badges/helpers for sensor readings, provenance, demo-location note. |
| `LocationPickerModal.tsx` | Full-screen offline map picker for sensor coordinates. |
| `ThemeMenu.tsx` | Light/Dark/System theme menu. |
| `ui/*.tsx` | Generated shadcn/Radix UI primitives (button, card, dialog, select, table, etc.). Used as building blocks; not business logic. |

### Hooks and libraries (`src/hooks/`, `src/lib/`)

| File | Responsibility |
| --- | --- |
| `hooks/use-mobile.tsx` | Breakpoint hook for mobile layout. |
| `lib/api.ts` | R4 backend client: `API_BASE_URL`, `ApiError`, `apiRequest` with Supabase token, `recordAuthEvent`, account types. |
| `lib/roles.ts` | Role mapping (`owner`→admin, `viewer`→citizen), labels. |
| `lib/hooks.ts` | `useOnlineStatus`, `useDeviceLocation` (in-memory GPS watch with honest states). |
| `lib/supabase-config.ts` | Reads public Supabase URL/key and exports `isSupabaseConfigured`. |
| `lib/cloud-telemetry.ts` | Cloud telemetry hook: snapshot, Realtime channel, stale/offline/waiting phases, per-device latest map, source labels. |
| `lib/sync.ts` | Hazard dataset sync (zones/alerts/closures/shelters), cache save/load. |
| `lib/local-cache.ts` | `localStorage` wrapper with `floodsafe:` prefix, age/freshness formatting. |
| `lib/sensor-devices.ts` | Sensor registry types, validation, save function with RLS error mapping, `useSensorDevices` hook. |
| `lib/ai-monitor.ts` | Overall risk evaluation from telemetry, label mismatch diagnostics, offline rule-based situation assessment. |
| `lib/intelligence.ts` | Rule engine applying zones/closures to edges, shelter merge, safe-place ranking, place search. |
| `lib/routing.ts` | Road graph, Dijkstra-style safest-route search, hazard warnings, route metadata. |
| `lib/risk-thresholds.generated.ts` | Generated threshold classifier equal to backend/firmware. |
| `lib/forest-fire.ts` | Forest-fire risk helpers and demo telemetry generator (not wired in main dashboard). |
| `lib/disaster-watcher.ts` | Stateful watcher producing risk-change events/alerts (helper module). |
| `lib/dev-preferences.ts` | Persists Sensor Control toggle in `localStorage`. |
| `lib/routing`-related tests | `risk-thresholds.test.ts`, `telemetry-risk.test.ts`, `roles.test.ts` (14 tests total). |
| `lib/theme.tsx` | Theme context, init script, persistence. |
| `lib/register-sw.ts` | Service worker registration/offline shell logic. |
| `lib/error-capture.ts`, `error-page.ts`, `lovable-error-reporting.ts` | Error capture/rendering/reporting helpers. |
| `lib/native-bars.ts` | Android system bar helper (uses Capacitor/plugin if present). |
| `lib/utils.ts` | `cn()` class-name helper. |

### Integrations (`src/integrations/supabase/`)

| File | Responsibility |
| --- | --- |
| `client.ts` | Lazy Supabase browser client with publishable key, custom fetch for new `sb_*` keys, session persistence. |
| `previewAuthStorage.ts` | Storage adapter used by the Supabase client (localStorage; brokered preview storage on Lovable preview hosts). |
| `client.server.ts` | Optional server-side admin client template (not used by normal SPA flow). |
| `auth-attacher.ts`, `auth-middleware.ts` | TanStack Start server-function auth attachment (only active if Supabase configured; normal app uses client session). |
| `cron-auth.ts` | Cron secret comparison helper for server routes (not used by current SPA routes). |
| `types.ts` | Generated Supabase type definitions used by the client. |

### Android (`frontend/android/`)

Capacitor Android project. Key files:
- `app/src/main/AndroidManifest.xml`: INTERNET, ACCESS_NETWORK_STATE, ACCESS_COARSE_LOCATION, ACCESS_FINE_LOCATION.
- `app/src/main/java/com/enviroshield/floodsafe/MainActivity.java` and `SystemBarsPlugin.java`: app activity and system bar plugin.
- `app/src/main/assets/public/`: previously synced web build assets (currently from before R4; needs `npx cap sync android` after a new build).
- `app/build.gradle`, `variables.gradle`, `gradle.properties`: Android build config.
- `local.properties` (local machine SDK path, normally not committed; ignore).

### Firmware (`firmware/`), Renode (`renode/`), scripts, shared, Supabase

| File | Purpose |
| --- | --- |
| `firmware/src/main.c` | Zephyr app: sensor values, AUTO/MANUAL modes, SW1–SW4 buttons, UART command parser, prints JSON telemetry every 2 s. |
| `firmware/src/risk_thresholds.h` | Generated threshold macros. |
| `firmware/prj.conf`, `CMakeLists.txt` | Zephyr config/build. |
| `firmware/build/` | Local build output including `zephyr/zephyr.elf` (ignored). |
| `renode/enviroshield.resc` | Renode script: load platform, connect USART3 to TCP 12345, load ELF, start. |
| `renode/stm32h7_enviroshield.repl` | Renode platform description. |
| `renode/serial_bridge.py` | Connects to Renode TCP 12345, validates JSON readings, uploads via `ingest_telemetry`, spools failures, polls cloud commands, exposes local HTTP command server on 3002. |
| `renode/.env`, `renode/.env.example` | Bridge config/secret (`.env` ignored; example is safe placeholders). |
| `scripts/gen_risk_thresholds.mjs` | Regenerates firmware header, backend JS, frontend TS from `shared/risk_thresholds.json`. |
| `scripts/check-pwa-output.mjs` | Build check that verifies `sw.js`, precache entries, Workbox chunk, shell and assets. |
| `scripts/setup-device-secret.cjs` | One-off local setup that writes `renode/.env` and `frontend/.env` with a fresh device secret and prints only its SHA-256 hash. Contains the public Supabase URL/publishable key. |
| `shared/risk_thresholds.json` | Single source of truth for thresholds, label aliases and fixtures. |
| `supabase/migrations/*.sql` | Ordered additive schema/RLS migrations (see `06_DATABASE_EXPLANATION.md`). |
| `supabase/config.toml` | Supabase local CLI config. |

## 4. Files that are generated or third-party (not hand-edited)

- `node_modules/`, `.output/`, `dist/`, `firmware/build/`, `frontend/android/build/` — dependencies/build output.
- `frontend/src/routeTree.gen.ts` — generated by TanStack Router plugin.
- `frontend/src/lib/risk-thresholds.generated.ts`, `backend/risk-thresholds.generated.js`, `firmware/src/risk_thresholds.h` — generated from `shared/risk_thresholds.json`.
- `frontend/src/components/ui/*` — generated shadcn/Radix components.
- `frontend/src/integrations/supabase/types.ts` — generated database types.
- `frontend/android/app/src/main/assets/public/*` — synced web build output.
