# Supabase Schema Audit

Audit date: 2026-12-19  
Project: `jbsshqcvyyzbiuzmxxzf` (`My Project`)  
Region: `ap-northeast-2`  
Database: PostgreSQL 17.12.0.002  
Scope: read-only catalog inspection only. No SQL mutation, migration application, data change, policy change, or Realtime publication change was performed.

## Audit evidence

The following read-only operations were used:

- Supabase connector `list_tables(project_id, schemas=["public"], verbose=true)`
- Supabase connector `list_migrations(project_id)`
- Read-only `SELECT` queries against `information_schema.columns`, `pg_policies`, `pg_constraint`, `pg_index`, `information_schema.triggers`, and `pg_publication_tables`

The live catalog was compared with the 13 local SQL files in `supabase/migrations/`.

## Executive conclusion

The live project has the earlier telemetry, auth, RBAC, location, SOS, audit, and map tables. It does **not** contain the Phase-2 flood-only or R1/R2 tables required by the two pending migrations:

- `public.flood_telemetry`
- `public.flood_predictions`
- `public.weather_observations`
- `public.earthquake_events`
- `public.alert_zones`
- `public.alert_deliveries`

The live `public.flood_alerts` table still has only its original 9 columns. It lacks every Phase-2 traceability, deduplication, i18n, and zone column. `public.sensor_devices` also lacks the `region` column that `20261219120000_flood_only_platform.sql` adds.

The live migration history is not a direct match for the local migration filenames. The live project has 20 applied migration records, but the two Phase-2 migrations are absent. Earlier live migration versions also use different timestamps/names than the local files. Do not blindly replay every local migration on the live project without a staging diff.

## Existing public tables

| Table | Rows observed | RLS | Important current shape |
|---|---:|---|---|
| `sensor_telemetry` | 287 | enabled | Legacy telemetry with `id`, `device_id`, `water_distance_cm`, `flood_risk`, `earthquake_level`, `air_quality`, `air_risk`, `water_quality`, `water_risk`, `created_at`, `mode`, `ingest_key`, `source`, `simulation`, `recorded_at`, `earthquake_risk` |
| `sensor_telemetry_backup_20261202` | 0 | enabled, no policies | Point-in-time copy; service-role-only by RLS |
| `profiles` | 7 | enabled | `id` FK to `auth.users`, `email`, `role` check (`owner`/`viewer`), `created_at` |
| `hazard_zones` | 0 | enabled | Original hazard polygon table |
| `shelters` | 0 | enabled | Original shelter table |
| `flood_alerts` | 0 | enabled | Original 9-column table only: `id`, `title`, `message`, `severity`, `area`, `water_level_m`, `source`, `issued_at`, `updated_at` |
| `road_closures` | 0 | enabled | Original road closure table |
| `device_credentials` | 1 | enabled, no policies | Device secret hash and active state; service-role-only by RLS |
| `simulation_commands` | 0 | enabled | Owner command queue |
| `sensor_devices` | 0 | enabled | Registry with `device_id`, display name, coordinates, active state, `updated_by`, `device_type`, `is_demo_location`; `region` is absent |
| `security_audit_logs` | 1 | enabled | R4 audit table |
| `user_locations` | 0 | enabled | Private current location |
| `user_location_history` | 0 | enabled | Protected location history |
| `sos_events` | 0 | enabled | SOS events with coordinates |
| `user_profiles` | 1 | enabled | Permitted self-service profile fields |

No other public tables were returned by the live `list_tables` catalog call.

## Missing Phase-2 tables

The following tables are absent from the live catalog:

| Missing table | Required by |
|---|---|
| `public.flood_telemetry` | `20261219120000_flood_only_platform.sql` |
| `public.flood_predictions` | `20261219120000_flood_only_platform.sql` |
| `public.weather_observations` | `20261219150000_phase2_r1_r2_complete.sql` |
| `public.earthquake_events` | `20261219150000_phase2_r1_r2_complete.sql` |
| `public.alert_zones` | `20261219150000_phase2_r1_r2_complete.sql` |
| `public.alert_deliveries` | `20261219150000_phase2_r1_r2_complete.sql` |

## Missing columns and indexes

### `public.sensor_devices`

Missing:

- `region text NOT NULL DEFAULT 'Kakinada District / Godavari Basin (simulated)'`

The migration `20261219120000` adds this column. The existing `sensor_devices` constraints and columns otherwise match the earlier location/device-type migrations, including:

