# 08 — Complete Code Explanation (file by file, beginner friendly)

Idi chinna explanation style: each file ki **why it exists**, **main functions/variables**, **what happens when it runs**, and **who it talks to**. Use this together with the detailed tables in 02, 04, 05 and 06.

## A. Beginner flow: "What happens when a user logs in?"

1. Browser opens `/`. `routes/index.tsx` sees no Supabase session → redirect to `/login.html`.
2. `login.html` validates email/password locally, then calls `authRequest("token?grant_type=password", { email, password })`.
   - Inside Android (Capacitor), `nativeAuthRequest` uses `CapacitorHttp`; in a browser `webAuthRequest` uses `fetch`.
3. Supabase Auth returns `access_token`, `refresh_token`, `user`. `persistSession(session)` writes them to `localStorage` under `sb-<project-ref>-auth-token`.
4. `notifySecurityBackend("/api/auth/login", access_token)` calls the local backend. This is best effort; login succeeds even if the backend is down.
5. Browser navigates to `/`. `AuthenticatedEnviroShieldApp` reads the session with `supabase.auth.getSession()` and renders `EnviroShieldMainApp`.
6. `index.tsx` queries `profiles.role` for the user. RLS allows only the user's own row.
7. If role is `owner` → Admin UI (Admin tab, Developer Options). If `viewer` or error → Citizen UI (read-only).
8. Profile, location sharing and SOS use `apiRequest` with the same token to the backend.

## B. Beginner flow: "How is owner vs viewer decided?"

- The real value is `public.profiles.role` in Supabase: `owner` or `viewer`.
- New sign-up: `handle_new_user()` trigger inserts `viewer`.
- Admin can change another account in Admin Console → `PATCH /api/admin/users/:id/role` → backend verifies caller is Admin, maps `admin → owner`, `citizen → viewer`, updates `profiles`, writes `role.change` audit row.
- Backend resolves the role on every protected request from `profiles`; it never trusts a role sent by the client.
- Frontend `roles.ts` maps `owner → Admin`, `viewer → Citizen` only for display.
- UI hiding is convenience; API middleware and RLS are the real protection.

## C. Beginner flow: "How is location processed?"

1. `useDeviceLocation()` starts `navigator.geolocation.watchPosition`. Coordinates live in React state (`fix`, `lastKnown`) only.
2. `index.tsx` uses the live fix if it is inside the bundled offline map bounds; otherwise it falls back to last known inside bounds, or `null`.
3. Sharing is OFF until the user flips the Profile switch.
4. Turning ON: `PUT /api/location/me` → backend validates token, coordinates, role, rate limit → service-role upsert into `user_locations` → trigger writes history if coordinates changed → `writeAudit` with `{ shared: true }` (no coordinates).
5. Reading: `GET /api/location/me` returns only the caller's row. `GET /api/location/<other-id>` returns 403 and writes `location.access_denied`.
6. SOS: `POST /api/sos` stores optional coordinates in `sos_events`; audit stores only `has_fix`. Device share/clipboard still works without the backend.

## D. Beginner flow: "How do frontend, backend and database talk?"

- Frontend → Supabase (direct): auth, telemetry reads/Realtime, hazard data, owner simulation RPC, sensor devices RLS writes. Uses publishable key + user JWT.
- Frontend → Express backend (port 3001): `/api/me`, profile, location, SOS, admin, audit, auth events. Uses `Authorization: Bearer <supabase token>`.
- Express backend → Supabase REST/Auth: verifies token (`/auth/v1/user`), reads role/`profiles`, and with service key reads/writes private tables and audit logs.
- Express backend → SQLite: local telemetry and alerts for development.
- Renode bridge → Supabase RPC `ingest_telemetry` with device secret; optional mirror → Express `/api/telemetry`.
- Firmware ← UART 12345 ← Renode; bridge sends commands to firmware via UART (`CMD:...`).

## E. Beginner flow: "How are sensor values processed?"

1. Input: `POST /api/telemetry` or frontend reading from Supabase.
2. `shared/risk_thresholds.json` defines ranges and thresholds. Generated copies:
   - `firmware/src/risk_thresholds.h`
   - `backend/risk-thresholds.generated.js`
   - `frontend/src/lib/risk-thresholds.generated.ts`
   - SQL `classify_sensor_reading` mirrors the same values.
