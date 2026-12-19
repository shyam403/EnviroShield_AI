# 03 — Environment Configuration

Idi chala important file. **Never put real secret values in documentation, logs, Git or screenshots.** This file lists only variable names, purposes and where to get each value.

## 1. Environment files in the repo

| File | Committed? | Purpose |
| --- | --- | --- |
| `.env.example` (unified root) | Yes | Template for `backend/.env` |
| `backend/.env` | **No** (git-ignored) | Real backend config/secrets |
| `frontend/.env.example` | Yes | Template for `frontend/.env` |
| `frontend/.env` | **No** (git-ignored) | Public frontend config |
| `renode/.env.example` | Yes | Template for `renode/.env` |
| `renode/.env` | **No** (git-ignored) | Bridge config + device secret |
| `frontend/android/local.properties` | Local machine only | Android SDK path |

Root `.gitignore` ignores `.env` and `.env.*` (except `!.env.example`), `*.db`, `*.log`, `node_modules`, build output, `__pycache__`. Verified: only `.env.example`, `frontend/.env.example` and the new `renode/.env.example` are tracked.

Setup commands (from `EnviroShield_AI-unified/`):

```powershell
Copy-Item .\.env.example .\backend\.env
Copy-Item .\frontend\.env.example .\frontend\.env
Copy-Item .\renode\.env.example .\renode\.env
```

## 2. Backend variables (`backend/.env`)

| Variable | Required? | Default | Used by | Meaning / where to obtain |
| --- | --- | --- | --- | --- |
| `NODE_ENV` | Optional | development | `server.js` | Set `production` on Render/host. In production, telemetry uses Supabase only and Renode controls return 501. |
| `PORT` | Optional | `3001` | `server.js` | HTTP/WebSocket port. Hosts like Render provide it. |
| `SUPABASE_URL` | Required for cloud/R4 | — | `server.js`, `supabase-rest.js`, `auth.js` | Supabase project URL, e.g. `https://<project-ref>.supabase.co` (Supabase Dashboard → Project Settings → API). |
| `SUPABASE_PUBLISHABLE_KEY` | Required for auth verify | — | `server.js`, `supabase-rest.js` | Public key (`sb_publishable_...` or legacy anon JWT). Used to verify user tokens server-side. |
| `SUPABASE_SERVICE_ROLE_KEY` | Required for R4 private endpoints | — | `server.js`, `supabase-rest.js` | Secret server key. Needed for audit logs, role changes, private location/SOS/profile storage. Get from Supabase Dashboard → API keys (service_role / secret). **Server only.** |
| `SUPABASE_SECRET_KEY` | Optional alias | — | `server.js`, `supabase-rest.js`, `auth.js` paths | Accepted alias for the service/secret key. |
| `SUPABASE_ANON_KEY` | Optional alias | — | `server.js`, `supabase-rest.js` | Accepted alias for legacy anon key (used as publishable fallback in development). |
| `SUPABASE_SERVICE_ROLE_KEY` vs `SUPABASE_PUBLISHABLE_KEY` | — | — | — | If both are missing, telemetry falls back to SQLite locally; production telemetry returns 503. |
| `CORS_ORIGINS` | Recommended | dev defaults: `http://localhost:8080,http://127.0.0.1:8080,https://localhost,capacitor://localhost` | `server.js` | Comma-separated exact origins allowed to call the API and WebSocket. Wildcard `*` throws an error. In production set the real web origin(s), e.g. `https://your-app.example.com`. |
| `CORS_ORIGIN` | Optional alias | — | `server.js` | Single-value alias used only if `CORS_ORIGINS` is unset. |
| `SQLITE_DB_PATH` | Optional | `backend/local_store.db` | `server.js` | Alternative SQLite file path. |
| `RATE_LIMIT_GENERAL_MAX` | Optional | `300`/min | `rate-limit.js` | All `/api` routes except health. |
| `RATE_LIMIT_TELEMETRY_MAX` | Optional | `240`/min | `rate-limit.js` | `POST /api/telemetry`. |
| `RATE_LIMIT_AUTH_MAX` | Optional | `10`/window | `rate-limit.js` | `/api/auth/login`, `logout`, `login-failed`. |
| `RATE_LIMIT_AUTH_WINDOW_MS` | Optional | `60000` | `rate-limit.js` | Auth window in ms. |
| `RATE_LIMIT_SOS_MAX` | Optional | `10`/min | `rate-limit.js` | Per-account `POST /api/sos`. |
| `RATE_LIMIT_LOCATION_MAX` | Optional | `30`/min | `rate-limit.js` | Location endpoints. |
| `RATE_LIMIT_PROFILE_MAX` | Optional | `20`/min | `rate-limit.js` | Profile updates. |
| `RATE_LIMIT_ADMIN_MAX` | Optional | `60`/min | `rate-limit.js` | Admin user/role endpoints. |
| `RATE_LIMIT_AUDIT_MAX` | Optional | `30`/min | `rate-limit.js` | Audit-log endpoint. |
| `RATE_LIMIT_CONTROL_MAX` | Optional | `30`/min | `rate-limit.js` | Legacy simulation/control endpoints. |

Note: the backend loads `backend/.env` first, then `EnviroShield_AI-unified/.env` as a fallback. `dotenv` does not override variables already set by the host.