- `device_id` format check
- display-name length
- coordinate range and coordinate-pair checks
- `updated_by` FK to `auth.users`
- `device_type` check (`simulated`/`physical`)
- `is_demo_location` consistency check

### `public.flood_alerts`

The existing table lacks all columns added by the pending migrations:

- `station_id`
- `risk_level`
- `trigger_type`
- `trigger_telemetry_id`
- `trigger_prediction_id`
- `contributing_parameters`
- `dedup_key`
- `active`
- `alert_code`
- `alert_params`
- `hazard_type`
- `zone_id`

The existing table already has the original `severity` check and `id` primary key. It has `flood_alerts_issued_at_idx`, while the pending Phase-2 migration would create the additional `flood_alerts_issued_at_desc_idx`.

### Missing phase-2 indexes

The live catalog does not contain:

- `flood_alerts_dedup_key_uidx`
- `flood_alerts_station_issued_idx`
- `flood_alerts_issued_at_desc_idx`
- `flood_alerts_risk_issued_idx`
- `flood_alerts_hazard_issued_idx`

The migration uses a non-partial unique index on `dedup_key`, intentionally allowing multiple `NULL` values for legacy rows.

## Conflicting columns or constraints

No incompatible existing column or constraint was found for the pending migrations.

Important compatibility observations:

- `public.sensor_devices.device_id` is the expected primary key and is referenced by the pending flood tables.
- `public.flood_alerts.id` is the expected UUID primary key for the pending alert delivery foreign key.
- `public.flood_alerts.severity` already has the expected `info`/`watch`/`warning`/`severe` values.
- `public.sensor_telemetry` already has `ingest_key`, `source`, `simulation`, and `recorded_at`, plus the expected partial unique ingest index.
- `public.sensor_devices` already has the earlier location/device-type constraints expected by the flood migration.
- `public.profiles.role` already has the expected `owner`/`viewer` check.

The pending migration files are additive in shape (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `DROP POLICY IF EXISTS`/`CREATE POLICY`). The main live-risk is migration-history mismatch, not a detected column-type conflict.

## Current RLS policies

The live policy catalog contains these public policies:

| Table | Policy | Command / role | Expression |
|---|---|---|---|
| `flood_alerts` | `flood_alerts read for signed-in users` | SELECT / authenticated | `true` |
| `flood_alerts` | `flood_alerts owner write` | ALL / authenticated | `is_owner()` |
| `hazard_zones` | `hazard_zones read for signed-in users` | SELECT / authenticated | `true` |
| `hazard_zones` | `hazard_zones owner write` | ALL / authenticated | `is_owner()` |
| `road_closures` | `road_closures read for signed-in users` | SELECT / authenticated | `true` |
| `road_closures` | `road_closures owner write` | ALL / authenticated | `is_owner()` |
| `shelters` | `shelters read for signed-in users` | SELECT / authenticated | `true` |
| `shelters` | `shelters owner write` | ALL / authenticated | `is_owner()` |
| `sensor_telemetry` | `Sensor telemetry read for signed-in users` | SELECT / authenticated | `true` |
| `sensor_devices` | `sensor_devices read for signed-in users` | SELECT / authenticated | `true` |
| `sensor_devices` | `sensor_devices owner insert/update/delete` | INSERT/UPDATE/DELETE / authenticated | `is_owner()` |
| `profiles` | `profiles read own or owner` | SELECT / authenticated | `id = auth.uid() OR is_owner()` |
| `simulation_commands` | `simulation_commands owner insert` | INSERT / authenticated | `is_owner() AND requested_by = auth.uid()` |
| `simulation_commands` | `simulation_commands owner read` | SELECT / authenticated | `is_owner()` |
| `security_audit_logs` | `security_audit_logs admin read` | SELECT / authenticated | `is_admin()` |
| `user_locations` | `user_locations read own` | SELECT / authenticated | `user_id = auth.uid()` |
| `user_location_history` | `user_location_history read own` | SELECT / authenticated | `user_id = auth.uid()` |
| `sos_events` | `sos_events read own` | SELECT / authenticated | `user_id = auth.uid()` |
| `user_profiles` | `user_profiles read own` | SELECT / authenticated | `user_id = auth.uid()` |

No live policy targets `anon`.

### RLS risks and observations

