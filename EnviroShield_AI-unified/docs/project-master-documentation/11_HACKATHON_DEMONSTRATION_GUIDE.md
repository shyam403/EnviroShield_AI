# 11 — Hackathon Demonstration Guide

Simple 5–8 minute flow. Say clearly that all sensor readings are **CLOUD SIMULATION** or **RENODE SIMULATION**, not physical sensors.

## Before the demo (checklist)

1. `cd backend && npm start` → check `http://127.0.0.1:3001/api/health` shows `supabase: connected`.
2. `cd frontend && npm run dev` → open `http://localhost:8080`.
3. Keep two accounts ready:
   - **Citizen** (`profiles.role = 'viewer'`)
   - **Admin** (`profiles.role = 'owner'`)
4. Optional: run Renode + bridge if you want to show `RENODE SIMULATION`.
5. Keep **Offline map** ready as fallback if venue Wi-Fi blocks OSM tiles.
6. Do not show `.env` files or terminal secrets on screen.

## Workflow and demo steps

### 1. Login and authentication (1 min)

- Open `http://localhost:8080` → redirected to `/login.html`.
- Sign in as **Citizen**.
- Show: redirects to dashboard, session survives reload.
- Point out: Supabase Auth is the real provider; no shared demo account.

**Expected:** Home shows readings/phase; no error alert.

### 2. Citizen view (read-only) (1 min)

- Show **Home** (sensor cards, risk banner), **Map**, **Alerts**, **Profile**, **Settings**.
- Profile shows **CITIZEN** role label.
- **Admin tab is absent.**
- Open `http://localhost:8080/admin` directly → **403 — Admin access required**.
- Optional DevTools/curl: `GET /api/admin/users` with Citizen token → HTTP **403 FORBIDDEN**.

**Expected:** Citizen cannot see or call Admin features; backend enforces.

### 3. Admin view (1 min)

- Sign out → sign in as **Admin**.
- Employee note: Admin tab appears at the bottom; Settings → Developer Options appears.
- Open **Admin → Admin Console** (`/admin`):
  - User roles list with Citizen/Admin badges; own role select is disabled.
  - Security audit log table with User, Action, Resource, Status, UTC time.
  - Filters: action (`role.change`) and status; pagination.
- Change another user Citizen → Admin, then Admin → Citizen.
- Refresh audit log: two `role.change` rows with **success** and no coordinates/passwords.

**Expected:** Role changes work and are audited; self-change disabled and backend returns 403.

### 4. Cloud simulation (Admin) (1 min)

- Admin → **Settings → Developer Options** → enable **Sensor Control**.
- Go to **Home → Sensor Control**:
  - Water distance `6` (CRITICAL), seismic `30` (HIGH), air `45` (HIGH), water quality `50` (HIGH).
  - Preview labels update using shared thresholds.
  - Press **Save**.
- Show reading labelled **CLOUD SIMULATION**; risk becomes CRITICAL.
- If Renode is running, mention readings are held for 2 minutes while cloud simulation is fresh.

**Expected:** Saved row appears; both accounts update via Supabase Realtime.

**Audit check:** Owner-only RPC `owner_set_telemetry` re-checks role in database; a Citizen cannot write telemetry.

### 5. Map: offline + street map (1–2 min)

- **Map** tab → default **Offline map**:
  - Show hazard zones, places, closures, sensor markers, legend, layers, safe-route search.
  - Tap a shelter → **Find safe route** → show safest route score/distance.
  - Optional: tap crosshair → set manual position on map.
- Switch to **Street map (OSM)** (needs internet):
  - Show Leaflet + OpenStreetMap tiles and attribution.
  - Open a sensor marker popup → readings + demonstration note + **Open details panel**.
  - Press **Fit map to all markers**.
- Switch back to **Offline map** to show no-internet capability.

**Expected:** Offline map always works; street map shows tiles or a clear Retry message.

### 6. Location privacy demonstration (1 min)

- As **Citizen A**, go to **Profile → Location Privacy & Sharing**.
- If location permission is allowed and a fix exists: toggle ON → show "Sharing is ON"; `GET /api/location/me` returns own record.
- Toggle OFF → "Sharing is OFF"; `DELETE /api/location/me/share`.
- If permission is denied: show clear message and toggle stays OFF (no fake location).
- Show `GET /api/location/<other user id>` with any token → **403 FORBIDDEN**, no coordinates in response.
- Admin token also gets 403 for another user's coordinates.
- Press **SOS** in Profile: device share/clipboard works; when online the server records SOS and audit has `sos.activate` with `has_fix` only.

**Expected:** Explicit opt-in, own-row-only access, no coordinates in audit logs.

### 7. Database and audit demonstration (1 min)

- Supabase Dashboard → Table Editor:
  - `profiles`: role values `owner`/`viewer`.
  - `sensor_telemetry`: latest rows with `source` (`cloud-simulation` / `renode-simulation`) and `simulation=true`.
  - `sensor_devices`: owner-entered coordinates (or empty).
  - `security_audit_logs`: rows for login/logout/role change/location/SOS/profile.
- Point out RLS: clients have no write grants on audit/private tables; `profiles` write revoked.
- Admin Console already shows the same audit trail.

**Expected:** Data matches UI; audit rows contain no passwords/tokens/precise coordinates.

### 8. Error handling demonstration (30 sec)

- Stop the backend (Ctrl+C) and open Admin Console → shows "Admin console unavailable" / backend unreachable, not a crash.
- Optional: call `POST /api/auth/login-failed` 11 times → first 10 return 200, later return **429 RATE_LIMITED**; `/api/health` still 200.
- Try profile update with `{ "role": "admin" }` → **403 ROLE_CHANGE_FORBIDDEN**.

**Expected:** Clear JSON errors, rate limits, no secret leakage.

### 9. Optional Renode / firmware mention

- Show `firmware/src/main.c`, `renode/enviroshield.resc`, `renode/serial_bridge.py` and explain: firmware prints JSON over UART → bridge validates → Supabase RPC `ingest_telemetry` → dashboard labels **RENODE SIMULATION**.
- Only claim live Renode ingestion if the pipeline was actually verified in that session.
- Mention `shared/risk_thresholds.json` as the one threshold source for firmware, backend, frontend and SQL.

## Key talking points for judges

- **Honest data**: no physical sensors yet; UI labels simulation source.
- **One threshold source**: generated header/JS/TS + SQL mirror cannot drift.
- **Defense in depth**: UI hides + backend checks + database RLS.
- **Location privacy**: GPS in memory only, explicit sharing, own-row-only reads, no coordinates in audit.
- **Offline-first**: bundled SVG map, cached dataset, PWA precache.
- **Optional hardware path**: real Zephyr firmware simulated in Renode, idempotent device-authenticated ingestion.

## What to say if something is not working at the venue

- If OSM tiles are blocked: use **Offline map**; street map is optional internet content.
- If backend is not running: dashboard/maps/alerts still work; R4 Admin/location/SOS records need the backend.
- If GPS permission is denied: use the map's manual pin for routing; do not claim location sharing is ON.
- If Supabase is unreachable: cloud login/data fail; show the clear network message and offline cached map.
