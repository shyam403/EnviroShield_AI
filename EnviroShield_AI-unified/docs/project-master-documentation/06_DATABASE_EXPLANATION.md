# 06 — Database Explanation

The project uses **two databases for different jobs**:

1. **Supabase PostgreSQL** — primary cloud database for auth, telemetry, sensor registry, hazard data, roles and R4 security tables. The app talks to it directly with the publishable key + user session (RLS enforced). The backend uses the service key for R4 private tables.
2. **SQLite (`backend/local_store.db`)** — local-only telemetry and alert storage for the optional Express backend. Used in development; production telemetry requires Supabase.

Do not migrate one into the other; they serve different paths.

## 1. Supabase migrations (apply in filename order)

| Migration | What it adds |
| --- | --- |
| `20260903093240_sensor_telemetry.sql` | Initial `sensor_telemetry` table. |
| `20260903093241_99b2088a-...sql` | Initial follow-up policies/seed from the hosted project. |
| `20260914120000_forest_fire_telemetry.sql` | Forest-fire telemetry table/helpers (not wired into current main dashboard). |
| `20261202150000_cloud_sync_telemetry_auth_realtime.sql` | Backup table `sensor_telemetry_backup_20261202`; telemetry provenance columns (`ingest_key`, `source`, `simulation`, `recorded_at`); unique ingest index; `profiles` table + `handle_new_user` trigger + `is_owner()` + `promote_owner`; hazard tables (`hazard_zones`, `shelters`, `flood_alerts`, `road_closures`) + RLS + seed if empty; `device_credentials`; `assert_device`, `ingest_telemetry`; `simulation_commands` + claim/finish functions; telemetry RLS (signed-in read only); realtime publication. |
| `20261203090000_owner_cloud_simulation.sql` | Canonical `classify_sensor_reading`; updated `ingest_telemetry`; owner-only `owner_set_telemetry`; re-asserts telemetry write revokes. |
| `20261203160000_cloud_simulation_precedence.sql` | Updates `ingest_telemetry` to suppress device rows for 2 minutes after a fresh owner cloud simulation row; returns `accepted:false` with hold details. |
| `20261204090000_sensor_device_locations.sql` | `sensor_devices` registry table with format/range/pair constraints; `touch_sensor_device` trigger; RLS: signed-in read, owner insert/update/delete; realtime publication; no seed data. |
| `20261205090000_security_harden_owner_promotion.sql` | Revokes `promote_owner` from public/anon/authenticated (service_role only); revokes `handle_new_user` client execute; repairs demo account role if applicable. |
| `20261205120000_sensor_device_types.sql` | Adds `device_type` (`simulated`/`physical`, default `simulated`) and `is_demo_location` columns + constraints. |
| `20261210090000_harden_backup_table_rls.sql` | Enables/hardens RLS on the telemetry backup table. |
| `20261218090000_r4_rbac_location_privacy_audit.sql` | R4: `is_admin()`, profile write revokes, `security_audit_logs`, `user_locations`, `user_location_history` + triggers, `sos_events`, `user_profiles`, RLS on all. |

Apply on a fresh project with `supabase db push` or paste each file in the Supabase SQL Editor in filename order. All are additive/idempotent; none should be run as destructive resets.

## 2. Main tables and relationships

```text
auth.users (Supabase Auth)
  ├── 1:1 profiles (id = auth.users.id; role owner|viewer; email)
  ├── 1:1 user_profiles (permitted personal fields)
  ├── 1:1 user_locations (private current location)
  │        └── trigger → 1:N user_location_history
  ├── 1:N sos_events
  └── 1:N security_audit_logs (user_id nullable)

sensor_telemetry.device_id  ──►  sensor_devices.device_id (metadata/location)
device_credentials.device_id ──►  device auth for ingest_telemetry

hazard_zones, shelters, flood_alerts, road_closures  (shared hazard data)
simulation_commands (owner-created command queue for the bridge)
```

### Table details

