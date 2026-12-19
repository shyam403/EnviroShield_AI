# Supabase Remote / Local Phase-2 Comparison

Audit date: 2026-12-19  
Scope: read-only comparison only  
Project: `My Project`  
Project ID: `jbsshqcvyyzbiuzmxxzf`  
Region: `ap-northeast-2`  
Database: PostgreSQL 17.12.0.002  

## Status legend

- **PASS** — verified and consistent
- **WARNING** — verified but security, performance, or compatibility risk remains
- **FAIL** — required database object or behavior is absent
- **BLOCKED** — remote mutation or application approval is required

## 1. Project verification

Status: **PASS**

The connected project list returned:

- Name: `My Project`
- Project ID/ref: `jbsshqcvyyzbiuzmxxzf`
- Region: `ap-northeast-2`
- Status: `ACTIVE_HEALTHY`
- PostgreSQL: `17.12.0.002`

No database URL, API key, token, password, or secret was printed or stored in this report.

The project ID matched the requested project. Remote read-only access was available for:

- migration history
- public table schemas
- columns, constraints, indexes, triggers
- RLS policies and table privileges
- RPC definitions, `SECURITY DEFINER`, `search_path`, and routine grants
- Realtime publication membership
- extensions
- security/performance/health advisors

## 2. Local migration inventory

Status: **PASS**

The local `supabase/migrations/` directory contains 13 SQL files in this exact chronological order:

| # | Local migration |
|---|---|
| 1 | `20260903093240_sensor_telemetry.sql` |
| 2 | `20260903093241_99b2088a-3827-45c5-8e22-c9aace5865a4.sql` |
| 3 | `20260914120000_forest_fire_telemetry.sql` |
| 4 | `20261202150000_cloud_sync_telemetry_auth_realtime.sql` |
| 5 | `20261203090000_owner_cloud_simulation.sql` |
| 6 | `20261203160000_cloud_simulation_precedence.sql` |
| 7 | `20261204090000_sensor_device_locations.sql` |
| 8 | `20261205090000_security_harden_owner_promotion.sql` |
| 9 | `20261205120000_sensor_device_types.sql` |
| 10 | `20261210090000_harden_backup_table_rls.sql` |
| 11 | `20261218090000_r4_rbac_location_privacy_audit.sql` |
| 12 | `20261219120000_flood_only_platform.sql` |
| 13 | `20261219150000_phase2_r1_r2_complete.sql` |

### Local migration content summary

#### `20260903093240_sensor_telemetry.sql`

- Creates `public.sensor_telemetry`.
- Creates `sensor_telemetry_device_created_idx`.
- Enables RLS.
- Grants `SELECT` to `anon/authenticated`.
- Adds the original public-read policy.

#### `20260903093241_99b2088a-3827-45c5-8e22-c9aace5865a4.sql`

- Creates `hazard_zones`, `shelters`, `flood_alerts`, and `road_closures`.
- Adds public SELECT policies and service-role access.
- Seeds initial hazard, shelter, alert, and road closure rows.

#### `20260914120000_forest_fire_telemetry.sql`

- Adds fire-related columns to `sensor_telemetry`:
  - `temperature`
  - `thermal_intensity`
  - `fire_detected`
  - `fire_confidence`
  - `latitude`
  - `longitude`
  - `fire_risk`
  - `mode`
- Adds fire-detected/fire-risk indexes.

Remote schema comparison: this migration is **not reflected** in the remote table. The remote `sensor_telemetry` lacks every fire-specific column. It is an old legacy migration and is not required by the current flood-only application.

#### `20261202150000_cloud_sync_telemetry_auth_realtime.sql`

- Creates `sensor_telemetry_backup_20261202`.
- Adds ingest provenance columns and dedup index.
- Creates `profiles`, `handle_new_user`, `is_owner`, `promote_owner`.
- Creates/updates map tables and owner policies.
- Creates `device_credentials`, `assert_device`, `ingest_telemetry`.
- Creates `simulation_commands`, `claim_simulation_command`, `finish_simulation_command`.
- Replaces telemetry RLS with authenticated SELECT only.
- Adds Realtime publication entries.

#### `20261203090000_owner_cloud_simulation.sql`

