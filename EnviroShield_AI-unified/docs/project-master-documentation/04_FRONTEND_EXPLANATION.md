# 04 — Frontend Explanation

Frontend folder: `EnviroShield_AI-unified/frontend/`. It is one React 19 + TypeScript app for web, PWA and Android.

## 1. How the app starts (execution flow)

1. `index.html`/server shell is built by TanStack Start (`vite.config.ts`, `src/start.ts`, `src/server.ts`).
2. `src/router.tsx` creates the router from `src/routeTree.gen.ts`.
3. `src/routes/__root.tsx` renders the HTML shell, meta tags, theme init script, providers (`QueryClientProvider`, `ThemeProvider`), registers the service worker (`registerOfflineShell`) and renders `<Outlet />`.
4. The current URL decides the page:
   - `/` → `src/routes/index.tsx` → `AuthenticatedEnviroShieldApp`
   - `/admin` → `src/routes/admin.tsx` → `AdminRoute`
5. Both routes check the Supabase session. No session → `window.location.replace("/login.html")`.
6. `login.html` signs in through Supabase Auth and saves the real session in `localStorage` under `sb-<project-ref>-auth-token`, then redirects to `/`.

Simple ga: **login.html = gate**, **index.tsx = main app**, **admin.tsx = direct admin URL**, **AdminScreen.tsx = admin console UI**.

## 2. Authentication and role loading

In `src/routes/index.tsx`:
- `supabase.auth.getSession()` loads the cached session.
- `supabase.auth.onAuthStateChange` keeps it current (refresh, sign-out, other tab).
- If session is null → redirect to `/login.html`.
- The role query reads only the user's own row:
  ```ts
  supabase.from("profiles").select("role").eq("id", session.user.id).maybeSingle()
  ```
- `role === "owner"` means Admin in the UI; anything else is treated as viewer (Citizen).
- The Admin tab is added only when `role === "owner"`. This is only a UI convenience; the backend and RLS enforce the real rule.

Profile sync (`handleSaveProfile`) saves locally and best-effort calls `PATCH /api/profile/me` with allowed fields only. Privilege fields are rejected by the backend with 403.

Logout (`handleLogout`) calls best-effort `POST /api/auth/logout`, removes local flags, calls `supabase.auth.signOut()` and redirects to `/login.html`.

## 3. Tabs and component tree

`EnviroShieldMainApp` keeps `tab` state: `home | map | alerts | profile | settings | admin`.

| Tab | Component | Main props/data |
| --- | --- | --- |
| Home | `HomeDashboard` | dataset, AI monitor, risk, online status, telemetry phase, profile name, `onSaveSimulation`, `showSensorControl` |
| Map | `MapScreen` | dataset, online, telemetry phase, live/fallback position, location state, sensor registry, per-device telemetry |
| Alerts | `AlertsDashboard` | dataset alerts, telemetry risk alerts, road closures |
| Profile | `ProfileScreen` | profile fields, SOS handler, role, location sharing state, sync controls |
| Settings | `SettingsScreen` | role, sensor registry, account, Sensor Control toggle, telemetry/realtime status |
| Admin | `AdminScreen` | only rendered when `isAdmin`; verifies role again via `/api/me` |

`showSensorControl = role === "owner" && sensorControlEnabled`. A Citizen never renders the Sensor Control panel even if local storage is edited.

## 4. State management

- React local state (`useState`, `useMemo`, `useCallback`, `useEffect`) for UI and data.
- No global store library; state lives in `index.tsx` and is passed down.
- `localStorage` keys:
  - Supabase session key (`sb-...-auth-token`) — managed by Supabase client.
  - `floodsafe:dataset` — cached hazard dataset.
  - `floodsafe:telemetry` — last confirmed telemetry row.
  - `enviroshield_profile` — local profile copy.
  - `enviroshield_notification_prefs` — alert preferences.
  - `enviroshield_sensor_control` — Admin Sensor Control display preference (see `lib/dev-preferences.ts`).
  - `enviroshield_theme` — theme mode.
- GPS coordinates are **not** stored in localStorage; `useDeviceLocation` keeps them in memory only.

