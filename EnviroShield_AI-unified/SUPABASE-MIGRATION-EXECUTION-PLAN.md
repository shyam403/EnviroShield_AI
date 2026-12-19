# Supabase Migration Execution Plan (APPROVAL GATE)

Date: 2026-12-19  
Target Project: `jbsshqcvyyzbiuzmxxzf` (`My Project`, region `ap-northeast-2`, PostgreSQL 17.12.0.002)  
Status: **WAITING FOR EXPLICIT USER APPROVAL — ZERO REMOTE WRITES PERFORMED**

> Do NOT apply any SQL to `jbsshqcvyyzbiuzmxxzf` until the project owner explicitly approves this exact plan.

## 1. Exact migrations to be applied (in order)

| Step | Migration file | Action | Status |
|---:|---|---|---|
| 1 | `supabase/migrations/20261219120000_flood_only_platform.sql` | Creates `classify_flood_risk`, `flood_telemetry`, `flood_predictions`, `create_flood_alert_for_telemetry`, `ingest_flood_telemetry`, `owner_set_flood_telemetry`; adds `sensor_devices.region` and `flood_alerts` traceability/dedup columns; retires legacy `ingest_telemetry`/`owner_set_telemetry` and `sensor_telemetry` client access; updates Realtime publication. | Local verified (`migration.test.js`) |
| 2 | `supabase/migrations/20261219150000_phase2_r1_r2_complete.sql` | Creates `weather_observations`, `earthquake_events`, `alert_zones` (seeds `EAST_GODAVARI_CORE` referencing existing `ENVIRO-001`), `alert_deliveries`; adds `alert_code`, `alert_params`, `hazard_type`, `zone_id` to `flood_alerts` and 30-day history indexes; replaces alert trigger for structured i18n codes; updates Realtime publication. | Local verified (`migration.test.js`) |
| 3 | `supabase/migrations/20261219180000_phase2_security_and_rls_hardening.sql` | Creates `verify_device_credentials` (no `secret_sha256` returned); revokes `assert_device` and `is_owner` from `PUBLIC`/`anon`; pins `SET search_path = ''` on device RPCs; tightens broad table grants; splits `FOR ALL` owner policies and wraps `auth.uid()`/`is_owner()`/`is_admin()` in `(SELECT ...)`; adds 2 missing FK indexes. | Local verified (`migration.test.js`) |

**Do NOT apply** pre-`20261219` local files (`20260903*`, `20260914*`, `20261202*`–`20261218*`) — those are already reflected on remote under split timestamps (except deprecated `20260914120000_forest_fire_telemetry.sql`, which is intentionally excluded).

## 2. Exact remote objects affected & existing-data impact

- **New tables (6)**: `flood_telemetry`, `flood_predictions`, `weather_observations`, `earthquake_events`, `alert_zones` (+1 seeded row `EAST_GODAVARI_CORE`), `alert_deliveries`.
- **Altered tables (2)**:
  - `sensor_devices` (1 existing row preserved untouched; adds `region` with default + `updated_by` index).
  - `flood_alerts` (3 existing rows preserved; adds nullable/defaulted columns; step 2 backfills `alert_code` on those 3 rows where `alert_code IS NULL`).
- **Locked legacy tables (no data modified/deleted)**:
  - `sensor_telemetry` (**9,301 rows** preserved; revoked from `anon`/`authenticated`, removed from Realtime).
  - `sensor_telemetry_backup_20261202` (**7,014 rows** preserved; revoked from `PUBLIC`/`anon`/`authenticated`).