- Creates `classify_sensor_reading`.
- Replaces `ingest_telemetry` to use the shared classifier.
- Creates owner-only `owner_set_telemetry`.
- Reasserts telemetry write restrictions.

#### `20261203160000_cloud_simulation_precedence.sql`

- Replaces `ingest_telemetry` with owner-cloud-simulation precedence.
- Suppresses device ingestion for two minutes after a fresh cloud-simulation row.

#### `20261204090000_sensor_device_locations.sql`

- Creates `sensor_devices`.
- Adds coordinate and device-ID constraints.
- Creates `touch_sensor_device` trigger.
- Adds owner-write/signed-in-read RLS.
- Adds sensor devices to Realtime.

#### `20261205090000_security_harden_owner_promotion.sql`

- Revokes `promote_owner` from `PUBLIC`, `anon`, and `authenticated`.
- Grants it only to `service_role`.
- Revokes direct `handle_new_user` execution.
- Repairs the known demo-account role.

#### `20261205120000_sensor_device_types.sql`

- Adds `device_type` and `is_demo_location`.
- Adds type/location consistency constraints.
- Seeds `ENVIRO-001` as a simulated demo device if absent.

#### `20261210090000_harden_backup_table_rls.sql`

- Enables RLS on `sensor_telemetry_backup_20261202`.
- Sets a table comment.
- Sets `classify_sensor_reading` search path to empty.
- Revokes direct trigger-function execution from `touch_sensor_device`.

#### `20261218090000_r4_rbac_location_privacy_audit.sql`

- Creates `is_admin`.
- Creates `security_audit_logs`.
- Creates private `user_locations`, `user_location_history`, `sos_events`, and `user_profiles`.
- Adds owner-only/own-only RLS policies.

#### `20261219120000_flood_only_platform.sql`

- Creates `classify_flood_risk`.
- Adds `sensor_devices.region`.
- Creates `flood_telemetry` and `flood_predictions`.
- Extends `flood_alerts` with traceability/dedup fields.
- Creates `create_flood_alert_for_telemetry`.
- Creates `ingest_flood_telemetry`.
- Creates owner-only `owner_set_flood_telemetry`.
- Revokes old `ingest_telemetry` and `owner_set_telemetry` execution.
- Retires legacy `sensor_telemetry` RPC/table access and Realtime.
- Adds `flood_telemetry`/`flood_predictions` to Realtime.

#### `20261219150000_phase2_r1_r2_complete.sql`

- Creates `weather_observations`.
- Creates `earthquake_events`.
- Creates `alert_zones`.
- Adds i18n and zone fields to `flood_alerts`.
- Creates `alert_deliveries`.
- Replaces `create_flood_alert_for_telemetry` with i18n/zone-aware behavior.
- Adds Realtime entries for weather, earthquake, and flood alerts.

## 3. Remote applied migration inventory

Status: **WARNING**

The remote migration history contains 20 records. The names/timestamps do not match the local filenames, so filename comparison alone would be misleading.

| # | Remote version | Remote migration name |
|---|---|---|
| 1 | `20261202144242` | `cloud_sync_01_telemetry_backup_and_profiles` |
| 2 | `20261202144341` | `cloud_sync_02_map_tables` |
| 3 | `20261202144514` | `cloud_sync_03_device_ingestion` |
| 4 | `20261202144541` | `cloud_sync_04_commands_rls_realtime` |
| 5 | `20261202144707` | `cloud_sync_05_register_device` |
| 6 | `20261202144723` | `cloud_sync_06_add_earthquake_risk` |
| 7 | `20261202145520` | `cloud_sync_07_promote_test_owner` |
| 8 | `20261202145855` | `cloud_sync_08_clean_test_commands` |
| 9 | `20261202151101` | `cloud_sync_09_remove_test_accounts` |
| 10 | `20261202161556` | `owner_cloud_simulation_01_rpc` |
| 11 | `20261202161632` | `owner_cloud_simulation_02_ingest_shared_classifier` |
| 12 | `20261202161803` | `owner_cloud_simulation_03_revoke_anon` |
| 13 | `20261202162111` | `owner_cloud_simulation_04_promote_test_owner` |
| 14 | `20261202164429` | `owner_cloud_simulation_05_remove_test_accounts` |
| 15 | `20261203161451` | `cloud_simulation_precedence` |
| 16 | `20261205082646` | `20261205090000_security_harden_owner_promotion` |
| 17 | `20261205082658` | `20261204090000_sensor_device_locations` |
| 18 | `20261205085057` | `sensor_device_types` |
| 19 | `20261210071129` | `harden_backup_table_rls_and_search_path` |
| 20 | `20261218124647` | `r4_rbac_location_privacy_audit` |