## 5. Data hooks

### `lib/hooks.ts`
- `useOnlineStatus()`: listens to browser `online`/`offline` events.
- `useDeviceLocation()`: wraps `navigator.geolocation.watchPosition`. States: `idle`, `locating`, `live`, `lost`, `denied`, `unsupported`. Keeps the last known fix in memory and exposes `{ state, fix, lastKnown, error, start }`.

### `lib/cloud-telemetry.ts`
- `useCloudTelemetry({ online })`:
  1. Fetches the newest `ENVIRO-001` telemetry row and a fleet snapshot (last 120 rows) from `sensor_telemetry`.
  2. Joins a Supabase Realtime channel `sensor_telemetry:fleet` with the user's access token (`supabase.realtime.setAuth(token)`), listens for INSERT events, ignores out-of-order rows.
  3. Refreshes on visibility change and resubscribe.
  4. Computes phase: `offline` → `waiting` → `stale` (>2 min) → `live` if `simulation === false` → else `simulation`.
  5. `accept(row)` lets the writer show a just-saved cloud simulation immediately.
  6. Keeps `latestByDevice` for map markers.
- `sourceKindOf` maps `source` to `PHYSICAL SENSOR`, `CLOUD SIMULATION`, `RENODE SIMULATION` or `UNKNOWN SOURCE`. Only `device` counts as physical.

### `lib/sync.ts`
- `syncDataset()` loads `hazard_zones`, `flood_alerts`, `road_closures`, `shelters` in parallel, throws the first error, maps zones, sets `telemetry: null` (telemetry is owned by the telemetry hook), caches the dataset.

### `lib/sensor-devices.ts`
- `useSensorDevices({ online })`: one snapshot of `sensor_devices`, one Realtime channel (skipped if table missing), visibility refresh.
- `saveSensorDevice()` inserts/updates `sensor_devices`; RLS errors (`42501` / row-level security) are translated to a friendly permission message; zero rows returned on update is treated as a refusal.
- Validation helpers: device id pattern, display name/description length, coordinate parsing.

## 6. Maps (how they work)

### Offline SVG map — `components/MapCanvas.tsx`
- `data/city.ts` creates a deterministic demonstration district: bounds around 20.296–20.36 N, 85.78–85.86 E; 15×15 road graph with generated nodes/edges; river/canal; 9 base zones; places; 220 buildings.
- `MapCanvas` converts lat/lng to 1000×1000 SVG coordinates (`toX`, `toY`), draws zones, roads (colored by risk), buildings, places, closures, sensor markers, user pin, manual pin and active route.
- Pan uses pointer events; pinch zoom uses two pointers; wheel zoom is for desktop; zoom is clamped 0.75–9.
- `refresh` handle methods: `focus(lat,lng,k)`, `fitPoints(points)`, `reset()`, `zoomIn()`, `zoomOut()`.

### Street map — `components/StreetMap.tsx` + `OsmMapCanvas.tsx`
- `StreetMap` loads `OsmMapCanvas` only in a browser effect (`client-only dynamic import`) so Leaflet never runs during SSR.
- `OsmMapCanvas` renders a Leaflet map with OpenStreetMap tile URL `https://tile.openstreetmap.org/{z}/{x}/{y}.png`, attribution link, overlays for zones/places/closures/route/sensors, popups with "Open details panel" and fit-to-markers/zoom controls.
- If tiles fail, it shows "Street map tiles did not load" with a Retry button. Offline map remains the no-network option.

### Routing — `lib/routing.ts` + `lib/intelligence.ts`
- `buildGraph(nodes, edges)` builds an adjacency graph.
- `ruleEngine.applyReports(edges, zones, closures)` recomputes edge risk from current zones and closures.
- `nearestGraphNode`, `recommendSafePlaces`, `findSafeRoutes`, `routeHazardWarnings` compute ranked safe routes with safety score, distance, walk minutes and dangerous sections.
- `MapScreen` shows route options, places, search, sensor details; `EmergencyOverlay` shows nearest safe places from the current position.

## 7. Location sharing and SOS (R4)

