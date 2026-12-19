# 07 — Security and RBAC

This page explains how EnviroShield AI authenticates users, enforces roles and protects location data.

## 1. Authentication

- **Provider**: Supabase Auth (email/password). There is no shared demo account in current code.
- **Login page**: `frontend/public/login.html` calls Supabase `/auth/v1/token?grant_type=password` (sign-in) or `/auth/v1/signup` (account creation). On success it stores the real session in `localStorage` under `sb-<project-ref>-auth-token` and redirects to `/`.
- **Session check in app**: `routes/index.tsx` and `routes/admin.tsx` subscribe to `supabase.auth.getSession()` and `onAuthStateChange`. No session → redirect to `/login.html`.
- **Backend verification** (`backend/auth.js`): every protected request needs `Authorization: Bearer <supabase-access-token>`:
  1. Extract Bearer token (missing → 401, malformed → 401).
  2. Decode JWT payload and check `exp` (`401 TOKEN_EXPIRED`) and `nbf` (future beyond 5 s → 401).
  3. Ask Supabase Auth `GET /auth/v1/user` to verify signature/revocation; 401/403 → `401 INVALID_TOKEN`.
  4. Check returned user id matches `sub` and is a UUID.
  5. Read role from `public.profiles` in the database — never from the client or token claims.

## 2. Role model

| R4 UI/API name | Database `profiles.role` | Summary |
| --- | --- | --- |
| Admin | `owner` | Citizen permissions + Admin Console, role management, audit logs, cloud simulation, sensor locations, local control endpoints |
| Citizen | `viewer` | Read alerts/maps/risk/telemetry, own profile, own private location, own SOS |

- Unknown or missing DB role → Citizen (least privilege).
- `mapRoleToAppRole` / `mapAppRoleToDbRole` live in `backend/auth.js`; `frontend/src/lib/roles.ts` mirrors the mapping for display only.
- Role changes:
  - Through the R4 backend `PATCH /api/admin/users/:id/role` (Admin only, cannot change own role, audited).
  - Or administratively in SQL / service-role `promote_owner`.
  - Clients have only `SELECT` on `profiles`; INSERT/UPDATE/DELETE grants are revoked from `anon` and `authenticated`.

## 3. Authorization layers (defense in depth)

1. **UI convenience**: Admin tab and Developer Options render only for `role === "owner"`. This is not security.
2. **Backend middleware**: `authenticateUser` + `requireAdmin` return 401/403. Wrong role triggers a best-effort `auth.access_denied` audit row.
3. **Database RLS and grants**: even if a client bypasses the app, Supabase rejects unauthorized reads/writes.
   - `sensor_devices`: signed-in read; owner write via `is_owner()`.
   - Hazard tables: signed-in read; owner write.
   - `sensor_telemetry`: signed-in read; no client writes.
   - `user_locations`, `user_location_history`, `sos_events`, `user_profiles`: own-row SELECT only; writes only via backend service key.
   - `security_audit_logs`: Admin SELECT via `is_admin()`; no client writes.
   - `profiles`: SELECT own or Admin; no client writes.
   - `device_credentials`: no client access.
4. **Unexposed service key**: `SUPABASE_SERVICE_ROLE_KEY` exists only in `backend/.env`. Never in frontend `VITE_*` vars or commits.

## 4. Protected endpoint matrix