No remote record exists for:

- `20261219120000_flood_only_platform.sql`
- `20261219150000_phase2_r1_r2_complete.sql`

The remote history also does not contain the 202609 local migration filenames. The remote schema, however, reflects the 202609 base tables and the 202612 split migrations semantically.

## 4. Exact schema comparison

### Existing remote public tables

Status: **PASS**

| Table | Remote rows | RLS | Current shape |
|---|---:|---|---|
| `sensor_telemetry` | 287 | enabled | Legacy telemetry, 16 columns |
| `sensor_telemetry_backup_20261202` | 0 | enabled | 11-column backup, no policies |
| `profiles` | 7 | enabled | `id`, `email`, `role`, `created_at` |
| `hazard_zones` | 0 | enabled | Original hazard polygon table |
| `shelters` | 0 | enabled | Original shelter table |
| `flood_alerts` | 0 | enabled | Original 9-column table |
| `road_closures` | 0 | enabled | Original road closure table |
| `device_credentials` | 1 | enabled | Device credential hash table |
| `simulation_commands` | 0 | enabled | Owner command queue |
| `sensor_devices` | 0 | enabled | Registry, 12 columns |
| `security_audit_logs` | 1 | enabled | R4 audit table |
| `user_locations` | 0 | enabled | Private current location |
| `user_location_history` | 0 | enabled | Protected location history |
| `sos_events` | 0 | enabled | SOS events |
| `user_profiles` | 1 | enabled | Permitted self-service fields |

### Missing Phase-2 tables

Status: **FAIL**

The remote project does not contain:

- `public.flood_telemetry`
- `public.flood_predictions`
- `public.weather_observations`
- `public.earthquake_events`
- `public.alert_zones`
- `public.alert_deliveries`

### Missing columns

Status: **FAIL**

#### `public.sensor_devices`

Missing:

- `region text NOT NULL DEFAULT 'Kakinada District / Godavari Basin (simulated)'`

The remote table has the expected earlier location and device-type columns, but no `region`.

#### `public.flood_alerts`

The remote table is the original 9-column shape. Missing:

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

#### `public.sensor_telemetry`

The remote table lacks the fire-specific columns from local migration `20260914120000`:

- `temperature`
- `thermal_intensity`
- `fire_detected`
- `fire_confidence`
- `latitude`
- `longitude`
- `fire_risk`

This is a legacy migration gap, not a current Phase-2 requirement.

### Missing indexes

Status: **FAIL**

The remote project lacks:

- `flood_alerts_dedup_key_uidx`
- `flood_alerts_station_issued_idx`
- `flood_alerts_issued_at_desc_idx`
- `flood_alerts_risk_issued_idx`
- `flood_alerts_hazard_issued_idx`
- `flood_telemetry_*` indexes
- `flood_predictions_*` indexes
- `weather_observations_*` indexes
- `earthquake_events_*` indexes
- `alert_deliveries_user_time_idx`

### Constraints and foreign keys

Status: **PASS**

No incompatible existing constraint was found for the pending Phase-2 migrations.

Remote constraints include:

- `sensor_devices.device_id` primary key
- `sensor_devices.updated_by` FK to `auth.users`
- `sensor_devices` coordinate, type, demo-location, and display-name checks
- `flood_alerts.id` primary key
- `profiles.id` FK to `auth.users`
- `user_locations.user_id` unique FK
- `sos_events` coordinate-pair check
- `security_audit_logs.user_id` FK

The pending migrations can reference these objects, subject to the missing `sensor_devices` seed described below.

### Duplicate/conflicting definitions

Status: **PASS**

No conflicting table or column definition was found in the remote public schema.

The local pending migrations are additive in shape:

- `CREATE TABLE IF NOT EXISTS`
- `ADD COLUMN IF NOT EXISTS`
- `CREATE INDEX IF NOT EXISTS`
- `DROP POLICY IF EXISTS` before recreate

No duplicate table definition was found in the remote catalog.

## 5. RLS and policy comparison

Status: **WARNING**

### Existing remote policies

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
| `sensor_devices` | owner insert/update/delete | INSERT/UPDATE/DELETE / authenticated | `is_owner()` |
| `profiles` | `profiles read own or owner` | SELECT / authenticated | `id = auth.uid() OR is_owner()` |
| `simulation_commands` | `simulation_commands owner insert` | INSERT / authenticated | `is_owner() AND requested_by = auth.uid()` |
| `simulation_commands` | `simulation_commands owner read` | SELECT / authenticated | `is_owner()` |
| `security_audit_logs` | `security_audit_logs admin read` | SELECT / authenticated | `is_admin()` |
| `user_locations` | `user_locations read own` | SELECT / authenticated | `user_id = auth.uid()` |
| `user_location_history` | `user_location_history read own` | SELECT / authenticated | `user_id = auth.uid()` |
| `sos_events` | `sos_events read own` | SELECT / authenticated | `user_id = auth.uid()` |
| `user_profiles` | `user_profiles read own` | SELECT / authenticated | `user_id = auth.uid()` |

No remote policy targets `anon`.

### RLS enablement

All 15 public tables returned by `list_tables` have RLS enabled.

Two tables have RLS enabled with no policies:

- `device_credentials`
- `sensor_telemetry_backup_20261202`

This is safe only while RLS remains enabled. The backup also has broad table privileges to `anon` and `authenticated`, which are blocked by no-policy RLS today.

### Table privilege surface

The remote catalog shows broad grants that are not fully aligned with the local migration intent:

- `flood_alerts`, `hazard_zones`, `shelters`, `road_closures`:
  - `anon` has all table privileges
  - `authenticated` has all table privileges
  - RLS currently blocks `anon` and filters `authenticated`
- `sensor_telemetry_backup_20261202`:
  - `anon` and `authenticated` have all table privileges
  - RLS enabled with no policies blocks them today
- `simulation_commands`:
  - `anon` and `authenticated` have all table privileges
  - RLS currently has only owner read/insert policies
- `profiles`:
  - `anon` has `SELECT`, `REFERENCES`, and `TRIGGER`
  - RLS currently has no anon policy

This is a **WARNING**: current RLS behavior is restrictive, but the grant surface is broader than necessary and would become dangerous if RLS were accidentally disabled or a permissive policy were added.

## 6. RPC functions, security, grants, and search_path

Status: **WARNING**

### Remote public functions

| Function | `SECURITY DEFINER` | `search_path` | Remote grants |
|---|---|---|---|
| `assert_device(text,text)` | yes | `public, pg_temp` | anon, authenticated, service_role |
| `claim_simulation_command(text,text)` | yes | `public, pg_temp` | anon, authenticated, service_role |
| `finish_simulation_command(text,text,uuid,text,text)` | yes | `public, pg_temp` | anon, authenticated, service_role |
| `ingest_telemetry(...)` | yes | `public, pg_temp` | anon, authenticated, service_role |
| `is_owner()` | yes | `public, pg_temp` | PUBLIC, anon, authenticated, service_role |
| `owner_set_telemetry(...)` | yes | `public, pg_temp` | authenticated, service_role |
| `is_admin()` | yes | `public, pg_temp` | authenticated, service_role |
| `promote_owner(text)` | yes | `public, pg_temp` | service_role only |
| `handle_new_user()` | yes | `public, pg_temp` | postgres/service_role only |
| `touch_sensor_device()` | yes | `public, pg_temp` | postgres/service_role only |
| `touch_user_location()` | yes | `public, pg_temp` | postgres/service_role only |
| `record_user_location_history()` | yes | `public, pg_temp` | postgres/service_role only |
| `classify_sensor_reading(text,double precision)` | no | empty | authenticated/service_role |

### `assert_device` finding

Status: **WARNING / MEDIUM**

`assert_device`:

- is `SECURITY DEFINER`
- has `search_path = public, pg_temp`
- is executable by `anon` and `authenticated`
- returns the full `public.device_credentials%ROWTYPE`
- that row includes `secret_sha256`