3. Numeric values are authoritative. Client-sent labels are ignored/recomputed. Unknown label → MEDIUM, never SAFE.
4. `classifySensorRisk("flood", water_distance_cm)`:
   - ≤8 CRITICAL, ≤12 HIGH, ≤20 MEDIUM, else LOW.
   - Air ≤54 HIGH, ≤69 MEDIUM, else LOW.
   - Water ≤64 HIGH, ≤79 MEDIUM, else LOW.
   - Earthquake ≥25 HIGH, ≥18 MEDIUM, else LOW.
5. Frontend `ai-monitor.ts` evaluates all four, picks the highest risk, builds alert items. `HomeDashboard` shows cards; `AlertsDashboard` lists alerts; map shows zone/device markers.

## F. Beginner flow: "How does offline work?"

1. `data/city.ts` builds the road graph, zones, places and buildings locally at import time (no network).
2. `sync.ts` caches the last synced hazard dataset in `localStorage` under `floodsafe:dataset`.
3. On startup, cached dataset is loaded; a cached telemetry row is dropped until the cloud confirms a row, so stale readings are not shown as live.
4. `MapCanvas` (SVG) works fully offline. `StreetMap` needs OSM tiles from the internet; if tiles fail it shows a retry notice.
5. Service worker (`vite.config.ts`, `register-sw.ts`) caches the app shell and built assets. `check-pwa-output.mjs` verifies precache output at build time.

## G. Beginner flow: "How do maps work?"

- Coordinate helpers in `data/city.ts`: `pointInPolygon`, `riskAt`, `distanceM`, `isInsideOfflineMap`.
- `MapScreen` builds the graph from `CITY.edges` after `ruleEngine.applyReports` applies current zones/closures.
- User position: live GPS if inside map, else manual pin, else last known inside map, else none.
- Selecting a place → `findSafeRoutes` ranks routes by safety score and distance; active route drawn on map; `fitPoints` frames it.
- Registered sensors come from `sensor_devices`; only active devices with published in-bounds coordinates get markers. No GPS fallback for sensor positions.

## H. Beginner flow: "How are errors handled?"

- Frontend: try/catch around API calls; `ApiError` carries status/code/message; UI shows clear messages; root error boundary and error page exist.
- Backend: thrown `AppError` or unexpected error goes to central handler; JSON error shape; no stack/SQL/secret leakage.
- Audit failures: critical writes throw safe 503; best-effort events log only action + code.
- Login page: distinguishes network unreachable vs auth rejected and checks `navigator.onLine`.

## I. File-by-file quick reference

### Backend files

| File | Important code / variables | Notes |
| --- | --- | --- |
| `server.js` | `app`, `server`, `wss`, `supabase`, `sensorState`, `allowedCorsOrigins`, `limiters`, `SQLITE_DB_PATH`, `db`, `broadcast`, route handlers, error handler, `PORT` | Entry point. See 05 for function table. |
| `r4-routes.js` | `registerR4Routes`, `parseUuidParam`, `mapUserRow`, `getOwnLocationRow`, route handlers | All R4 endpoints. |
| `auth.js` | `UUID_RE`, `mapRoleToAppRole`, `mapAppRoleToDbRole`, `decodeJwtPayload`, `verifySupabaseToken`, `fetchProfile`, `extractBearerToken`, `authenticateUser`, `authorizeRole`, `requireAdmin` | Token + role enforcement. |
| `audit.js` | `FORBIDDEN_METADATA_KEY`, `sanitizeMetadata`, `buildAuditRow`, `writeAudit`, `auditBestEffort` | Safe audit writing. |
| `validation.js` | schemas, `assertNoPrivilegeFields`, `parseWithSchema` | Input validation. |
| `rate-limit.js` | `envInt`, `createLimiter`, `createLimiters` | Rate limits. |
| `supabase-rest.js` | `supabaseConfig`, `requireServiceKey`, `restRequest`, `serviceRest` | REST/Auth fetch helper. |
| `errors.js` | `AppError`, `errorPayload` | Error shape. |
| `risk-thresholds.generated.js` | `SENSOR_THRESHOLDS`, `classifySensorRisk`, `normalizeRiskLabel`, `isRecognisedRiskLabel` | Generated; do not edit. |
| `tests/r4.test.js` | 26 tests with mock Supabase | `npm test`. |
| `tests/r4-live.js` | Live sandbox checks + cleanup | Optional; needs real `.env`. |