| Endpoint | Required role | Notes |
| --- | --- | --- |
| `GET /api/health` | Public | Health only |
| `GET /api/sensors`, `GET /api/alerts`, `GET /api/telemetry/latest`, `GET /api/telemetry/history` | Public | Read-only public telemetry/alerts |
| `POST /api/telemetry` | Public, validated, rate-limited | Bridge ingestion path |
| `GET /api/me` | Any signed-in | Own account and canonical role |
| `GET/PATCH /api/profile/me` | Any signed-in | Allowed personal fields only; `role`/`is_admin` etc → 403 |
| `GET /api/location/me`, `PUT /api/location/me`, `DELETE /api/location/me/share` | Any signed-in (own row) | Validated coordinates |
| `GET /api/location/:userId` | Own user id only | Other id → 403 for everyone, including Admins |
| `POST /api/sos`, `GET /api/sos/me` | Any signed-in | Own SOS rows |
| `POST /api/auth/login`, `/api/auth/logout` | Signed-in | Audit events |
| `POST /api/auth/login-failed` | Public, rate-limited | Anonymous failure audit; no email/password |
| `GET /api/admin/users` | Admin | 403 for Citizen |
| `PATCH /api/admin/users/:id/role` | Admin | Self change → 403; role must be `citizen`/`admin`; audited |
| `GET /api/admin/audit-logs` | Admin | Filters and pagination validated |
| `POST /api/sensors/manual`, `/api/sensors/mode`, `/api/control` | Admin | 501 in production; local simulation only |

## 5. Location privacy

- Device GPS (`useDeviceLocation`) stays in React memory only. No `localStorage` GPS cache.
- Sharing is explicit and OFF by default in Profile → Location Privacy & Sharing.
- Turning ON requires an in-memory position fix and sends it to `PUT /api/location/me`; turning OFF calls `DELETE /api/location/me/share`.
- `user_locations` stores one row per account. `user_location_history` is filled by a trigger only when coordinates change.
- Only the owner of the row can read it (RLS + backend check). Admins do not get citizen coordinates by default.
- Coordinates are never written to audit metadata (key filter drops lat/long/coord/gps/position keys) and never returned for other users.
- SOS optionally records coordinates in `sos_events`; the audit row stores only `has_fix`.

## 6. Input validation and abuse controls

- Zod strict schemas reject unknown fields, out-of-range coordinates, invalid IDs, invalid roles and invalid query params.
- Request JSON limit 64 kB; malformed JSON → 400; too large → 413.
- Privilege fields on profile update are explicitly rejected with 403, not silently ignored.
- Rate limits (`express-rate-limit`) on all `/api` routes, with tighter limits on auth, SOS, location, profile, admin, audit, control and telemetry. `trust proxy` is false, so spoofed `X-Forwarded-For` does not bypass limits. Health checks are skipped.
- Security headers: `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; `x-powered-by` disabled.
- CORS allow-list only explicit origins; wildcard `*` is rejected.
- Central error handler never exposes stack traces, SQL errors, tokens or coordinates; 5xx logs only a short safe code.

## 7. Audit trail

- Table `security_audit_logs`; written only by backend service key.
- Recorded actions: `auth.login`, `auth.login_failed`, `auth.logout`, `auth.access_denied`, `location.update`, `location.share_enabled`, `location.share_disabled`, `location.access_denied`, `sos.activate`, `profile.update`, `role.change`, `admin.users.view`, `admin.audit_logs.view`.
- Metadata sanitizer drops password/token/secret/key/coordinate/GPS keys and truncates strings to 200 chars.
- Critical writes (location, SOS, profile, role change) await `writeAudit` and fail with `503 AUDIT_UNAVAILABLE` if audit storage is down. Non-critical events (login/logout/denied) use best-effort audit and never break the request.
- Admin Console at `/admin` and Admin tab lists logs with User, Action, Resource, Status, UTC time, action/status filters and pagination.

## 8. Security limitations and good practices

- The local Express backend is HTTP on port 3001; for production put it behind HTTPS and set explicit `CORS_ORIGINS`.
- `POST /api/telemetry` is open to the bridge workflow (validated/rate-limited); protect it at the proxy/network layer or add bridge authentication before public exposure.
- `login.html` has hardcoded public Supabase config and backend URL. Update them on project/host changes. It contains no secrets.
- Website login is required for cloud data; offline cached hazard data remains on the device by design.
- Failed-login audit entries are anonymous (no email/password stored).
- Real browser GPS permission was denied in the audit preview environment, so the sharing ON flow with a real fix is not verified end to end.
- Android APK must be rebuilt and synced after frontend changes and tested on a real device.