The function requires a valid `p_secret` to return a row. It is not called directly by the current application. The current Renode bridge calls:

- `ingest_flood_telemetry` (missing remotely)
- `claim_simulation_command`
- `finish_simulation_command`

`claim_simulation_command` and `finish_simulation_command` call `assert_device` internally under their own `SECURITY DEFINER` execution. They do not need direct caller execute permission on `assert_device`.

Recommendation: revoke direct `anon/authenticated` execute on `assert_device` after staging verification. Do not revoke execution needed by the internal function owner.

### `is_owner` and `is_admin`

Status: **WARNING / LOW-MEDIUM**

`is_owner` is executable by `PUBLIC`, `anon`, and `authenticated`. It is a helper used internally by RLS policies and owner checks. The current application does not call it directly.

`is_admin` is executable by `authenticated` and `service_role`. The current backend uses it in RLS, not as a direct application RPC.

The advisor warning is valid, but a simple revoke requires staging verification because RLS policy expressions may depend on function execution privileges.

### Legacy RPCs

Status: **WARNING**

The remote project still exposes:

- `ingest_telemetry` to `anon/authenticated`
- `owner_set_telemetry` to `authenticated`

The current application no longer uses these legacy RPC names:

- frontend uses `owner_set_flood_telemetry`
- current Renode bridge uses `ingest_flood_telemetry`

Both current RPC names are missing remotely. The pending `20261219120000` migration revokes the legacy RPCs and creates the flood-only replacements.

## 7. Realtime publication

Status: **WARNING**

The remote `supabase_realtime` publication contains:

- `public.flood_alerts`
- `public.hazard_zones`
- `public.road_closures`
- `public.sensor_devices`
- `public.sensor_telemetry`
- `public.shelters`

Missing:

- `public.flood_telemetry`
- `public.flood_predictions`
- `public.weather_observations`
- `public.earthquake_events`

The current frontend subscribes to:

- `flood_telemetry`
- `flood_alerts`
- `road_closures`
- `hazard_zones`
- `shelters`
- `sensor_devices`

The remote publication supports the existing map tables and `sensor_devices`, but not the current flood-only `flood_telemetry`.

## 8. Extensions

Status: **PASS**

Remote extensions:

- `pg_stat_statements` 1.11
- `pgcrypto` 1.3
- `plpgsql` 1.0
- `supabase_vault` 0.3.1
- `uuid-ossp` 1.1

No missing extension was identified for the pending local migrations.

## 9. Supabase advisor findings

### Security advisor

Status: **WARNING**

| Finding | Severity | Evidence |
|---|---|---|
| SECURITY DEFINER functions executable by anon | MEDIUM-HIGH | 5 functions: `assert_device`, `claim_simulation_command`, `finish_simulation_command`, `ingest_telemetry`, `is_owner` |
| SECURITY DEFINER functions executable by authenticated | MEDIUM-HIGH | 7 functions: the five above plus `is_admin` and `owner_set_telemetry` |
| `assert_device` returns credential data | MEDIUM | Full `device_credentials` row includes `secret_sha256` |
| Leaked password protection disabled | MEDIUM | Auth advisor warning |
| RLS enabled no policy | INFO | `device_credentials`, `sensor_telemetry_backup_20261202` |

### Performance advisor

Status: **WARNING**

| Finding | Severity | Evidence |
|---|---|---|
| Auth RLS initplan | LOW-MEDIUM | 6 policies re-evaluate `auth.uid()` or `is_owner()` per row |
| Multiple permissive policies | LOW-MEDIUM | 4 tables: `flood_alerts`, `hazard_zones`, `road_closures`, `shelters` |
| Unindexed foreign keys | LOW | `sensor_devices.updated_by`, `simulation_commands.requested_by` |
| Unused indexes | INFO | 5 indexes |
| No primary key | INFO | `sensor_telemetry_backup_20261202` |

### Health advisor

Status: **PASS**

No health advisor lints were returned.

## 10. R1–R5 database readiness

### R1 — environmental observations and alert history

Status: **FAIL**

Database-backed R1 requirements are not ready:

- `weather_observations` missing
- `earthquake_events` missing
- `flood_telemetry` missing
- `flood_alerts` lacks traceability/dedup/i18n columns
- alert history indexes missing

