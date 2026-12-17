-- Supabase security advisor fixes (10 Dec 2026).
--
-- 1. `rls_disabled_in_public` (ERROR): the point-in-time copy of
--    sensor_telemetry was readable and writable by anyone holding the project
--    URL. RLS is enabled with no policies, so only the service role can read
--    it. This is the issue reported in the Supabase security email.
-- 2. `function_search_path_mutable` (WARN): classify_sensor_reading is
--    immutable SQL over its arguments only, so an empty search_path is safe.
-- 3. `touch_sensor_device` is a trigger function. It is never called through
--    /rest/v1/rpc, so anon and signed-in users have no reason to execute it.

alter table public.sensor_telemetry_backup_20261202 enable row level security;

comment on table public.sensor_telemetry_backup_20261202 is
  'Point-in-time copy of sensor_telemetry. RLS enabled with no policies: reachable only by the service role.';

alter function public.classify_sensor_reading(text, double precision) set search_path = '';

revoke execute on function public.touch_sensor_device() from public, anon, authenticated;