## 3. Frontend variables (`frontend/.env`)

| Variable | Required? | Default | Used by | Meaning |
| --- | --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | Required for cloud features | — | `src/integrations/supabase/client.ts`, `src/lib/supabase-config.ts` | Same Supabase project URL. Vite exposes only `VITE_*` to the browser. |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Required for cloud features | — | Same files | Public publishable/anon key. Safe to ship in a client; still never put a service key here. |
| `VITE_BACKEND_URL` | Optional | `http://localhost:3001` | `src/lib/api.ts` | Base URL of the R4 Express backend. Set to a LAN address or HTTPS URL for phone/production builds. |

Missing `VITE_SUPABASE_URL` / key: `isSupabaseConfigured` is false; the app warns and redirects to login. Missing `VITE_BACKEND_URL`: API calls use `http://localhost:3001`. Admin Console, location sharing, SOS server records and profile sync need a reachable backend.

**Important warning (manual action):** `frontend/public/login.html` contains a hardcoded copy of the public Supabase URL and publishable key and a hardcoded `SECURITY_API_URL = "http://localhost:3001"` for best-effort auth audit. If you change Supabase projects or deploy the backend elsewhere, update those three constants in `login.html` too (or serve it from a small template). No secret is present, but the values can become stale. Current values match `frontend/.env`.

**Never put these in `frontend/.env` or any `VITE_*` variable:** `SUPABASE_SERVICE_ROLE_KEY`, `DEVICE_INGEST_SECRET`, database passwords.

## 4. Renode bridge variables (`renode/.env`)

| Variable | Required? | Default | Meaning |
| --- | --- | --- | --- |
| `SUPABASE_URL` | Yes for upload | — | Supabase project URL. |
| `SUPABASE_PUBLISHABLE_KEY` | Yes for upload | — | Public key used for the `ingest_telemetry` RPC (`Authorization: Bearer` + `apikey`). |
| `DEVICE_ID` | Recommended | `ENVIRO-001` | Device id sent in RPC. |
| `DEVICE_SIMULATION` | Optional | `true` | Marks readings as simulation in the database. |
| `DEVICE_INGEST_SECRET` | Yes for upload | — | Secret whose SHA-256 hash is stored in `device_credentials.secret_sha256`. Generate with `scripts/setup-device-secret.cjs` and store only the hash in Supabase. **Never commit or print.** |
| `RENODE_HOST` | Optional | `127.0.0.1` | Renode UART socket host. |
| `RENODE_PORT` | Optional | `12345` | Renode UART TCP port. |
| `BRIDGE_COMMAND_PORT` | Optional | `3002` | Local command HTTP port. |
| `BRIDGE_SPOOL_PATH` | Optional | `renode/.bridge-spool.jsonl` | Retry spool file for failed uploads. |
| `BRIDGE_COMMAND_POLL_SECONDS` | Optional | `2` | Cloud command polling interval. |
| `BRIDGE_HTTP_TIMEOUT` | Optional | `10` | HTTP timeout seconds. |
| `BRIDGE_KEEPALIVE_SECONDS` | Optional | `30` | Re-upload interval for unchanged readings. |
| `TELEMETRY_BACKEND` | Optional | empty (disabled) | Legacy local backend mirror URL, e.g. `http://127.0.0.1:3001/api/telemetry`. |

## 5. Other environment references

- `frontend/src/integrations/supabase/client.server.ts` and `auth-middleware.ts` read server-only `process.env.SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_ANON_KEY` for TanStack server handlers. The normal SPA flow does not use them.
- `frontend/src/integrations/supabase/cron-auth.ts` reads `LOVABLE_CRON_SECRET` and `LOVABLE_CRON_SECRET_PREVIOUS`. These are Lovable-platform server variables and are not used by any current route in this app.
- `scripts/setup-device-secret.cjs` hardcodes the public Supabase project URL and publishable key to write local env files. It does not read env vars.

## 6. Supabase key types (simple explanation)

- **Publishable / anon key** (`sb_publishable_...` or legacy anon JWT): public key. Goes in the browser and the bridge. Security comes from RLS policies.
- **Service role / secret key**: full server access, bypasses RLS. Goes only in `backend/.env` (and Lovable server env if used). If it leaks, rotate it immediately in Supabase Dashboard.

Where to obtain: Supabase Dashboard → your project → **Project Settings → API** (URL, publishable key, secret/service key). Database migrations: Supabase Dashboard → SQL Editor, or Supabase CLI.

## 7. Local development minimum setup

1. `backend/.env`: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CORS_ORIGINS` (already includes `http://localhost:8080`).
2. `frontend/.env`: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, optional `VITE_BACKEND_URL=http://localhost:3001`.
3. `renode/.env` only if you use the Renode pipeline: URL, publishable key, `DEVICE_INGEST_SECRET`.
4. Apply all SQL files in `supabase/migrations/` in filename order on a fresh Supabase project.
5. Start: `cd backend && npm start`; `cd frontend && npm run dev`.

Never share screenshots or terminal output that show `.env` contents. This audit found no tracked `.env` files and no secret values in committed source; public publishable keys appear in `login.html` and `scripts/setup-device-secret.cjs` by design.