Application-level R1 logic exists in the repository, but it cannot persist to the required remote tables.

### R2 — risk prediction records and validation evidence

Status: **FAIL**

`public.flood_predictions` is missing. The trained East Godavari model and validation evidence are application-level artifacts, but remote persistence for prediction records is unavailable.

### R3 — shelters, hazard zones, SOS and location data

Status: **WARNING**

Database-backed R3 objects exist:

- `hazard_zones`
- `shelters`
- `sos_events`
- `user_locations`
- `user_location_history`

They have RLS and private-location policies.

Missing:

- `alert_zones` required by the pending Phase-2 zone model

R3 is therefore usable for existing shelter/hazard/SOS/location functionality, but Phase-2 alert-zone persistence is blocked.

### R4 — profiles, role permissions, private locations, audit logs

Status: **WARNING**

Existing R4 objects are present:

- `profiles`
- `security_audit_logs`
- `user_locations`
- `user_location_history`
- `sos_events`
- `user_profiles`
- `is_owner`, `is_admin`

RLS and own-only/admin-only policies are present.

Remaining warning:

- direct SECURITY DEFINER RPC exposure
- broad table grants on legacy tables
- `is_owner` callable directly

The R4 database structure is present, but permission hardening is incomplete.

### R5 — language preferences

Status: **PASS**

No database-backed language preference requirement was identified in the current application.

The frontend stores language in browser local storage (`enviroshield_language`). No remote table or column is required for the current implementation.

## 11. Application database integration

Status: **WARNING**

### Backend environment variables