- **Untouched data tables**: `profiles` (7), `hazard_zones` (6), `shelters` (10), `road_closures` (4), `device_credentials` (1), `simulation_commands` (39), `security_audit_logs` (1), `user_profiles` (1), `user_locations` (0), `user_location_history` (0), `sos_events` (0).
- **Zero destructive SQL**: no `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, or `DELETE FROM`.

## 3. Pre-migration backup / export verification

Before running Step 1 on `jbsshqcvyyzbiuzmxxzf`:
1. Confirm a Supabase backup/snapshot exists in **Dashboard → Database → Backups** (or run `pg_dump --schema-only` + `pg_dump --data-only` for `flood_alerts` and `sensor_devices` to an encrypted local backup outside the repo).
2. Record the pre-migration exact row counts (from `SUPABASE-RECONCILIATION-PLAN.md` Section 1) and confirm `ENVIRO-001` exists in both `sensor_devices` and `device_credentials`.
3. Optional but recommended: dry-run all 3 migrations in order on a throwaway staging project first.

## 4. Expected downtime

- **Minimal (< 2 seconds metadata locks)** for `ALTER TABLE` on `sensor_devices` (1 row) and `flood_alerts` (3 rows), and `CREATE POLICY` / `REVOKE` statements.
- Legacy `sensor_telemetry` client reads stop immediately after Step 1 (expected; current frontend already reads `flood_telemetry`).
- Restarting the Node backend is NOT required (it gracefully falls back when tables are absent and begins persisting automatically once tables exist).

## 5. Rollback strategy

- **Preferred**: restore the pre-migration Supabase snapshot.
- **Manual reverse order** (reference only — test before using):
  1. Undo `20261219180000` (drop added FK indexes, restore prior function definitions from `20261219120000` / `20261202150000`, drop `verify_device_credentials`).
  2. Undo `20261219150000` (remove `weather_observations`/`earthquake_events` from `supabase_realtime`, drop `alert_deliveries`, drop added columns on `flood_alerts`, drop `alert_zones`/`earthquake_events`/`weather_observations`, restore trigger from `20261219120000`).
  3. Undo `20261219120000` (drop trigger/function, remove `flood_telemetry`/`flood_predictions` from `supabase_realtime`, drop `flood_predictions`/`flood_telemetry`, drop added `flood_alerts` columns/indexes, restore `sensor_telemetry` grants only if rolling back application code).

## 6. Post-migration verification queries

```sql
-- 1. Confirm all 6 new Phase-2 tables exist with RLS enabled
SELECT tablename, rowsecurity
  FROM pg_tables
 WHERE schemaname = 'public'
   AND tablename IN (
     'flood_telemetry','flood_predictions','weather_observations',
     'earthquake_events','alert_zones','alert_deliveries'
   )
 ORDER BY tablename;

-- 2. Confirm preserved row counts on existing tables
SELECT 'sensor_devices' AS tbl, count(*) FROM public.sensor_devices
UNION ALL SELECT 'device_credentials', count(*) FROM public.device_credentials
UNION ALL SELECT 'sensor_telemetry', count(*) FROM public.sensor_telemetry
UNION ALL SELECT 'sensor_telemetry_backup_20261202', count(*) FROM public.sensor_telemetry_backup_20261202
UNION ALL SELECT 'flood_alerts', count(*) FROM public.flood_alerts
UNION ALL SELECT 'hazard_zones', count(*) FROM public.hazard_zones
UNION ALL SELECT 'shelters', count(*) FROM public.shelters
UNION ALL SELECT 'road_closures', count(*) FROM public.road_closures
UNION ALL SELECT 'alert_zones', count(*) FROM public.alert_zones;

-- 3. Confirm Realtime publication membership
SELECT tablename FROM pg_publication_tables
 WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
 ORDER BY tablename;

-- 4. Confirm hardened SECURITY DEFINER permissions (no anon on assert_device/verify_device_credentials/is_owner)
SELECT routine_name, grantee, privilege_type
  FROM information_schema.routine_privileges
 WHERE routine_schema = 'public'
   AND routine_name IN (
     'assert_device','verify_device_credentials','is_owner','is_admin',
     'ingest_flood_telemetry','owner_set_flood_telemetry',
     'ingest_telemetry','owner_set_telemetry','promote_owner'
   )
 ORDER BY routine_name, grantee;
```

Also re-run `GET http://127.0.0.1:3001/api/health` (`supabase.status` should change from `schema_incomplete` to `connected`) and `GET http://127.0.0.1:3001/api/environment/fusion?refresh=true` (`persistence.weather` should change from `FAILED` to `SAVED`).

## 7. Approval required

Please confirm explicitly if you want to proceed with:
1. Applying Steps 1 → 2 → 3 above to remote Supabase project `jbsshqcvyyzbiuzmxxzf` (after confirming a backup exists).
2. Enabling leaked-password protection in the Supabase Dashboard (manual step).
