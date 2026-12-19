# 05 — Backend Explanation

Backend folder: `EnviroShield_AI-unified/backend/`. It is Express 5 + HTTP + WebSocket + SQLite + optional Supabase.

## 1. Server startup sequence (`server.js`)

1. `require('express')`, `cors`, `sqlite3`, `ws`, `http`, `path`, `fs`, `@supabase/supabase-js`, generated risk thresholds.
2. Find env file: `backend/.env` first, then `EnviroShield_AI-unified/.env`; load with `dotenv`.
3. Load R4 modules: `errors`, `auth`, `rate-limit`, `r4-routes`.
4. Read `NODE_ENV`, create Express `app`, HTTP `server`, WebSocketServer `wss`.
5. Create Supabase client:
   - URL from `SUPABASE_URL`.
   - Server key from `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY`.
   - Key fallback in non-production: `SUPABASE_ANON_KEY` or `SUPABASE_PUBLISHABLE_KEY`.
   - `persistSession: false`, `autoRefreshToken: false`.
   - Missing config logs a warning (does not crash).
6. Initialize in-memory `sensorState` (default demo values, mode AUTO, floodRisk LOW) and `latestTelemetryAt`.
7. Build CORS allow-list from `CORS_ORIGINS` (or `CORS_ORIGIN`); development default includes `http://localhost:8080`, `http://127.0.0.1:8080`, `https://localhost`, `capacitor://localhost`. `*` throws.
8. Security middleware:
   - `app.disable('x-powered-by')`
   - `app.set('trust proxy', false)` (do not trust spoofed `X-Forwarded-For`)
   - headers `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`
   - `cors(...)` with methods GET/POST/PATCH/PUT/DELETE/OPTIONS and headers Content-Type/Authorization
   - `express.json({ limit: '64kb' })`
   - general rate limiter on `/api` (health skipped)
9. Create SQLite DB at `SQLITE_DB_PATH` or `backend/local_store.db`; create tables `telemetry` and `alerts` if missing.
10. Define and register routes, WebSocket origin check, R4 routes, JSON 404, central error handler.
11. Validate `PORT` (integer 1–65535, default 3001) and `server.listen(PORT)`.

## 2. Main helper functions in `server.js`

| Function | What it does |
| --- | --- |
| `sanitizeNumber(value, fallback)` | Converts to finite number or returns fallback. |
| `validateTelemetryPayload(payload)` | Validates object shape, `device_id`, numeric ranges (water 0–200, earthquake/air/water 0–100), `created_at`, string fields; warns on unrecognized risk labels. Returns error string or null. |
| `updateSensorState(payload, source)` | Merges readings into `sensorState`, always recomputes flood risk from the numeric clearance, updates timestamp/source, broadcasts over WebSocket. |
| `normalizeTelemetryPayload(raw)` | Normalizes aliases (`water_distance_cm`/`waterLevel`, etc.), computes all four risk labels from numbers, returns stored payload shape. |
| `toSupabaseRow(raw)` | Converts a reading into the `sensor_telemetry` row (recomputes labels). |
| `persistTelemetryToSupabase(raw)` | Inserts a row via Supabase client; throws a safe error on failure. |
| `forwardControlToBridge(payload)` | POSTs JSON to `127.0.0.1:3002/command` with 3 s timeout; returns deferred 503 on error. |
| `broadcast(type, data)` | Sends `{ type, data }` JSON to all open WebSocket clients. |
| `evaluateAlerts(t)` | Creates deduplicated local alerts for flood/earthquake/air thresholds via `generateAlert`. |
| `generateAlert(severity,title,message,source)` | Inserts an alert only if the same title was not inserted in the last 5 minutes; broadcasts `alert_new`. |

## 3. Public and legacy endpoints (`server.js`)

| Method & path | Auth | Behaviour |
| --- | --- | --- |
| `GET /api/health` | Public | Returns `{ status, backend, supabase: { configured, status }, bridge, renode, latestSensorTimestamp, currentMode, currentFloodRisk }`. Checks Supabase with a 1-row select. |
| `GET /api/sensors` | Public | Returns in-memory `sensorState`. |
| `POST /api/sensors/manual` | Admin token | Local only (501 in production). Updates state and forwards a `set` command to the bridge. |
| `POST /api/sensors/mode` | Admin token | Local only (501 in production). Modes AUTO / MANUAL / HIGH_FLOOD_RISK; forwards scenario/mode to bridge. |
| `POST /api/telemetry` | Public, rate-limited | Validates payload. Production: require Supabase and insert there. Development: insert into SQLite first, then try Supabase sync; returns `cloudSync: failed` if cloud fails but local stored. Broadcasts updates and evaluates alerts. |
| `GET /api/telemetry/latest` | Public | Production: newest Supabase row or null; development: newest SQLite row or null. |
| `GET /api/telemetry/history?hours=` | Public | `hours` integer 1–720. Production reads Supabase since time; development reads SQLite. |
| `GET /api/alerts` | Public | Last 50 local SQLite alerts ordered by `issued_at`. |
| `POST /api/control` | Admin token | Local only (501 in production). Forwards body to bridge; returns 502 on invalid bridge response, error on non-2xx/not ok, else `{ success:true, connected }`. |