### Frontend core files

| File | Important code / variables | Notes |
| --- | --- | --- |
| `src/routes/index.tsx` | `AuthenticatedEnviroShieldApp`, `EnviroShieldMainApp`, `session`, `role`, `dataset`, `cloud`, `sensorRegistry`, `locationShareEnabled`, `handleSendSos`, `handleToggleLocationShare`, `saveCloudSimulation`, `handleLogout`, `showSensorControl`, `isAdmin` | Main app and tab routing. |
| `src/routes/admin.tsx` | `AdminRoute`, session state | Direct `/admin` entry. |
| `src/routes/__root.tsx` | `Route`, `RootShell`, `RootComponent`, `THEME_INIT_SCRIPT` | HTML shell and providers. |
| `src/components/AdminScreen.tsx` | `access`, `me`, `users`, `logs`, `loadUsers`, `loadLogs`, `refresh`, `changeRole`, `PAGE_SIZE` | Admin console. |
| `src/components/ProfileScreen.tsx` | `profile`, `saveToast`, `notifications`, `handleSave`, `toggleNotification`, location switch | Profile UI. |
| `src/components/SettingsScreen.tsx` | `isOwner`, `sourceKind`, `sensorControlEnabled` switch, `SensorLocationManager` | Settings/Admin dev options. |
| `src/components/HomeDashboard.tsx` | `selectedSensor`, `timeRange`, `getStatusBanner`, `renderSensorModal`, `showSensorControl`, `SensorControlPanel` | Home UI. |
| `src/components/MapScreen.tsx` | `mapMode`, `layers`, `selection`, `destination`, `routes`, `originNode`, `sensorMarkers`, `startRoute`, `handlePick`, `locationNote` | Map orchestration. |
| `src/components/MapCanvas.tsx` | `toX`, `toY`, `zoomAt`, `svgPoint`, pointer/pinch handlers, `useImperativeHandle` | Offline SVG map. |
| `src/components/OsmMapCanvas.tsx` | Leaflet map setup, tile layer, overlays, popups, fit bounds | Street map. |
| `src/components/StreetMap.tsx` | dynamic import loader, `handleRef` | Client-only Leaflet wrapper. |
| `src/components/AlertsDashboard.tsx` | `filter`, `filteredAlerts`, `criticalCount`, `warningCount`, `getSeverityStyle` | Alerts UI. |
| `src/components/EmergencyOverlay.tsx` | `INSTRUCTIONS`, `scoreColor`, recommendations list | Emergency mode UI. |
| `src/components/SensorControlPanel.tsx` | `FIELDS`, `draft`, `dirty`, `validationError`, `save` | Owner simulation form. |
| `src/components/SensorLocationManager.tsx` | validation, save/delete coordinates, picker modal, RLS-aware errors | Owner sensor registry. |
| `src/components/SensorReadings.tsx` | `sensorLevel`, `worstLevelOf`, `DeviceTypeBadge`, `DemoLocationNote`, `SensorProvenance` | Shared sensor UI helpers. |
| `src/components/LocationPickerModal.tsx` | `picked`, map picker handlers | Coordinate picker. |
| `src/components/ThemeMenu.tsx` | `open`, `setMode`, outside click/Escape handling | Theme switch. |
| `src/components/ui/*.tsx` | shadcn/Radix primitives | Reusable UI controls, not business logic. |

### Frontend lib/integration files