| Table | Key columns | Access |
| --- | --- | --- |
| `sensor_telemetry` | `device_id`, `water_distance_cm`, `flood_risk`, `earthquake_level`, `earthquake_risk`, `air_quality`, `air_risk`, `water_quality`, `water_risk`, `mode`, `created_at`, `ingest_key`, `source`, `simulation`, `recorded_at` | Signed-in SELECT only. No client writes. Writes via RPC functions / service role. |
| `profiles` | `id` (PK/FK auth.users), `email`, `role` CHECK `owner|viewer`, `created_at` | RLS: read own row or Admin reads all. Clients have SELECT only; write grants revoked. Role changes via backend service key or SQL admin promotion. |
| `sensor_devices` | `device_id` PK, `display_name`, `latitude`, `longitude`, `location_description`, `is_active`, `device_type`, `is_demo_location`, `last_location_at`, `updated_by`, timestamps | Signed-in SELECT; owner-only INSERT/UPDATE/DELETE via `is_owner()`. Trigger stamps `updated_by`, `updated_at`, `last_location_at`. |
| `device_credentials` | `device_id` PK, `secret_sha256`, `label`, `simulation`, `is_active`, `last_ingest_at` | No anon/authenticated access; service role only. |
| `hazard_zones`, `shelters`, `flood_alerts`, `road_closures` | hazard data (polygons, places, alerts, closures) | Signed-in SELECT; owner write via `is_owner()`. |
| `simulation_commands` | `action`, `payload`, `status`, `requested_by` | Owner SELECT/INSERT; bridge claims/finishes via device-secret RPCs. |
| `security_audit_logs` | `id`, `user_id`, `action`, `resource_type`, `resource_id`, `status` (success/failure/denied), `metadata` jsonb, `created_at` | RLS: Admin SELECT via `is_admin()`. No client INSERT/UPDATE/DELETE grants. Written by backend service key. |
| `user_locations` | `id`, `user_id` UNIQUE, `latitude`, `longitude`, `accuracy_m`, `label`, `is_shared`, `source`, timestamps | RLS: own SELECT. Writes service-role only. Trigger updates `updated_at` and records history on coordinate change. |
| `user_location_history` | `id`, `user_id`, `latitude`, `longitude`, `accuracy_m`, `source`, `recorded_at` | RLS: own SELECT only. Filled by trigger. |
| `sos_events` | `id`, `user_id`, nullable coordinate pair (both or neither), `accuracy_m`, `note`, `status`, `created_at` | RLS: own SELECT only. Backend writes. |
| `user_profiles` | `user_id` PK, `full_name`, `phone`, `blood_group`, `emergency_name`, `emergency_phone`, timestamps | RLS: own SELECT only. Backend writes. No role/email column. |
| `sensor_telemetry_backup_20261202` | snapshot copy of old telemetry | Hardened RLS; admin/service access only. |

## 3. Key database functions

| Function | Purpose |
| --- | --- |
| `handle_new_user()` | After insert on `auth.users`, creates a `profiles` row with role `viewer`. Client execute revoked. |
| `is_owner()` | True when `auth.uid()` has `profiles.role = 'owner'`. Used by RLS policies and RPCs. |
| `is_admin()` | R4 alias that returns `is_owner()`. Used by audit-log read policy. |
| `promote_owner(p_email)` | Service-role-only promotion to owner. Not callable by app clients. |
| `classify_sensor_reading(sensor, value)` | Canonical SQL classifier mirroring `shared/risk_thresholds.json`. |
| `assert_device(device_id, secret)` | Validates device secret length, hashes with SHA-256, checks active credential row. |
| `ingest_telemetry(...)` | Authenticates device, validates ranges/timestamps, classifies values, suppresses during fresh owner cloud simulation (2 min), inserts row idempotently by `(device_id, ingest_key)`, updates `last_ingest_at`. Granted to anon/authenticated because the device secret is the auth factor. |
| `owner_set_telemetry(...)` | Requires `auth.uid()` and `is_owner()`, validates ranges, inserts a `cloud-simulation` row for `ENVIRO-001`. |
| `claim_simulation_command(device_id, secret)` | Bridge claims oldest pending command with device secret. |
| `finish_simulation_command(...)` | Bridge marks command done/failed. |
| `touch_sensor_device()` | Trigger: stamps `updated_by` from `auth.uid()`, `updated_at`, `last_location_at`. |
| `touch_user_location()` | Trigger: sets `updated_at = now()`. |
| `record_user_location_history()` | Trigger: inserts into history when inserted or coordinates change. |

## 4. How data flows to the UI

1. **Login**: `login.html` → Supabase Auth → session JWT saved locally.
2. **Role**: frontend selects own `profiles.role` (RLS allows own row). Backend `/api/me` verifies token and reads role from DB.
3. **Telemetry**: frontend selects newest `sensor_telemetry` row + fleet snapshot, then receives INSERTs via Realtime. It computes risk from numeric values using generated thresholds.
4. **Hazard data**: `syncDataset` selects zones/alerts/closures/shelters and caches them.
5. **Sensor locations**: signed-in users select `sensor_devices`; Owner writes coords (RLS checked); map plots only active devices with published in-bounds coordinates.
6. **Cloud simulation**: Owner saves → `owner_set_telemetry` RPC → new row → Realtime pushes to everyone.
7. **Renode simulation**: firmware JSON → bridge validates → `ingest_telemetry` RPC → row with `source='renode-simulation'`.
8. **R4 private data**: frontend sends token to Express → Express validates and uses service key to write `user_locations`, `sos_events`, `user_profiles`, `security_audit_logs` and `profiles` role changes.

## 5. SQLite schema (`backend/server.js`)

- `telemetry`: `id`, `device_id`, `water_distance_cm`, `flood_risk`, `earthquake_level`, `earthquake_risk`, `air_quality`, `air_risk`, `water_quality`, `water_risk`, `mode`, `received_at`, `synced`.
- `alerts`: `id`, `severity`, `title`, `message`, `source`, `issued_at`, `synced`.

The tables are created with `CREATE TABLE IF NOT EXISTS` at startup. No destructive operations are run. `local_store.db` is git-ignored.

## 6. Error handling in database code

- Supabase REST failures in R4 routes map to `503 STORAGE_UNAVAILABLE` with generic messages; raw Supabase messages are not returned to clients.
- Missing service key maps to `503 SECURE_STORAGE_NOT_CONFIGURED`.
- SQLite errors log a safe message and return `500 STORAGE_UNAVAILABLE` or a route-specific 500.
- Validation errors return 400 before any write.