- **No current anon policy:** good. The old public policies were removed by the earlier cloud-sync migration.
- **Signed-in read of map and alert tables is broad:** `true` is intentional for authenticated users, but it means every authenticated account can read the table. This is acceptable only if the table contains no precise private location or secret data.
- **Location privacy:** `sensor_devices` coordinates are intentionally public to authenticated users, while `user_locations`, `user_location_history`, and `sos_events` are own-only. The current policies preserve that separation.
- **Backend-only tables:** `device_credentials` and the telemetry backup have RLS enabled with no policies, so only service-role access is available. This is a safe default.
- **Pending `alert_deliveries`:** the migration grants authenticated SELECT with `auth.uid() = user_id OR is_owner()`. This is consistent with the no-raw-GPS design.
- **Pending `alert_zones`:** the migration gives authenticated SELECT and owner ALL. This is consistent with admin-managed zones.
- **Pending weather/earthquake tables:** authenticated SELECT only, service-role ALL. No anon policy.
- **Pending flood telemetry/predictions:** authenticated SELECT only, service-role ALL. No authenticated insert/update/delete.

The current live policy catalog does not show an RLS policy risk that requires a mutation. The phase-2 policies should be verified again after approved application.

## Current Realtime publication

The live `supabase_realtime` publication contains:

- `public.flood_alerts`
- `public.hazard_zones`
- `public.road_closures`
- `public.sensor_devices`
- `public.sensor_telemetry`
- `public.shelters`

Missing from the live publication:

- `public.flood_telemetry`
- `public.flood_predictions`
- `public.weather_observations`
- `public.earthquake_events`

The pending flood-only migration removes `sensor_telemetry` from Realtime and adds `flood_telemetry`/`flood_predictions`. The pending R1/R2 migration adds `weather_observations`, `earthquake_events`, and verifies `flood_alerts`. Realtime publication changes should be rechecked after approval.

## Exact local migration order

The local directory contains 13 uniquely timestamped files in this order:

1. `20260903093240_sensor_telemetry.sql`
2. `20260903093241_99b2088a-3827-45c5-8e22-c9aace5865a4.sql`
3. `20260914120000_forest_fire_telemetry.sql`
4. `20261202150000_cloud_sync_telemetry_auth_realtime.sql`
5. `20261203090000_owner_cloud_simulation.sql`
6. `20261203160000_cloud_simulation_precedence.sql`
7. `20261204090000_sensor_device_locations.sql`
8. `20261205090000_security_harden_owner_promotion.sql`
9. `20261205120000_sensor_device_types.sql`
10. `20261210090000_harden_backup_table_rls.sql`
11. `20261218090000_r4_rbac_location_privacy_audit.sql`
12. `20261219120000_flood_only_platform.sql`
13. `20261219150000_phase2_r1_r2_complete.sql`

## Live migration history

The live project reports 20 applied migration records:

1. `20261202144242` — `cloud_sync_01_telemetry_backup_and_profiles`
2. `20261202144341` — `cloud_sync_02_map_tables`
3. `20261202144514` — `cloud_sync_03_device_ingestion`
4. `20261202144541` — `cloud_sync_04_commands_rls_realtime`
5. `20261202144707` — `cloud_sync_05_register_device`
6. `20261202144723` — `cloud_sync_06_add_earthquake_risk`
7. `20261202145520` — `cloud_sync_07_promote_test_owner`
8. `20261202145855` — `cloud_sync_08_clean_test_commands`
9. `20261202151101` — `cloud_sync_09_remove_test_accounts`
10. `20261202161556` — `owner_cloud_simulation_01_rpc`
11. `20261202161632` — `owner_cloud_simulation_02_ingest_shared_classifier`
12. `20261202161803` — `owner_cloud_simulation_03_revoke_anon`
13. `20261202162111` — `owner_cloud_simulation_04_promote_test_owner`
14. `20261202164429` — `owner_cloud_simulation_05_remove_test_accounts`
15. `20261203161451` — `cloud_simulation_precedence`
16. `20261205082646` — `20261205090000_security_harden_owner_promotion`
17. `20261205082658` — `20261204090000_sensor_device_locations`
18. `20261205085057` — `sensor_device_types`
19. `20261210071129` — `harden_backup_table_rls_and_search_path`
20. `20261218124647` — `r4_rbac_location_privacy_audit`

Notable mismatch:

- The live history contains no `20261219120000` or `20261219150000` record.
- The live history has no 202609 records despite the local files.
- The live history uses split migration names/timestamps for the earlier cloud-sync work.
- The live history applies the security-hardening migration before the location migration, while the local filenames place location first and security hardening second.