The backend integration reads:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SUPABASE_SECRET_KEY`
- `SUPABASE_ANON_KEY`
- `SUPABASE_PUBLISHABLE_KEY`

The frontend uses:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

No values were printed.

### Current backend table usage

The current backend accesses:

- `flood_telemetry`
- `flood_predictions`
- `flood_alerts`
- `alert_zones`
- `weather_observations`
- `earthquake_events`

These tables are missing remotely, except `flood_alerts` exists in the old 9-column shape.

### Current frontend usage

The current frontend accesses:

- `profiles`
- `flood_telemetry`
- `flood_alerts`
- `road_closures`
- `hazard_zones`
- `shelters`
- `sensor_devices`
- `owner_set_flood_telemetry`

The remote project lacks `flood_telemetry` and `owner_set_flood_telemetry`.

### Current Renode bridge usage

The current bridge calls:

- `ingest_flood_telemetry`
- `claim_simulation_command`
- `finish_simulation_command`

Remote status:

- `ingest_flood_telemetry`: missing
- `claim_simulation_command`: present
- `finish_simulation_command`: present

This is a **current application compatibility blocker**.

## 12. Missing migrations and dependencies

Status: **BLOCKED**

### Pending local migrations

1. `20261219120000_flood_only_platform.sql`
2. `20261219150000_phase2_r1_r2_complete.sql`

The remote migration history does not contain these versions.

### Legacy local migration gap

`20260914120000_forest_fire_telemetry.sql` is not reflected in the remote schema.

It is not required by the current flood-only application. It should only be reconciled if legacy fire functionality is still required.

### Phase-2 dependency chain

`20261219120000` depends on:

- `public.sensor_devices(device_id)`
- `public.flood_alerts(id)`
- `public.is_owner()`
- `public.device_credentials`
- `public.assert_device()`
- `auth.users`

`20261219150000` depends on:

- `20261219120000`
- `public.sensor_devices`
- `public.flood_alerts` Phase-2 columns
- `public.is_owner()`
- `auth.users`

### Critical missing station seed

Status: **BLOCKED / HIGH**

Remote `public.sensor_devices` has **0 rows**.

The local `20261205120000_sensor_device_types.sql` intended to seed `ENVIRO-001`, but the remote table does not contain it.

This creates two concrete blockers:

1. `20261219150000` seeds `alert_zones` with `station_id = 'ENVIRO-001'`; that FK insert will fail if no `sensor_devices` row exists.
2. `owner_set_flood_telemetry` requires `sensor_devices.device_id = 'ENVIRO-001'`; current frontend RPC will fail without it.

Do not apply Phase-2 migrations until this station prerequisite is resolved in staging.

## 13. Production data risks

Status: **WARNING**

Existing remote data:

- `sensor_telemetry`: 287 rows
- `profiles`: 7 rows
- `device_credentials`: 1 row
- `security_audit_logs`: 1 row
- `user_profiles`: 1 row

The pending Phase-2 migrations are mostly additive:

- `20261219120000` adds columns to `sensor_devices` and `flood_alerts`
- `20261219150000` adds columns to `flood_alerts`
- New tables are created
- No table or row is dropped

Risks:

- `20261219120000` revokes legacy RPC execution and old telemetry table grants.
- `20261219150000` replaces `create_flood_alert_for_telemetry`.
- `20261219150000` backfills `alert_code` on existing `flood_alerts`; currently 0 rows, so no current row risk.
- `alert_zones` seed can fail because `sensor_devices` has no `ENVIRO-001`.
- Migration history mismatch means blindly replaying local filenames can create duplicate or conflicting migrations.

## 14. Safe proposed migration order

Status: **BLOCKED**

The following is a proposed staging order only. No SQL mutation was performed.

1. Create a full project backup/snapshot.
2. Re-run the read-only catalog checks in this report.
3. In a throwaway staging project, reconcile the missing `ENVIRO-001` station seed using a reviewed SQL statement derived from `20261205120000_sensor_device_types.sql`.
4. Apply `20261219120000_flood_only_platform.sql`.
5. Verify:
   - `flood_telemetry`
   - `flood_predictions`
   - `sensor_devices.region`
   - `flood_alerts` traceability/dedup columns
   - `create_flood_alert_for_telemetry`
   - `ingest_flood_telemetry`
   - `owner_set_flood_telemetry`
   - legacy RPC revocations
   - Realtime membership
6. Apply `20261219150000_phase2_r1_r2_complete.sql`.
7. Verify:
   - `weather_observations`
   - `earthquake_events`
   - `alert_zones`
   - `alert_deliveries`
   - i18n/zone columns
   - alert trigger replacement
   - RLS/grants
   - Realtime publication
8. Run current frontend, backend, bridge, and optional staging live tests.
9. Only after staging success, seek explicit approval for the intended target project.

Do not replay all 13 local migration files on the live project. The remote split migration history already represents earlier schema work.

## 15. Backup and rollback strategy

Status: **BLOCKED**

### Backup

- Create a full Supabase project backup/snapshot.
- Export migration history.
- Export table schemas and RLS/policy definitions.
- Record current `sensor_devices`, `flood_alerts`, and RPC grant state.
- Retain the current `sensor_telemetry` rows and `profiles`.

### Rollback

Rollback must be reverse order and use a snapshot or reviewed SQL:

1. Roll back `20261219150000` first:
   - remove `alert_deliveries`
   - remove `alert_zones`
   - remove `weather_observations`
   - remove `earthquake_events`
   - drop i18n/zone columns from `flood_alerts`
   - restore the `create_flood_alert_for_telemetry` function from `20261219120000`
   - remove only Realtime entries added by this migration
2. Roll back `20261219120000` second:
   - drop the `flood_telemetry_create_alert` trigger and function
   - drop `flood_predictions`
   - drop `flood_telemetry`
   - remove flood-alert traceability/dedup columns and indexes
   - restore legacy RPC grants only if still required
   - restore legacy `sensor_telemetry` Realtime membership only if required
   - remove `sensor_devices.region` only if no dependent object requires it

A snapshot is safer than destructive rollback SQL.

## 16. Explicit SQL changes that would be required

Status: **BLOCKED**

The following are the exact object-level changes proposed. No statement was executed.

### Phase-2 migration changes

#### `20261219120000`

- `CREATE OR REPLACE FUNCTION public.classify_flood_risk(double precision)`
- `ALTER TABLE public.sensor_devices ADD COLUMN IF NOT EXISTS region text`
- `CREATE TABLE IF NOT EXISTS public.flood_telemetry`
- `CREATE TABLE IF NOT EXISTS public.flood_predictions`
- `CREATE INDEX IF NOT EXISTS` for flood telemetry/predictions
- `ALTER TABLE public.flood_alerts ADD COLUMN IF NOT EXISTS` for traceability/dedup fields
- `CREATE UNIQUE INDEX IF NOT EXISTS flood_alerts_dedup_key_uidx`
- `CREATE OR REPLACE FUNCTION public.create_flood_alert_for_telemetry()`
- `CREATE TRIGGER flood_telemetry_create_alert`
- `CREATE OR REPLACE FUNCTION public.ingest_flood_telemetry(...)`
- `CREATE OR REPLACE FUNCTION public.owner_set_flood_telemetry(...)`
- `REVOKE EXECUTE` on legacy `ingest_telemetry` and `owner_set_telemetry`
- `REVOKE ALL` on legacy `sensor_telemetry` from anon/authenticated
- `ALTER PUBLICATION supabase_realtime` to replace legacy telemetry with flood tables

#### `20261219150000`

- `CREATE TABLE IF NOT EXISTS public.weather_observations`
- `CREATE TABLE IF NOT EXISTS public.earthquake_events`
- `CREATE TABLE IF NOT EXISTS public.alert_zones`
- `CREATE TABLE IF NOT EXISTS public.alert_deliveries`
- `ALTER TABLE public.flood_alerts ADD COLUMN IF NOT EXISTS` for i18n/zone fields
- `CREATE INDEX IF NOT EXISTS` for alert history
- `UPDATE public.flood_alerts SET alert_code = ...`
- `CREATE OR REPLACE FUNCTION public.create_flood_alert_for_telemetry()`
- `ALTER PUBLICATION supabase_realtime ADD TABLE` for weather/earthquake/flood alerts

### Required station seed

Before the Phase-2 alert-zone seed, a reviewed staging statement must ensure `ENVIRO-001` exists in `sensor_devices`.

The exact local seed statement is present in `20261205120000_sensor_device_types.sql`. It inserts:

- `device_id = 'ENVIRO-001'`
- `display_name = 'ENVIRO-001 river gauge (simulated)'`
- `device_type = 'simulated'`
- `is_demo_location = true`
- demo coordinates
- demo-location description

The remote table currently has no row, so this prerequisite is unresolved.

### Security remediation candidates

These require staging verification before application:

1. Direct `assert_device` RPC exposure:

```sql
REVOKE EXECUTE ON FUNCTION public.assert_device(text, text)
FROM anon, authenticated;
```

2. Legacy RPCs:

```sql
REVOKE EXECUTE ON FUNCTION public.ingest_telemetry(
  text, text, text, double precision, double precision,
  double precision, double precision, text, timestamptz
)
FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.owner_set_telemetry(
  double precision, double precision, double precision, double precision
)
FROM PUBLIC, anon, authenticated;
```

These are already intended by `20261219120000`.

3. Broad table grants:

```sql
REVOKE ALL ON public.flood_alerts,
  public.hazard_zones, public.shelters, public.road_closures
