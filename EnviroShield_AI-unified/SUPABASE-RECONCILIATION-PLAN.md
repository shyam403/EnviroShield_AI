# Supabase Reconciliation Plan (Local vs Remote)

Audit & verification date: 2026-12-19  
Project: `My Project` (`jbsshqcvyyzbiuzmxxzf`, region `ap-northeast-2`, PostgreSQL 17.12.0.002)  
Status: **PLAN READY — NO REMOTE MUTATION PERFORMED**

> This plan independently verifies and updates findings from `SUPABASE-REMOTE-LOCAL-COMPARISON.md` using live read-only PostgREST OpenAPI and `Prefer: count=exact` queries on `jbsshqcvyyzbiuzmxxzf` (zero writes, zero schema changes, zero secrets printed).

## 1. Critical corrections to the earlier comparison report

Live read-only verification on 2026-12-19 revealed that several row counts in `SUPABASE-REMOTE-LOCAL-COMPARISON.md` were stale estimates (likely `n_live_tup` or a non-service-role view), whereas actual exact counts are:

| Table | Earlier audit count | Verified live exact count | Impact |
|---|---:|---:|---|
| `public.sensor_devices` | 0 | **1** (`ENVIRO-001`, simulated, `20.314, 85.804`, updated `2026-12-05T09:16:25Z`) | **Seed blocker resolved!** `alert_zones` FK (`station_id = 'ENVIRO-001'`) and `owner_set_flood_telemetry` will succeed without overwriting the existing row. |
| `public.device_credentials` | 1 | **1** (`ENVIRO-001`, `simulation=true`, `is_active=true`, `last_ingest_at=2026-12-18T15:51:41Z`) | Existing device credential hash is active; do NOT rotate or overwrite. |
| `public.sensor_telemetry` | 287 | **9,301** | Legacy archive holds substantial history; MUST remain intact (read-only archive, zero `DROP`/`DELETE`/`TRUNCATE`). |
| `public.sensor_telemetry_backup_20261202` | 0 | **7,014** | Point-in-time backup has data; revoke `anon`/`authenticated` grants while keeping RLS enabled. |
| `public.hazard_zones` | 0 | **6** | Preserve all 6 rows. |
| `public.shelters` | 0 | **10** | Preserve all 10 rows. |
| `public.flood_alerts` | 0 | **3** | `20261219150000` backfills `alert_code` on these 3 existing rows; verify before/after snapshot. |
| `public.road_closures` | 0 | **4** | Preserve all 4 rows. |
| `public.simulation_commands` | 0 | **39** | Preserve all 39 rows. |
| `public.profiles` | 7 | **7** | Matches. |
| `public.security_audit_logs` | 1 | **1** | Matches. |
| `public.user_profiles` | 1 | **1** | Matches. |
| `public.user_locations` | 0 | **0** | Matches. |
| `public.user_location_history` | 0 | **0** | Matches. |
| `public.sos_events` | 0 | **0** | Matches. |

## 2. Live verified missing objects

### Missing tables (all confirmed HTTP 404 `PGRST205`)

1. `public.flood_telemetry` (required by frontend `cloud-telemetry.ts`, `SensorLocationManager.tsx`, `flood-intelligence.ts`, backend `server.js`, and Renode bridge `ingest_flood_telemetry`)
2. `public.flood_predictions` (required by backend `server.js` `/api/flood/predictions`)
3. `public.weather_observations` (required by backend `env-data.js`)
4. `public.earthquake_events` (required by backend `env-data.js`)
5. `public.alert_zones` (required by backend `server.js` and `create_flood_alert_for_telemetry()` trigger)
6. `public.alert_deliveries` (required by Phase-2 SLA/delivery tracking without raw GPS)

### Missing columns

- `public.sensor_devices`: missing `region` (`text NOT NULL DEFAULT 'Kakinada District / Godavari Basin (simulated)'`).
- `public.flood_alerts`: currently only 9 columns (`id, title, message, severity, area, water_level_m, source, issued_at, updated_at`); missing:
  - From `20261219120000`: `station_id`, `risk_level`, `trigger_type`, `trigger_telemetry_id`, `trigger_prediction_id`, `contributing_parameters`, `dedup_key`, `active`
  - From `20261219150000`: `alert_code`, `alert_params`, `hazard_type`, `zone_id`
- `public.sensor_telemetry`: lacks legacy fire columns from `20260914120000_forest_fire_telemetry.sql` — intentionally NOT applied because fire/pollution telemetry is deprecated in the flood-only Phase-2 architecture.

### Missing RPCs (confirmed HTTP 404 `PGRST202`)

- `public.classify_flood_risk(double precision)`
- `public.create_flood_alert_for_telemetry()` (trigger function)
- `public.ingest_flood_telemetry(...)` (called by `renode/serial_bridge.py`)
- `public.owner_set_flood_telemetry(...)` (called by `frontend/src/routes/index.tsx`)
- `public.verify_device_credentials(text, text)` (new minimal-privilege helper in `20261219180000` that never returns `secret_sha256`)

### Legacy RPCs still exposed on remote (confirmed present in OpenAPI)

- `public.assert_device(text, text)` — live probe `anon POST rpc/assert_device` returned **HTTP 403 `28000 device authentication failed`** (proves `anon` has `EXECUTE`!). Returns full `device_credentials%ROWTYPE` including `secret_sha256`.
- `public.is_owner()` — live probe `anon POST rpc/is_owner` returned **HTTP 200 `false`** (proves `PUBLIC`/`anon` has `EXECUTE`!).
- `public.ingest_telemetry(...)` — deprecated; revoked by `20261219120000`.
- `public.owner_set_telemetry(...)` — deprecated; revoked by `20261219120000`.

### Missing indexes

