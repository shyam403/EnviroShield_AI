# R4 — Role-Based Access Control, Location Privacy and Audit Trail

This document covers the HackWithAditya 2026 Phase-2 R4 implementation. It
integrates with the existing React/TanStack Start frontend, Express backend
(port 3001), Supabase Auth/database and Capacitor Android app. No existing
table, policy, endpoint or feature was replaced.

## 1. Roles

| R4 name | Existing database value | Can do |
| --- | --- | --- |
| Citizen | `profiles.role = 'viewer'` | Sign in, read alerts/maps/risk data, own profile, own private location, SOS, permitted profile fields |
| Admin | `profiles.role = 'owner'` | Everything a Citizen can do, plus Admin Console (`/admin`), user role management, audit logs, simulation controls and sensor locations |

Existing database values are **not rewritten**. `public.is_admin()` maps to the
existing `public.is_owner()` helper. The backend maps `owner → admin` and
`viewer → citizen` on every request. Unknown or missing roles fall back to
Citizen.

Role changes are administrative only:

- Clients have `SELECT` only on `profiles`; `INSERT/UPDATE/DELETE` are revoked
  from `anon` and `authenticated`.
- `POST /api/profile/me` rejects privilege fields (`role`, `is_admin`, etc.)
  with HTTP `403 ROLE_CHANGE_FORBIDDEN`.
- Admins cannot change their own role (`403 SELF_ROLE_CHANGE_FORBIDDEN`).

## 2. Authentication architecture

- **Login page:** existing `frontend/public/login.html` talks directly to
  Supabase Auth and stores the real Supabase session. No second login system
  was added.
- **Backend token verification** (`backend/auth.js`): every protected request
  must send `Authorization: Bearer <supabase-access-token>`.
  1. Token format, `exp` and `nbf` are checked locally (`401 TOKEN_EXPIRED`,
     `401 INVALID_TOKEN`).
  2. The token signature and account are verified server-side with Supabase
     Auth (`GET {SUPABASE_URL}/auth/v1/user`). A forged or revoked token returns
     `401 INVALID_TOKEN`.
  3. The role is read from `public.profiles` in the database, never from the
     frontend or token claims.
- **Auth audit events:** `login.html` sends a best-effort `POST /api/auth/login`
  after sign-in and `POST /api/auth/login-failed` on a rejected sign-in (no
  email or password is sent). The app sends `POST /api/auth/logout` before
  `supabase.auth.signOut()`. Login never depends on the backend being up.
- **Missing token:** `401 UNAUTHENTICATED`.

## 3. Authorization middleware

`backend/auth.js` exports:

- `authenticateUser` — verifies the Bearer token, loads the profile and sets
  `req.user = { id, email, role, dbRole, token }`. Any error is passed to the
  central error handler.
- `authorizeRole(...allowedRoles)` — returns `403 FORBIDDEN` for a wrong role
  and records a best-effort `auth.access_denied` audit event.
- `requireAdmin` — `authorizeRole('admin')`.

Frontend hiding is convenience only. Admin routes, admin APIs, private
locations and audit logs are enforced by the backend and Supabase RLS.

## 4. Protected endpoints

Public, unchanged: `GET /api/health`, `GET /api/sensors`, `GET /api/alerts`,
`GET /api/telemetry/latest`, `GET /api/telemetry/history`,
`POST /api/telemetry` (validated, rate-limited, used by the Renode bridge).