| File | Important code / variables |
| --- | --- |
| `src/lib/api.ts` | `API_BASE_URL`, `ApiError`, `getAccessToken`, `apiRequest`, `recordAuthEvent`, `getMyAccount` |
| `src/lib/roles.ts` | `toAppRole`, `isAdminDbRole`, `roleLabel` |
| `src/lib/hooks.ts` | `useOnlineStatus`, `useDeviceLocation` |
| `src/lib/supabase-config.ts` | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `isSupabaseConfigured` |
| `src/lib/cloud-telemetry.ts` | `useCloudTelemetry`, `sourceKindOf`, `TELEMETRY_DEVICE_ID`, `STALE_AFTER_MS` |
| `src/lib/sync.ts` | `loadCachedDataset`, `syncDataset`, data interfaces |
| `src/lib/local-cache.ts` | `loadLocal`, `saveLocal`, `formatAge`, `freshnessOf` |
| `src/lib/sensor-devices.ts` | `useSensorDevices`, `saveSensorDevice`, validators, `deviceTypeOf`, `devicePhase` |
| `src/lib/ai-monitor.ts` | `evaluateOverallRisk`, `assessSituation` |
| `src/lib/intelligence.ts` | `ruleEngine`, `indexEdgeGeometry`, `mergeShelterStatus`, `recommendSafePlaces`, `searchPlaces` |
| `src/lib/routing.ts` | `buildGraph`, `nearestGraphNode`, `findSafeRoutes`, `routeHazardWarnings` |
| `src/lib/risk-thresholds.generated.ts` | Generated thresholds/classifier |
| `src/lib/forest-fire.ts` | `evaluateForestFireRisk`, `isForestFireDetected`, `normalizeFireRisk`, `createForestFireTelemetry`, `generateThermalDemoTelemetry`, `buildForestFireMapMarker` |
| `src/lib/disaster-watcher.ts` | `DisasterWatcher` class and alert creators |
| `src/lib/dev-preferences.ts` | read/write Sensor Control preference |
| `src/lib/theme.tsx` | `ThemeProvider`, `useTheme`, `THEME_INIT_SCRIPT` |
| `src/lib/register-sw.ts` | service worker registration/offline shell |
| `src/lib/error-capture.ts`, `error-page.ts`, `lovable-error-reporting.ts` | error capture/rendering/reporting |
| `src/lib/native-bars.ts` | Android system bar helper |
| `src/lib/utils.ts` | `cn` |
| `src/integrations/supabase/client.ts` | `supabase` proxy, custom fetch for `sb_*` keys, session persistence |
| `src/integrations/supabase/previewAuthStorage.ts` | storage adapter |
| `src/integrations/supabase/types.ts` | generated DB types |
| `src/integrations/supabase/client.server.ts`, `auth-attacher.ts`, `auth-middleware.ts`, `cron-auth.ts` | optional server helpers, not in normal SPA path |

### Other files

| File | Important code / variables |
| --- | --- |
| `frontend/public/login.html` | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SECURITY_API_URL`, `persistSession`, `authStorageKey`, `authenticate`, `authRequest`, `nativeAuthRequest`, `webAuthRequest`, `notifySecurityBackend` |
| `frontend/src/data/city.ts` | `BOUNDS`, `CITY_NAME`, `BASE_ZONES`, `CITY`, `riskAt`, `distanceM`, `isInsideOfflineMap`, `PLACE_LABELS` |
| `firmware/src/main.c` | `water_distance`, `earthquake_level`, `air_quality`, `water_quality`, `print_sensor_data`, `check_buttons`, `check_uart`, `update_automatic_values` |
| `renode/serial_bridge.py` | `load_env_file`, `rpc`, `connect_to_renode`, `build_reading`, `upload_reading`, `spool_append`, `spool_drain`, `forward_telemetry`, `command_worker`, `CommandHandler`, `read_from_renode` |
| `scripts/gen_risk_thresholds.mjs` | Reads JSON, writes header/JS/TS outputs |
| `scripts/check-pwa-output.mjs` | Verifies PWA build artifacts and precache |
| `scripts/setup-device-secret.cjs` | Generates device secret and writes local env files; prints only SHA-256 hash |
| `supabase/migrations/*.sql` | Schema, RLS, functions, triggers (see 06) |

## J. Simple examples to remember

- **"Why did my sensor value not change the dashboard?"** Check `sensor_telemetry` newest row: `created_at` must be within 2 minutes (`STALE_AFTER_MS`) and cloud-confirmed; otherwise phase becomes `stale`/`waiting`. If an owner cloud simulation was saved, Renode is held for 2 minutes.
- **"Why does a viewer see Developer Options?"** They should not. `SettingsScreen` checks `role === "owner"`. If shown, check the `profiles.role` query and session.
- **"Why does Admin Console say backend unreachable?"** Start `backend` on port 3001 and set `VITE_BACKEND_URL` if hosted elsewhere.
- **"Why is the sensor pin not on the map?"** Device must exist in `sensor_devices`, be active, have both coordinates published, and lie inside the offline map bounds.
- **"Why is flood 6 cm CRITICAL?"** `shared/risk_thresholds.json` sets `criticalMax: 8`; all layers use the same generated rule.