Note: `POST /api/telemetry` is intentionally open to the local bridge workflow. It is validated and rate-limited. The Renode bridge itself authenticates to Supabase's `ingest_telemetry` RPC with the device secret. Do not expose this endpoint publicly without a trusted reverse proxy or additional bridge authentication.

## 4. R4 routes (`r4-routes.js`)

All protected routes run `authenticateUser` first. Admin routes also run `requireAdmin`.

| Endpoint | Handler logic |
| --- | --- |
| `POST /api/auth/login-failed` | Public, auth limiter, requires empty JSON body. Writes best-effort audit `auth.login_failed` (anonymous, no email/password). |
| `POST /api/auth/login` | Authenticated. Writes best-effort audit `auth.login`, returns `{ recorded, user }`. |
| `POST /api/auth/logout` | Authenticated. Writes best-effort audit `auth.logout`. |
| `GET /api/me` | Returns `{ user: { id, email, role, db_role, created_at } }`. |
| `GET /api/profile/me` | Service-role read of own `user_profiles` row. |
| `PATCH /api/profile/me` | Rejects privilege fields (`assertNoPrivilegeFields` → 403), validates with Zod, loads existing row, merges allowed fields, upserts with `on_conflict=user_id`, writes audit `profile.update` with field names only. |
| `GET /api/location/me` | Service-role read of own `user_locations` row. |
| `GET /api/location/:userId` | Validates UUID. If id ≠ caller → best-effort audit `location.access_denied` and 403 (even Admins cannot read others' coordinates). Else own row. |
| `PUT /api/location/me` | Validates `{ latitude, longitude, accuracy_m?, label?, is_shared? }`, upserts own row, chooses audit action `location.update` / `share_enabled` / `share_disabled`, metadata `{ shared }` only. |
| `DELETE /api/location/me/share` | Requires existing row (404 if none). If not shared returns unchanged. Otherwise patches `is_shared:false`, audits `location.share_disabled`. |
| `POST /api/sos` | Validates optional coordinate pair + accuracy + note. Inserts `sos_events` row with status `recorded`. Audits `sos.activate` with `{ has_fix }` only. Returns 201 with id/status/created_at/has_fix. |
| `GET /api/sos/me` | Own latest 20 SOS rows. |
| `GET /api/admin/users` | Admin only. Reads `profiles`, maps roles, audits `admin.users.view` with count. |
| `PATCH /api/admin/users/:id/role` | Admin only. Self-change → audit `role.change` denied + 403. Validates role `citizen|admin`. Maps to DB role `viewer|owner`. Loads target (404 if missing). No-op if same. Updates profile, audits `role.change` with previous/new role apps. |
| `GET /api/admin/audit-logs` | Admin only. Validates limit 1–100, offset 0–100000, action regex, status enum, user_id UUID. Reads `security_audit_logs` ordered newest first. Audits `admin.audit_logs.view` with filters (no sensitive values). |

## 5. Authentication module (`auth.js`)

1. `mapRoleToAppRole(dbRole)`: `owner` or `admin` → `admin`; everything else → `citizen`.
2. `mapAppRoleToDbRole(appRole)`: `admin` → `owner`; `citizen` → `viewer`; otherwise null.
3. `extractBearerToken(req)`: requires `Authorization: Bearer <token>`; missing → `401 UNAUTHENTICATED`; malformed → `401 INVALID_TOKEN`.
4. `decodeJwtPayload(token)`: checks 3 non-empty parts, decodes base64url payload JSON, rejects non-object.
5. `verifySupabaseToken(token)`:
   - checks `exp` exists and > now (`401 TOKEN_EXPIRED` if expired);
   - checks `nbf` not more than 5 s in the future;
   - calls Supabase `GET /auth/v1/user` with public key (or service key) and user token;
   - 401/403 from Supabase → `401 INVALID_TOKEN`;
   - other failures → `503 AUTH_UNAVAILABLE`;
   - checks returned id matches `sub` claim and is a UUID.
6. `fetchProfile(userId, userToken)`: reads `profiles` row with service key, or with the user token fallback (RLS allows own row only).
7. `authenticateUser`: sets `req.user = { id, email, role, dbRole, createdAt, token }`; errors go to `next(error)`.
8. `authorizeRole(...roles)`: missing user → 401; wrong role → best-effort `auth.access_denied` audit and `403 FORBIDDEN`.
9. `requireAdmin = authorizeRole('admin')`.

Note: local `exp`/`nbf` parsing does not verify the signature; the Supabase `/auth/v1/user` call does the real verification. A forged payload fails there.

## 6. Audit module (`audit.js`)

- `FORBIDDEN_METADATA_KEY`: regex that drops keys matching password/token/secret/authorization/jwt/api key/latitude/longitude/lng/lon/coord/gps/geolocation/position.
- `sanitizeMetadata(input)`: keeps only null/boolean/finite number/short string (≤200 chars) values under allowed keys.
- `buildAuditRow(entry)`: shapes `user_id`, `action`, `resource_type` (≤64), `resource_id` (≤128), `status`, `metadata`, `created_at`.
- `writeAudit(entry)`: validates action non-empty ≤64, POSTs to `security_audit_logs` with service key; failure throws `503 AUDIT_UNAVAILABLE` so critical operations can fail safely.
- `auditBestEffort(entry)`: wraps `writeAudit`; logs only action and error code; returns true/false, never throws.

## 7. Validation module (`validation.js`)

- Zod schemas: UUID, latitude (-90..90, finite), longitude (-180..180, finite), accuracy (0..1,000,000), phone (optional; `+digits` format 5–32 chars), strict empty object, strict location body, SOS body with coordinate-pair rule, role enum `citizen|admin`, profile fields (full_name ≤120, phone, blood_group enum, emergency_name, emergency_phone; at least one field), audit query (limit/offset/action/status/user_id).
- `assertNoPrivilegeFields(body)`: if body contains `role`, `roles`, `is_admin`, `is_owner`, `admin`, `privileges`, `permissions`, `user_metadata`, `app_metadata` → `403 ROLE_CHANGE_FORBIDDEN`.
- `parseWithSchema(schema, value)`: validates and throws `400 VALIDATION_ERROR` with `{ field, message }` details.

## 8. Rate limiting (`rate-limit.js`)

- `envInt(name, fallback)` reads positive integers.
- `createLimiter` uses `express-rate-limit`, standard headers only, skips OPTIONS and `/api/health`.
- Key is `user:<id>` for account-aware limits after auth, otherwise normalized IP via `ipKeyGenerator`.
- Returns 429 `{ error, code: "RATE_LIMITED" }`.
- `createLimiters()` builds general, telemetry, auth, sos, location, profile, admin, audit, control limiters from env vars.

## 9. Supabase REST helper (`supabase-rest.js`)

- `supabaseConfig()`: URL (trailing slash removed), service key (`SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY`), public key (`SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY`).
- `requireServiceKey()`: throws `503 SECURE_STORAGE_NOT_CONFIGURED` if URL or service key missing.
- `restRequest(path, { method, body, token, apikey, prefer })`: adds `apikey`; adds `Authorization: Bearer <token>` when token is given; for legacy non-`sb_` keys also adds Bearer; optional JSON body/Prefer header; 8 s AbortController timeout; returns `{ ok, status, data }` or throws `503 STORAGE_UNAVAILABLE`.
- `serviceRest(path, options)`: calls `restRequest` with service key in both apikey and token.

## 10. Errors (`errors.js`) and central error handling (`server.js`)

- `AppError(status, code, message, details)` — thrown by routes/middleware.
- `errorPayload(code, message, details)` — standard JSON error body.
- Central middleware maps:
  - `AppError` → its status/code/message/details.
  - invalid JSON → 400 `INVALID_JSON`.
  - body too large → 413 `PAYLOAD_TOO_LARGE`.
  - other 4xx status → 400 `BAD_REQUEST`.
  - SQLite `SQLITE_ERROR` → 500 `STORAGE_UNAVAILABLE`.
  - anything else → 500 `INTERNAL_ERROR`.
  - 5xx logs only code + safe error code, never bodies/tokens/coordinates.
- Unknown `/api/*` routes return JSON 404 `NOT_FOUND`.

## 11. Tests

- `tests/r4.test.js`: 26 tests using a local mock Supabase HTTP server. Covers role mapping, token validation, auth/admin guards, location privacy, SOS, profile privilege rejection, role changes/self-demotion, audit metadata sanitization, rate limiting, CORS preflight and strict validation.
- `tests/r4-live.js`: optional live Supabase sandbox checks; creates throwaway users and deletes them in `finally`. Do not run against production user data casually.