| Endpoint | Role | Notes |
| --- | --- | --- |
| `GET /api/me` | Citizen, Admin | Own account and canonical role |
| `GET /api/profile/me`, `PATCH /api/profile/me` | Citizen, Admin | Permitted fields only; `role`/`is_admin` → 403 |
| `GET /api/location/me` | Citizen, Admin | Own private location only |
| `PUT /api/location/me` | Citizen, Admin (self) | Validates latitude −90…90, longitude −180…180; explicit `is_shared` toggle |
| `DELETE /api/location/me/share` | Citizen, Admin (self) | Stops sharing, keeps record |
| `GET /api/location/:userId` | Own user id only | Another user (even for an Admin) → `403 FORBIDDEN` |
| `POST /api/sos`, `GET /api/sos/me` | Citizen, Admin | Own SOS records only; audit has no coordinates |
| `POST /api/auth/login`, `logout` | Authenticated | Audit events |
| `POST /api/auth/login-failed` | Public, rate-limited | Anonymous failure audit; no email/password |
| `GET /api/admin/users` | Admin | `403` for Citizen |
| `PATCH /api/admin/users/:id/role` | Admin | `role` must be `citizen` or `admin`; self-change → 403; audited |
| `GET /api/admin/audit-logs` | Admin | Filters `action`, `status`, `user_id`; pagination `limit` (1–100), `offset` |
| `POST /api/sensors/manual`, `/api/sensors/mode`, `/api/control` | Admin | Local simulation/control endpoints now require an Admin token |

## 5. Input validation

`backend/validation.js` uses **Zod**:

- Strict objects reject unexpected fields on location, SOS, role and profile
  requests.
- Latitude must be a finite number −90…90; longitude −180…180; `accuracy_m`
  0…1,000,000; coordinates must be supplied together for SOS.
- UUID route parameters are validated.
- Roles accept only `citizen` or `admin`.
- Profile updates accept only `full_name`, `phone`, `blood_group`,
  `emergency_name`, `emergency_phone`; sign-in email and role are not accepted.
- Audit query parameters are validated (`limit`, `offset`, `action`, `status`,
  `user_id`).
- Request body size is limited to 64 kB by existing `express.json`.
- Malformed JSON returns `400 INVALID_JSON`; oversized body returns
  `413 PAYLOAD_TOO_LARGE`.

Every error uses a consistent JSON shape: `{ "error": "...", "code": "..." }`
(with optional `details` for validation errors).

## 6. Rate limiting

`backend/rate-limit.js` uses `express-rate-limit`. `trust proxy` is `false`, so
`X-Forwarded-For` cannot spoof the client IP. Authenticated sensitive limits
are keyed by account id, otherwise by normalized IP. Responses return
`429 { "error": "Too many requests. Please try again later.", "code": "RATE_LIMITED" }`.
Health checks and WebSocket traffic are not limited.

| Environment variable | Default | Scope |
| --- | --- | --- |
| `RATE_LIMIT_GENERAL_MAX` | 300 / min | All `/api` routes except health |
| `RATE_LIMIT_TELEMETRY_MAX` | 240 / min | `POST /api/telemetry` |
| `RATE_LIMIT_AUTH_MAX` | 10 / window | `/api/auth/login`, `logout`, `login-failed` |
| `RATE_LIMIT_AUTH_WINDOW_MS` | 60000 | Auth window |
| `RATE_LIMIT_SOS_MAX` | 10 / min | `POST /api/sos` (per account) |
| `RATE_LIMIT_LOCATION_MAX` | 30 / min | Location endpoints |
| `RATE_LIMIT_PROFILE_MAX` | 20 / min | Profile update |
| `RATE_LIMIT_ADMIN_MAX` | 60 / min | Admin users/role endpoints |
| `RATE_LIMIT_AUDIT_MAX` | 30 / min | Audit-log endpoint |
| `RATE_LIMIT_CONTROL_MAX` | 30 / min | Legacy simulation/control endpoints |

## 7. Location privacy model

- **Device GPS:** `useDeviceLocation` keeps coordinates in memory only. The
  previous `localStorage` `lastFix` cache was removed.
- **Explicit sharing:** Profile → *Location Privacy & Sharing* is OFF by
  default. Turning it ON sends the current device fix to
  `PUT /api/location/me` with `is_shared: true`; turning it OFF calls
  `DELETE /api/location/me/share`.
- **Backend storage only:** writes to `user_locations` and `sos_events` are
  done with the server-side service key after token, role, validation and audit
  checks. Clients have no write grants.