The live catalog is consistent with the earlier migrations, but the migration-history mismatch means the safe recovery path is a catalog diff plus staging application, not blind replay.

## Migration dependencies

The pending migrations depend on the earlier live schema as follows:

- `20261219120000` requires `public.sensor_devices(device_id)` from the location migration.
- `20261219120000` requires `public.flood_alerts(id)` from the original map migration.
- `20261219120000` creates `flood_telemetry` and `flood_predictions`, then adds traceability columns and deduplication to `flood_alerts`.
- `20261219120000` creates `create_flood_alert_for_telemetry()` and a trigger on `flood_telemetry`.
- `20261219120000` requires the existing `public.is_owner()` function for the owner cloud-simulation RPC.
- `20261219120000` requires `public.device_credentials` and `public.assert_device()` for direct sensor ingestion.
- `20261219150000` requires `public.alert_zones` and `public.sensor_devices`.
- `20261219150000` requires `public.flood_alerts` traceability columns created by `20261219120000`.
- `20261219150000` replaces `create_flood_alert_for_telemetry()` to populate i18n codes and zone IDs.
- `20261219150000` requires `public.is_owner()` for the alert-zone owner policy.
- `20261219150000` requires `auth.users` for `alert_deliveries.user_id`.

Apply `20261219120000` before `20261219150000`.

## Safe recovery and rollback plan

No mutation is authorized by this audit.

### Recovery prerequisites

1. Confirm the project ref and target environment. Use a throwaway staging project first.
2. Take a full project backup/snapshot and preserve current migration history.
3. Re-run the read-only catalog checks in this report.
4. Verify that `public.sensor_devices`, `public.flood_alerts`, `public.is_owner()`, `public.assert_device()`, and `auth.users` exist.
5. Use an approved migration tool or SQL editor with explicit transaction/rollback support.
6. Apply only the missing migration(s) after a staging diff confirms no incompatible object.

### Recommended approved application order

1. `20261219120000_flood_only_platform.sql`
2. `20261219150000_phase2_r1_r2_complete.sql`

After each migration:

- Verify the new table/column/index/function/trigger catalog.
- Verify RLS is enabled and policies target only the intended roles.
- Verify Realtime publication membership.
- Verify `flood_alerts` traceability/dedup columns and `create_flood_alert_for_telemetry()`.
- Run the local migration static tests and the optional staging live test only on a throwaway project.

### Rollback order

Rollback must be reverse order and must use a snapshot or reviewed SQL. Do not use the rollback comments as an unreviewed one-click script.

1. Roll back `20261219150000` first:
   - Remove the Realtime publication entries for `weather_observations`, `earthquake_events`, and `flood_alerts` only if they were added by this migration.
   - Drop `alert_deliveries`.
   - Drop the phase-2 indexes on `flood_alerts`.
   - Drop `zone_id`, `hazard_type`, `alert_params`, and `alert_code` from `flood_alerts`.
   - Drop `alert_zones`, `earthquake_events`, and `weather_observations`.
   - Restore the `create_flood_alert_for_telemetry()` function definition from `20261219120000`.

2. Roll back `20261219120000` second:
   - Drop the `flood_telemetry_create_alert` trigger and its function.
   - Remove `flood_telemetry` and `flood_predictions` from Realtime.
   - Drop `flood_predictions`, then `flood_telemetry`.
   - Drop the Phase-2 flood-alert columns and indexes.
   - Restore the prior `sensor_telemetry` grants and Realtime membership.
   - Restore the prior legacy RPC grants.
   - Drop `sensor_devices.region` only if no approved application or dependent object requires it.

The migration files contain manual rollback comments for the R1/R2 tables and columns, but the comments do not restore the replaced trigger function or publication membership. A snapshot is safer than a destructive rollback.

## Required manual configuration

The following configuration is manual and must not be written into source:

- Backend: `SUPABASE_URL` plus `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY`
- Frontend: `VITE_SUPABASE_URL` plus `VITE_SUPABASE_PUBLISHABLE_KEY`
- Apply the two pending migrations on the approved target project only.
- Verify `supabase_realtime` publication membership after application.
- Verify authenticated/owner/service-role grants and RLS policies after application.
- If real notification delivery is required, configure provider credentials separately and test them on a staging project. This audit does not configure providers.

The live project is configured for backend and frontend use, but the catalog remains incomplete for the Phase-2 tables.
