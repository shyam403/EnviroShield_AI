/**
 * Local static migration/schema verification (NFR Section 5).
 *
 * This test does not need a live Supabase database. It checks migration
 * ordering, idempotency patterns, dependency order, duplicate-object guards,
 * RLS/RBAC preservation and the flood-only schema objects reported as missing
 * by the live Supabase health check (flood_telemetry, weather_observations,
 * earthquake_events, alert_zones, alert_deliveries).
 *
 * Applying migrations to the live project stays a manual, authorized step.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const migrationsDir = path.join(projectRoot, 'supabase', 'migrations');

function readMigration(name) {
  return fs.readFileSync(path.join(migrationsDir, name), 'utf8');
}

function stripLineComments(sql) {
  return sql
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

const files = fs.existsSync(migrationsDir)
  ? fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()
  : [];

test('migration directory has ordered, uniquely timestamped migration files', () => {
  assert.ok(files.length >= 12, 'expected the existing Supabase migration history');
  const priorities = files.map((file) => file.slice(0, 14));
  for (let i = 1; i < files.length; i += 1) {
    assert.ok(
      files[i - 1].slice(0, 14) <= files[i].slice(0, 14),
      `migrations must be ordered: ${files[i - 1]} then ${files[i]}`,
    );
  }
  assert.equal(new Set(priorities).size, priorities.length, 'migration timestamps must be unique');
  for (const file of files) {
    assert.match(file, /^\d{14}_[a-z0-9_-]+\.sql$/, `unexpected migration name: ${file}`);
  }
});

test('flood-only migration uses a non-partial unique dedup index and matching ON CONFLICT', () => {
  const sql = stripLineComments(readMigration('20261219120000_flood_only_platform.sql'));
  assert.match(
    sql,
    /CREATE UNIQUE INDEX IF NOT EXISTS flood_alerts_dedup_key_uidx\s+ON public\.flood_alerts \(dedup_key\);/,
    'unique index on flood_alerts(dedup_key) must exist and must not be partial',
  );
  assert.doesNotMatch(sql, /flood_alerts_dedup_key_uidx[\s\S]{0,120}WHERE/i);
  assert.match(sql, /ON CONFLICT \(dedup_key\) DO NOTHING/);
  assert.match(
    sql,
    /left\(p_station_id \|\| ' flood station', 80\)/,
    'display_name must be truncated to 80 characters for long station IDs',
  );
});

test('phase-2 R1/R2 migration creates all missing schema objects idempotently', () => {
  const sql = stripLineComments(readMigration('20261219150000_phase2_r1_r2_complete.sql'));
  for (const table of [
    'weather_observations',
    'earthquake_events',
    'alert_zones',
    'alert_deliveries',
  ]) {
    assert.match(
      sql,
      new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\b`),
      `${table} must be created with IF NOT EXISTS`,
    );
    assert.match(
      sql,
      new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`),
      `${table} must enable RLS`,
    );
    assert.match(
      sql,
      new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon`),
      `${table} must revoke PUBLIC/anon privileges`,
    );
  }
  assert.match(sql, /CREATE INDEX IF NOT EXISTS weather_observations_region_time_idx/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS earthquake_events_region_time_idx/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS flood_alerts_issued_at_desc_idx/);
  assert.match(sql, /ALTER TABLE public\.flood_alerts[\s\S]*?ADD COLUMN IF NOT EXISTS alert_code/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS zone_id uuid REFERENCES public\.alert_zones \(id\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.create_flood_alert_for_telemetry\(\)/);
  assert.match(sql, /ON CONFLICT \(dedup_key\) DO NOTHING/);
  assert.match(sql, /DROP POLICY IF EXISTS "alert_zones owner manage"/);
  assert.match(sql, /DROP POLICY IF EXISTS "alert_deliveries own read"/);
  assert.match(sql, /auth\.uid\(\) = user_id OR public\.is_owner\(\)/);

  // No destructive non-idempotent operations outside the rollback comment block.
  assert.doesNotMatch(sql, /\bDROP TABLE\b/i);
  assert.doesNotMatch(sql, /\bTRUNCATE\b/i);
  assert.doesNotMatch(sql, /\bDROP COLUMN\b/i);
  assert.doesNotMatch(sql, /\bDELETE FROM\b/i);
});

test('phase-2 migration depends on objects from earlier ordered migrations', () => {
  const sensorSql = stripLineComments(readMigration('20261204090000_sensor_device_locations.sql'));
  assert.match(sensorSql, /CREATE TABLE IF NOT EXISTS public\.sensor_devices/);
  assert.match(sensorSql, /device_id text PRIMARY KEY/);

  const floodSql = stripLineComments(readMigration('20261219120000_flood_only_platform.sql'));
  assert.match(floodSql, /CREATE TABLE IF NOT EXISTS public\.flood_telemetry/);
  assert.match(floodSql, /CREATE TABLE IF NOT EXISTS public\.flood_predictions/);
  assert.match(floodSql, /ALTER TABLE public\.sensor_devices/);

  const phase2Sql = stripLineComments(readMigration('20261219150000_phase2_r1_r2_complete.sql'));
  assert.match(
    phase2Sql,
    /station_id text REFERENCES public\.sensor_devices \(device_id\)/,
    'alert_zones FK requires sensor_devices(device_id) from 20261204090000',
  );
  // The unique dedup index from 20261219120000 must exist before the trigger conflict clause.
  const dedupIndexPos = floodSql.indexOf('flood_alerts_dedup_key_uidx');
  assert.ok(dedupIndexPos > 0);
  assert.ok(phase2Sql.includes('ON CONFLICT (dedup_key) DO NOTHING'));
});

test('Realtime publication registration is idempotent and guarded', () => {
  const sql = stripLineComments(readMigration('20261219150000_phase2_r1_r2_complete.sql'));
  for (const table of ['weather_observations', 'earthquake_events', 'flood_alerts']) {
    assert.match(
      sql,
      new RegExp(
        `IF NOT EXISTS \\(SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime'[^)]*tablename = '${table}'\\)[\\s\\S]*?ALTER PUBLICATION supabase_realtime ADD TABLE public\\.${table}`,
      ),
      `Realtime add for ${table} must be idempotent`,
    );
  }
  const floodSql = stripLineComments(readMigration('20261219120000_flood_only_platform.sql'));
  assert.match(floodSql, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.flood_telemetry/);
  assert.match(floodSql, /REVOKE ALL ON public\.sensor_telemetry FROM anon, authenticated/);
  assert.match(floodSql, /REVOKE INSERT, UPDATE, DELETE ON public\.sensor_telemetry FROM service_role/);
});

test('RLS policies do not grant anonymous write access to new tables', () => {
  const phase2Sql = stripLineComments(readMigration('20261219150000_phase2_r1_r2_complete.sql'));
  const policies = phase2Sql.match(/CREATE POLICY[\s\S]*?;/g) || [];
  assert.ok(policies.length >= 5);
  for (const policy of policies) {
    assert.doesNotMatch(policy, /\bTO\s+anon\b/i, 'no policy may target the anonymous role');
  }
  assert.match(phase2Sql, /GRANT SELECT ON public\.weather_observations TO authenticated/);
  assert.doesNotMatch(phase2Sql, /GRANT [^;]*INSERT[^;]*TO authenticated/i);
});

test('security-hardening migration locks down assert_device, verifies creds without hash, and fixes RLS initplans', () => {
  const sql = stripLineComments(readMigration('20261219180000_phase2_security_and_rls_hardening.sql'));
  // 1. Minimal verifier never selects or returns secret_sha256
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.verify_device_credentials\(/);
  assert.match(sql, /RETURNS TABLE\(device_id text, simulation boolean, is_active boolean\)/);
  assert.match(sql, /SELECT c\.device_id, c\.simulation, c\.is_active/);
  assert.doesNotMatch(sql, /SELECT \*[\s\S]{0,80}FROM\s+public\.device_credentials/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.verify_device_credentials\(text, text\) FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.assert_device\(text, text\) FROM PUBLIC, anon, authenticated;/);

  // 2. Device RPCs use verify_device_credentials and pin empty search_path
  assert.match(sql, /SET search_path = ''/);
  assert.match(sql, /FROM public\.verify_device_credentials\(p_station_id, p_secret\)/);
  assert.doesNotMatch(sql, /(PERFORM|:=|FROM)\s+public\.assert_device\(/i);

  // 3. Helper privilege tightening
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.is_owner\(\) FROM PUBLIC, anon;/);
  assert.match(sql, /REVOKE ALL ON public\.sensor_telemetry_backup_20261202 FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /REVOKE ALL ON public\.profiles FROM PUBLIC, anon, authenticated;/);

  // 4. Multiple permissive SELECT policies removed (split into INSERT/UPDATE/DELETE)
  for (const tbl of ['flood_alerts', 'hazard_zones', 'road_closures', 'shelters', 'alert_zones']) {
    assert.match(sql, new RegExp(`CREATE POLICY "${tbl} owner insert"`));
    assert.match(sql, new RegExp(`CREATE POLICY "${tbl} owner update"`));
    assert.match(sql, new RegExp(`CREATE POLICY "${tbl} owner delete"`));
  }

  // 5. Initplan scalar subqueries & missing FK indexes
  assert.match(sql, /\(SELECT auth\.uid\(\)\)/);
  assert.match(sql, /\(SELECT public\.is_owner\(\)\)/);
  assert.match(sql, /\(SELECT public\.is_admin\(\)\)/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS sensor_devices_updated_by_idx/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS simulation_commands_requested_by_idx/);

  // 6. Non-destructive forward migration
  assert.doesNotMatch(sql, /\bDROP TABLE\b/i);
  assert.doesNotMatch(sql, /\bTRUNCATE\b/i);
  assert.doesNotMatch(sql, /\bDROP COLUMN\b/i);
  assert.doesNotMatch(sql, /\bDELETE FROM\b/i);
});