- **Ownership:** citizens can read only their own rows in `user_locations`,
  `user_location_history`, `sos_events` and `user_profiles`. `GET
  /api/location/:userId` returns `403` for any other id, including for Admins.
  Admins have no default access to precise citizen coordinates.
- **Location history:** a trigger writes `user_location_history` when
  coordinates change; it is owner-read only through RLS.
- **SOS:** existing device share/copy SOS still works. When online, the app also
  records an `sos_events` row through `POST /api/sos`, with optional validated
  coordinates, and writes an `sos.activate` audit entry **without**
  coordinates.
- **Logs and responses:** coordinates are never logged or stored in audit
  metadata. Authorized responses return only the caller's own record.

### Required Supabase RLS policies

Migration `supabase/migrations/20261218090000_r4_rbac_location_privacy_audit.sql`
adds, idempotently:

| Table | RLS | Client access |
| --- | --- | --- |
| `security_audit_logs` | Enabled, 1 policy | `SELECT` only for Admin via `is_admin()`; no insert/update/delete grants |
| `user_locations` | Enabled, 1 policy | Own `SELECT` only; writes service-role only |
| `user_location_history` | Enabled, 1 policy | Own `SELECT` only; trigger-filled |
| `sos_events` | Enabled, 1 policy | Own `SELECT` only; backend writes |
| `user_profiles` | Enabled, 1 policy | Own `SELECT` only; backend writes |
| `profiles` (existing) | Existing policies | `SELECT` only; write grants revoked from clients |

The migration is additive and preserves existing data, tables and policies. It
has been applied to the hosted project. For a fresh project run:

```powershell
supabase db push
# or paste the migration SQL into the Supabase SQL Editor
```

## 8. Security audit trail

`public.security_audit_logs` fields: `id`, `user_id` (nullable for anonymous
failed logins), `action`, `resource_type`, `resource_id`, `status`
(`success` / `failure` / `denied`), `metadata` (jsonb), `created_at` (UTC
`timestamptz`).

Recorded actions: `auth.login`, `auth.login_failed`, `auth.logout`,
`auth.access_denied`, `location.update`, `location.share_enabled`,
`location.share_disabled`, `location.access_denied`, `sos.activate`,
`profile.update`, `role.change`, `admin.users.view`, `admin.audit_logs.view`.

Integrity rules:

- Rows are written only by trusted backend code using the server-side service
  key; there is no client insert endpoint or grant.
- Citizens cannot read audit rows through the backend (`403`) or through
  Supabase RLS (0 rows / no grant). There are no update or delete grants.
- Audit metadata is sanitized: keys matching password/token/secret/key/
  coordinates/GPS/position are dropped. Profile updates log field names only.
- Failed writes on critical endpoints return a safe error (`AUDIT_UNAVAILABLE`);
  non-critical events (login/logout/access denied) are best effort and never
  break the request.

Admin UI: the Admin role sees an **Admin** tab in the main app and can open
`/admin` directly. Citizens who open `/admin` see **403 — Admin access required**;
the backend still returns HTTP 403 for the API calls. The console lists users
with role controls and the audit log with User, Action, Resource, Status and
UTC Time, action/status filters and prev/next pagination.

## 9. Environment variables

Copy placeholders from `.env.example` to `backend/.env` and
`frontend/.env.example` to `frontend/.env`. Never commit `.env` files
(both are git-ignored).

Backend (`backend/.env`):

- `SUPABASE_URL` — project URL
- `SUPABASE_PUBLISHABLE_KEY` — public key, used to verify user tokens
- `SUPABASE_SERVICE_ROLE_KEY` — secret server-side only (audit, roles, location,
  SOS, profile storage). Never send to the browser.
- `CORS_ORIGINS` — explicit allowed origins (defaults include localhost:8080
  and `capacitor://localhost`)
- `RATE_LIMIT_*` — optional tuning values listed in section 6

Frontend (`frontend/.env`, public values only):

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VITE_BACKEND_URL` — optional, defaults to `http://localhost:3001`

## 10. Test commands