FROM anon;

REVOKE ALL ON public.sensor_telemetry_backup_20261202
FROM anon, authenticated;

REVOKE ALL ON public.simulation_commands
FROM anon;
```

Then grant only the required authenticated operations:

- map tables: `SELECT, INSERT, UPDATE, DELETE`
- simulation commands: `SELECT, INSERT`
- backup: no client grant

4. RLS initplan performance:

Replace `auth.uid()` with `(select auth.uid())` in the affected policy expressions.

5. Multiple permissive policy performance:

Split or narrow owner `FOR ALL` policies so `SELECT` is not duplicated by both a read policy and an owner-write policy.

6. Unindexed foreign keys:

```sql
CREATE INDEX IF NOT EXISTS sensor_devices_updated_by_idx
ON public.sensor_devices (updated_by);

CREATE INDEX IF NOT EXISTS simulation_commands_requested_by_idx
ON public.simulation_commands (requested_by);
```

7. Leaked password protection:

No SQL change is required. Enable leaked password protection in Supabase Auth settings after the project owner approves the setting.

## 17. Final confirmation

- **No database mutations performed.**
- **No migrations applied.**
- **No source, migration, environment, or configuration files were modified by this audit.**
- **Only `SUPABASE-REMOTE-LOCAL-COMPARISON.md` was created.**
- **No secrets were exposed.**
- Remote read-only access was available; no required remote check was guessed or fabricated.
