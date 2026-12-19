# NFR Migration and Cloud Schema Report

Date: 2026-12-19

**No production Supabase migration was applied.** The live project was only read through the existing backend health check; no live data or policy was modified.

## Live cloud status observed

Backend `/api/health` (local stack) reports:

```json
"supabase": {
  "configured": true,
  "status": "schema_incomplete",
  "detail": "Connected to Supabase, but public.flood_telemetry is missing (Phase-2 migrations not applied)."
}
```

Consequence: local SQLite mode works and all automated tests run without a live database, but cloud Supabase persistence and cloud-only tables are not usable until the migrations are applied by an authorized operator.

## Migration inspection

Migration directory contains 13 ordered, uniquely timestamped SQL files:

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

Checks performed by `backend/tests/migration.test.js` (6 tests, no live DB required):

- Ordered filenames and unique 14-digit timestamps; expected migration history present.
- `20261219120000_flood_only_platform.sql` creates `flood_telemetry` and `flood_predictions`, defines non-partial unique dedup index `flood_alerts_dedup_key_uidx(dedup_key)` matching `ON CONFLICT (dedup_key) DO NOTHING`, truncates long station display names to 80 chars, revokes anon/authenticated access on legacy archive and guards Realtime publication.
- `20261219150000_phase2_r1_r2_complete.sql` uses `CREATE TABLE IF NOT EXISTS` for `weather_observations`, `earthquake_events`, `alert_zones`, `alert_deliveries`; enables RLS and revokes `PUBLIC, anon` on each; adds guarded columns (`ADD COLUMN IF NOT EXISTS`) and indexes; uses `CREATE OR REPLACE FUNCTION public.create_flood_alert_for_telemetry()`; uses `DROP POLICY IF EXISTS` before recreating policies; contains no destructive `DROP TABLE`, `TRUNCATE`, `DROP COLUMN` or `DELETE FROM`.
- Dependency order: `20261219150000` expects `public.sensor_devices(device_id)` from `20261204090000` and the dedup index/`ON CONFLICT` support from `20261219120000`; apply in timestamp order.
- Realtime additions for `weather_observations`, `earthquake_events`, `flood_alerts` are guarded with `pg_publication_tables` checks; `flood_telemetry` Realtime add is in the flood-only migration.
- RLS policies in the Phase-2 migration (5 policies; 2 in flood-only) do not target `anon`; select exposure is limited to `authenticated`; no `INSERT` grant to `authenticated` found.
- Duplicate-object scan across the two new migration files: `flood_telemetry`, `flood_predictions` (flood-only) and `weather_observations`, `earthquake_events`, `alert_zones`, `alert_deliveries` (phase2) — no duplicate table definitions within these migrations. Existing-object compatibility with the live project cannot be fully verified without reading the live catalog, which was not authorized; the SQL uses `IF NOT EXISTS`/`DROP POLICY IF EXISTS`/`OR REPLACE` guards for idempotency.

## Cloud features blocked by incomplete schema

| Feature | Dependent objects | Current status |
|---|---|---|
| Production telemetry persistence and latest/history reads via Supabase | `public.flood_telemetry` (`20261219120000`) | BLOCKED — health reports table missing |
| Flood predictions table / cloud prediction storage | `public.flood_predictions` (`20261219120000`) | BLOCKED (same migration not applied) |
| Owner Cloud Simulation RPC (`owner_set_flood_telemetry`) and Realtime telemetry | flood-only migration RPC/RLS/publication | BLOCKED |
| Cloud weather observations | `public.weather_observations` (`20261219150000`) | BLOCKED |
| Cloud earthquake events | `public.earthquake_events` (`20261219150000`) | BLOCKED |
| Cloud alert zones / zone-based cloud alerts | `public.alert_zones`, `flood_alerts.zone_id`, trigger function (`20261219150000`) | BLOCKED |
| Cloud delivery/ack records | `public.alert_deliveries` (`20261219150000`) | BLOCKED |
| Cloud Realtime for weather/earthquake/alerts tables | publication additions in `20261219150000` | BLOCKED |
| Live R4/staging verification against real Auth/RLS | existing R4 tables + applied migrations | NOT TESTED — optional `npm run test:live` requires authorized sandbox project |

R4 local backend tests run against mocked Supabase Auth/PostgREST responses and do not depend on the live schema; no RLS/auth control was weakened.

## Required manual action (authorized operator only)

1. Confirm target project is the intended non-production/staging or approved production project and take a current backup/snapshot.
2. Verify which earlier migrations are already applied (at minimum the 11 migrations before `20261219120000` in timestamp order; `20261204090000` creates `sensor_devices`).
3. Apply in Supabase SQL editor or Supabase CLI in order:
   - `supabase/migrations/20261219120000_flood_only_platform.sql`
   - `supabase/migrations/20261219150000_phase2_r1_r2_complete.sql`
4. Re-check `GET /api/health` until Supabase status is no longer `schema_incomplete`.
5. Optionally, on a throwaway staging project only, run from `backend/`: `npm run test:live` (executes `tests/r4-live.js`, creates and cleans up throwaway test accounts/rows; never run on production).
6. Keep service-role credentials server-side only; never print them or commit `.env` files.

No migration has been applied as part of this task.