- `index.tsx` loads the user's sharing state from `GET /api/location/me` when online.
- Turning sharing ON (`handleToggleLocationShare`) needs an in-memory position fix. It sends `PUT /api/location/me` with `{ latitude, longitude, accuracy_m, label, is_shared: true }`. No fix → clear message, toggle stays OFF.
- Turning sharing OFF sends `DELETE /api/location/me/share`.
- `handleSendSos` builds the SOS text; when online it calls `POST /api/sos` (with coordinates only when a fix exists), then opens `navigator.share` or copies to clipboard. Server failures still allow device sharing.
- `ProfileScreen` renders the "Location Privacy & Sharing" switch and the SOS section.

## 8. Admin features

- `SettingsScreen` renders Developer Options only for `role === "owner"`:
  - Sensor Control switch → `writeSensorControlEnabled`.
  - `SensorLocationManager` → sensor coordinates CRUD and `LocationPickerModal`.
- `HomeDashboard` renders `SensorControlPanel` only when `showSensorControl`. Saving calls `saveCloudSimulation` in `index.tsx`, which calls the owner-only Supabase RPC `owner_set_telemetry` and passes the returned row to `cloud.accept`.
- `AdminScreen`:
  1. Calls `GET /api/me` and checks `role === "admin"`. Non-admin → 403 screen.
  2. Loads `GET /api/admin/users` and `GET /api/admin/audit-logs` with filters/offset.
  3. Role select calls `PATCH /api/admin/users/:id/role`; self change is disabled in UI and rejected by backend.
  4. Handles 401/403 by switching to denied state; other errors show a message.

## 9. Offline and PWA

- `vite.config.ts` configures Workbox:
  - precache `.output/public` JS/CSS/HTML/images, plus `_shell.html`.
  - `navigateFallback: "/_shell.html"`, denylist `/~oauth`, `/api/`.
  - navigation requests: NetworkFirst (4 s timeout); `/assets/`: CacheFirst.
- `scripts/check-pwa-output.mjs` runs after `npm run build` and fails if `sw.js`, precache entries, Workbox chunk, shell or any JS/CSS asset is missing.
- `lib/register-sw.ts` registers the worker in production. `lib/local-cache.ts` stores dataset/telemetry so the UI can show last synced hazard data offline.

## 10. Error handling in the UI

- `routes/__root.tsx` has `NotFoundComponent` and `ErrorComponent` (with reset/retry).
- `src/server.ts` and `src/start.ts` convert server errors to a safe error page.
- `api.ts` wraps network failure as `ApiError(0, "BACKEND_UNREACHABLE", ...)` and parses `{ error, code }` JSON errors.
- Data hooks catch errors and expose an error string or keep last good state; telemetry shows WAITING instead of fake data.
- `login.html` distinguishes unreachable server vs rejected credentials and shows clear messages.

## 11. Android/Capacitor

- `capacitor.config.ts`: app id `com.enviroshield.floodsafe`, app name `EnviroShield AI`, webDir `.output/public`, `androidScheme: "https"` (keeps the same web origin so saved login survives APK updates), `CapacitorHttp` enabled so WebView fetch issues do not block login.
- `login.html` uses `window.Capacitor.Plugins.CapacitorHttp` when present, with fallback to `fetch`.
- `android/app/src/main/assets/public` must be refreshed with `npx cap sync android` after a new frontend build. In this audit the synced assets were still from a pre-R4 build and were not rebuilt because no Android device/emulator is attached.
- Location permissions (`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `INTERNET`, `ACCESS_NETWORK_STATE`) are declared in `AndroidManifest.xml`.

## 12. Known frontend limitations / warnings

- `login.html` hardcodes public Supabase config and backend URL `http://localhost:3001`; update if you change projects/hosts.
- `VITE_BACKEND_URL` defaults to `http://localhost:3001`, which is not reachable from a physical phone; set a reachable URL before building an APK.
- `HomeDashboard` sensor modal uses illustrative static trend bars, not real history.
- `forest-fire.ts` and `disaster-watcher.ts` are helper modules not wired into the main dashboard.
- Lint has 23 non-blocking warnings (React fast-refresh exports, hook dependencies) and 0 errors after this audit's formatting fix.