```powershell
# Backend R4 tests (26 tests, local mock Supabase, no credentials needed)
cd EnviroShield_AI-unified\backend
npm test

# Optional LIVE Supabase sandbox verification (creates and deletes throwaway users)
node tests/r4-live.js

# Frontend tests, type check and build
cd ..\frontend
npm test
npx tsc --noEmit
npm run build
npx eslint src\routes\index.tsx src\routes\admin.tsx src\components\AdminScreen.tsx src\components\ProfileScreen.tsx src\components\SettingsScreen.tsx src\lib\api.ts src\lib\roles.ts src\lib\roles.test.ts src\lib\hooks.ts
```

`tests/r4-live.js` requires a working `backend/.env` and a sandbox/test
project. It cleans up its users and rows in a `finally` block.

## 11. Demo instructions

Start backend and frontend:

```powershell
cd EnviroShield_AI-unified\backend
npm start          # http://localhost:3001 (check /api/health)

cd ..\frontend
npm run dev        # http://localhost:8080
```

**Demo 1 — Citizen login:** sign in as a Citizen (database role `viewer`).
Show Home/Map/Alerts/Profile/Settings and Profile showing **CITIZEN**. The
Admin tab is absent. Open `http://localhost:8080/admin` → **403 — Admin access
required**. In DevTools or curl, call `/api/admin/users` with the citizen token →
`403 FORBIDDEN`.

**Demo 2 — Admin login:** sign out, sign in as an Admin (database role
`owner`). Open the **Admin** tab or `/admin`. Show the User roles list and the
Security audit log (contains Customer login/logout events with timestamps).

**Demo 3 — Rate limit:** with a Citizen token call `POST /api/sos` more than
10 times in a minute (or call `POST /api/auth/login-failed` more than 10 times):

```powershell
1..12 | ForEach-Object {
  Invoke-WebRequest -Uri http://localhost:3001/api/auth/login-failed `
    -Method Post -ContentType "application/json" -Body "{}" `
    -SkipHttpErrorCheck | Select-Object StatusCode, Content
}
(Invoke-WebRequest http://localhost:3001/api/health).Content
```

The first requests return 200; later ones return **429 RATE_LIMITED**, and
`/api/health` still returns 200.

**Demo 4 — Audit log:** as Admin, change another user between Citizen and
Admin in the Admin console (or activate Location sharing as a Citizen when GPS
is allowed). Open the audit log: show the user (email), action (`role.change`
or `location.share_enabled`), UTC timestamp, resource and SUCCESS status. Point
out that metadata has no coordinates or personal values.

**Demo 5 — Location privacy:** as Citizen A, allow location permission and turn
ON sharing in Profile → Location Privacy & Sharing. `/api/location/me` returns
Citizen A's own record. Attempt `GET /api/location/<Citizen B id>` with Citizen
A's token → **403 FORBIDDEN**, body contains no coordinates. An Admin token also
gets 403 for another user's precise location. With sharing ON, press SOS: the
SOS still works and creates an audited `sos.activate` record without
coordinates. Turn sharing OFF again.

To promote an existing account to Admin:

```sql
UPDATE public.profiles SET role = 'owner' WHERE email = 'admin@example.com';
```

## 12. Known limitations

- Supabase Auth stores the signed-in session in browser storage using the
  existing Supabase client behaviour (needed for PWA/Android session restore).
  No access tokens are added to custom storage, logs or the backend `.env`
  example.
- The Admin Console and location/SOS/profile audit calls need the local backend
  on port 3001. Without it, the dashboard, maps and local SOS sharing still work;
  Admin Console shows an unavailable message and location sharing stays OFF.
- Capacitor Android uses the same code and builds, but the backend URL must be
  reachable from the phone (`VITE_BACKEND_URL`) for server features; the APK was
  not device-tested in this change.
- Failed-login audit records are anonymous (no email or password), so they show
  as "Anonymous" in the Admin console. Per-account failed-login tracking would
  need an auth hook on Supabase.
- Precise coordinates were verified in a local browser context; browser
  geolocation permission is required to turn ON sharing in the UI.