- `flood_alerts_dedup_key_uidx` (non-partial unique index for PostgREST `on_conflict=dedup_key`)
- `flood_alerts_station_issued_idx`, `flood_alerts_issued_at_desc_idx`, `flood_alerts_risk_issued_idx`, `flood_alerts_hazard_issued_idx`
- `flood_telemetry_*`, `flood_predictions_*`, `weather_observations_*`, `earthquake_events_*`, `alert_deliveries_user_time_idx`
- Unindexed FK fixes (new in `20261219180000`): `sensor_devices_updated_by_idx`, `simulation_commands_requested_by_idx`

### Missing Realtime publication entries

- `public.flood_telemetry`, `public.flood_predictions`, `public.weather_observations`, `public.earthquake_events` (note: `public.flood_alerts` is already published; `public.sensor_telemetry` is removed by `20261219120000`).

### Conflicting objects / drift

- **Migration history naming drift**: remote has 20 split migrations (`20261202144242`..`20261218124647`) vs 11 local pre-Phase-2 files (`20260903093240`..`20261218090000`). **Do NOT replay pre-`20261219` migrations on remote.**
- **Device coordinates drift**: local `20261205120000` seeded `20.3085, 85.7990`; remote `ENVIRO-001` is at `20.314, 85.804` (owner-edited on `2026-12-05`). `renode/.env.example` defaults to `16.9891, 82.2475` (East Godavari / Kakinada). Remote row MUST be preserved; do not overwrite.
- **UUID vs SQLite integer bug (fixed locally in `backend/server.js`)**: `evaluateFloodAlerts` and `savePredictionRows` previously passed SQLite integer `lastID` as `trigger_telemetry_id` to Supabase (`uuid` FK). Fixed with strict UUID guard and cloud UUID propagation.

## 3. Dependency order & required migration sequence

Existing migrations remain **unmodified**. Only the 3 forward additive migrations run on remote (in exact order, AFTER approval):

1. `supabase/migrations/20261219120000_flood_only_platform.sql`
   - Depends on: existing `public.sensor_devices(device_id)`, `public.flood_alerts(id)`, `public.is_owner()`, `public.device_credentials`, `public.assert_device()`, `auth.users` — **all verified present remotely.**
2. `supabase/migrations/20261219150000_phase2_r1_r2_complete.sql`
   - Depends on: `20261219120000` + existing `sensor_devices('ENVIRO-001')` — **verified present remotely (1 row).**
   - Note: backfills `alert_code` on the **3 existing `flood_alerts` rows** safely (`WHERE alert_code IS NULL AND hazard_type = 'flood'`).
3. `supabase/migrations/20261219180000_phase2_security_and_rls_hardening.sql` *(NEW)*
   - Depends on: `20261219120000` + `20261219150000`.
   - Locks down `assert_device`, introduces `verify_device_credentials` (never returns `secret_sha256`), pins `SET search_path = ''` on device-auth RPCs, revokes `is_owner` from `PUBLIC`/`anon`, tightens broad table grants, fixes all Auth RLS initplan warnings (`(SELECT auth.uid())`, `(SELECT public.is_owner())`, `(SELECT public.is_admin())`), removes multiple permissive `SELECT` policies by splitting `FOR ALL` into `FOR INSERT`/`FOR UPDATE`/`FOR DELETE`, and adds missing FK indexes.

## 4. Data-preservation strategy

- Zero `DROP TABLE`, zero `TRUNCATE`, zero `DELETE`, zero `DROP COLUMN` in any of the 3 migrations.
- Existing 9,301 `sensor_telemetry` rows and 7,014 `sensor_telemetry_backup_20261202` rows remain preserved as a locked read-only archive.
- Existing `ENVIRO-001` row in `sensor_devices` and `device_credentials` row remain untouched.
- Existing 3 `flood_alerts` rows keep all original columns; only nullable/defaulted Phase-2 columns are added and `alert_code` is populated.
- Before applying remotely, export/snapshot the database (Supabase Point-in-Time / `pg_dump` or dashboard backup) and export the 3 `flood_alerts` rows for verification.

## 5. Rollback strategy

Reverse-order manual rollback (or restore from pre-migration Supabase snapshot — preferred):
1. Revert `20261219180000` (see rollback comment block in the migration file).
2. Revert `20261219150000` (remove Realtime entries for `weather_observations`/`earthquake_events`, drop `alert_deliveries`, drop added columns on `flood_alerts`, drop `alert_zones`/`earthquake_events`/`weather_observations`, restore `20261219120000` trigger function).
3. Revert `20261219120000` (drop trigger/function, remove Realtime entries for `flood_telemetry`/`flood_predictions`, drop `flood_predictions`/`flood_telemetry`, drop added `flood_alerts` columns/indexes, restore prior `sensor_telemetry` / RPC grants only if reverting application code too).

## 6. Expected remote schema after remediation

- All 15 existing tables preserved (with exact row counts intact) + 6 new Phase-2 tables = **21 public tables**, ALL with RLS enabled.
- Zero `anon` privileges on private, audit, credential, or Phase-2 tables.
- `assert_device` and `verify_device_credentials`: `service_role` only (`anon` receives HTTP 401 `42501`).
- `is_owner` and `is_admin`: `authenticated` and `service_role` only (`anon` receives HTTP 401 `42501`).
- `ingest_flood_telemetry` and `owner_set_flood_telemetry`: active with `SET search_path = ''` and `verify_device_credentials`.
- `supabase_realtime`: `flood_telemetry`, `flood_predictions`, `flood_alerts`, `weather_observations`, `earthquake_events`, `hazard_zones`, `road_closures`, `shelters`, `sensor_devices` (`sensor_telemetry` removed).
- Zero Auth RLS initplan warnings and zero multiple-permissive-SELECT warnings on all covered tables.
