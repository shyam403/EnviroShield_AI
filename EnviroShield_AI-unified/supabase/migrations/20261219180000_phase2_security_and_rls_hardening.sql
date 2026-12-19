-- EnviroShield AI - Phase-2 Security, Privilege & RLS Performance Hardening
--
-- Strictly additive, idempotent, non-destructive. Must be applied AFTER:
--   1. 20261219120000_flood_only_platform.sql
--   2. 20261219150000_phase2_r1_r2_complete.sql
--
-- Addresses every security and performance finding verified against project
-- jbsshqcvyyzbiuzmxxzf on 2026-12-19:
--   1. Introduces public.verify_device_credentials(text, text) which NEVER
--      selects or returns device_credentials.secret_sha256.
--   2. Updates ingest_flood_telemetry, claim_simulation_command, and
--      finish_simulation_command to call verify_device_credentials with
--      SET search_path = '' (hardened against search_path hijacking).
--   3. Revokes EXECUTE on assert_device, verify_device_credentials,
--      ingest_telemetry, and owner_set_telemetry from PUBLIC, anon, authenticated.
--   4. Revokes EXECUTE on is_owner() from PUBLIC and anon (keeps authenticated,
--      service_role for RLS policies).
--   5. Tightens broad table grants on flood_alerts, hazard_zones, road_closures,
--      shelters, profiles, simulation_commands, and sensor_telemetry_backup_20261202.
--   6. Eliminates Auth RLS initplan warnings by wrapping auth.uid(),
--      public.is_owner(), and public.is_admin() in scalar subqueries (SELECT ...).
--   7. Eliminates multiple permissive SELECT policies on flood_alerts,
--      hazard_zones, road_closures, shelters, and alert_zones by replacing
--      FOR ALL owner policies with explicit FOR INSERT / UPDATE / DELETE policies.
--   8. Adds missing foreign-key indexes on sensor_devices.updated_by and
--      simulation_commands.requested_by.
--
-- Does NOT drop any table, column, or row. Does NOT overwrite existing
-- sensor_devices (ENVIRO-001) or device_credentials rows.

-- ---------------------------------------------------------------------------
-- 1. Minimal device-credential verifier (never exposes secret_sha256)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_device_credentials(
  p_device_id text,
  p_secret text
)
RETURNS TABLE(device_id text, simulation boolean, is_active boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_device_id text;
  v_simulation boolean;
  v_is_active boolean;
  v_hash text;
BEGIN
  IF p_device_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_device_id)) = 0
     OR pg_catalog.length(p_device_id) > 128 THEN
    RAISE EXCEPTION 'device authentication failed' USING ERRCODE = '28000';
  END IF;

  IF p_secret IS NULL OR pg_catalog.length(p_secret) < 16 OR pg_catalog.length(p_secret) > 200 THEN
    RAISE EXCEPTION 'device authentication failed' USING ERRCODE = '28000';
  END IF;

  v_hash := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_secret, 'UTF8')),
    'hex'
  );

  SELECT c.device_id, c.simulation, c.is_active
    INTO v_device_id, v_simulation, v_is_active
    FROM public.device_credentials AS c
   WHERE c.device_id = p_device_id
     AND c.secret_sha256 = v_hash
     AND c.is_active IS TRUE;

  IF v_device_id IS NULL THEN
    RAISE EXCEPTION 'device authentication failed' USING ERRCODE = '28000';
  END IF;

  RETURN QUERY SELECT v_device_id, v_simulation, v_is_active;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_device_credentials(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_device_credentials(text, text) TO service_role;

COMMENT ON FUNCTION public.verify_device_credentials(text, text) IS
  'Internal device secret verifier. Never selects or returns secret_sha256. Callable only by service_role or SECURITY DEFINER owners.';

-- Lock down legacy assert_device so untrusted roles can never call it directly.
REVOKE ALL ON FUNCTION public.assert_device(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_device(text, text) TO service_role;

COMMENT ON FUNCTION public.assert_device(text, text) IS
  'DEPRECATED internal helper returning device_credentials%ROWTYPE. Revoked from PUBLIC/anon/authenticated; prefer verify_device_credentials(text, text).';

-- ---------------------------------------------------------------------------
-- 2. Re-wire device-authenticated RPCs to verify_device_credentials
--    and pin SET search_path = ''
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_simulation_command(p_device_id text, p_secret text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cmd public.simulation_commands%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.verify_device_credentials(p_device_id, p_secret);

  UPDATE public.simulation_commands AS sc
     SET status = 'processing', processed_at = pg_catalog.now()
   WHERE sc.id = (
     SELECT inner_sc.id
       FROM public.simulation_commands AS inner_sc
      WHERE inner_sc.status = 'pending'
      ORDER BY inner_sc.created_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
   )
   RETURNING * INTO v_cmd;

  IF v_cmd.id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_cmd.id,
    'action', v_cmd.action,
    'payload', v_cmd.payload,
    'created_at', v_cmd.created_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_simulation_command(
  p_device_id text,
  p_secret text,
  p_id uuid,
  p_status text,
  p_result text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.verify_device_credentials(p_device_id, p_secret);

  IF p_status IS NULL OR p_status NOT IN ('done', 'failed') THEN
    RAISE EXCEPTION 'invalid status' USING ERRCODE = '22023';
  END IF;

  UPDATE public.simulation_commands AS sc
     SET status = p_status,
         processed_at = pg_catalog.now(),
         result = pg_catalog.left(coalesce(p_result, ''), 500)
   WHERE sc.id = p_id
     AND sc.status = 'processing';

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.ingest_flood_telemetry(
  p_station_id text,
  p_secret text,
  p_ingest_key text,
  p_rainfall_intensity_mm_h double precision,
  p_rainfall_24h_mm double precision,
  p_rainfall_72h_mm double precision,
  p_river_water_level_m double precision,
  p_water_level_rise_rate_m_h double precision,
  p_river_discharge_m3_s double precision,
  p_soil_moisture_pct double precision,
  p_reservoir_level_m double precision,
  p_reservoir_inflow_m3_s double precision,
  p_reservoir_outflow_m3_s double precision,
  p_latitude double precision,
  p_longitude double precision,
  p_sensor_timestamp timestamptz DEFAULT now(),
  p_mode text DEFAULT 'AUTO',
  p_provenance jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_device_id text;
  v_simulation boolean;
  v_row public.flood_telemetry%ROWTYPE;
  v_cloud public.flood_telemetry%ROWTYPE;
  v_mode text;
  v_timestamp timestamptz;
  v_duplicate boolean := false;
  v_hold constant interval := interval '2 minutes';
BEGIN
  IF p_station_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_station_id)) = 0
     OR pg_catalog.length(p_station_id) > 128 THEN
    RAISE EXCEPTION 'invalid station_id' USING ERRCODE = '22023';
  END IF;
  IF p_ingest_key IS NULL OR pg_catalog.length(p_ingest_key) < 8
     OR pg_catalog.length(p_ingest_key) > 128 THEN
    RAISE EXCEPTION 'invalid ingest_key' USING ERRCODE = '22023';
  END IF;

  IF p_rainfall_intensity_mm_h IS NULL OR p_river_water_level_m IS NULL
     OR p_soil_moisture_pct IS NULL OR p_reservoir_level_m IS NULL THEN
    RAISE EXCEPTION 'required flood reading missing' USING ERRCODE = '22023';
  END IF;

  IF NOT (p_rainfall_intensity_mm_h >= 0 AND p_rainfall_intensity_mm_h <= 500)
     OR NOT (p_river_water_level_m >= 0 AND p_river_water_level_m <= 30)
     OR NOT (p_soil_moisture_pct >= 0 AND p_soil_moisture_pct <= 100)
     OR NOT (p_reservoir_level_m >= 0 AND p_reservoir_level_m <= 50)
     OR (p_rainfall_24h_mm IS NOT NULL AND NOT (p_rainfall_24h_mm >= 0 AND p_rainfall_24h_mm <= 2000))
     OR (p_rainfall_72h_mm IS NOT NULL AND NOT (p_rainfall_72h_mm >= 0 AND p_rainfall_72h_mm <= 4000))
     OR (p_water_level_rise_rate_m_h IS NOT NULL AND NOT (p_water_level_rise_rate_m_h >= -5 AND p_water_level_rise_rate_m_h <= 10))
     OR (p_river_discharge_m3_s IS NOT NULL AND NOT (p_river_discharge_m3_s >= 0 AND p_river_discharge_m3_s <= 10000))
     OR (p_reservoir_inflow_m3_s IS NOT NULL AND NOT (p_reservoir_inflow_m3_s >= 0 AND p_reservoir_inflow_m3_s <= 5000))
     OR (p_reservoir_outflow_m3_s IS NOT NULL AND NOT (p_reservoir_outflow_m3_s >= 0 AND p_reservoir_outflow_m3_s <= 5000))
     OR (p_latitude IS NOT NULL AND NOT (p_latitude >= -90 AND p_latitude <= 90))
     OR (p_longitude IS NOT NULL AND NOT (p_longitude >= -180 AND p_longitude <= 180))
     OR ((p_latitude IS NULL) <> (p_longitude IS NULL)) THEN
    RAISE EXCEPTION 'flood reading out of range' USING ERRCODE = '22023';
  END IF;

  SELECT d.device_id, d.simulation
    INTO v_device_id, v_simulation
    FROM public.verify_device_credentials(p_station_id, p_secret) AS d;

  SELECT * INTO v_cloud
    FROM public.flood_telemetry AS t
   WHERE t.source = 'cloud-simulation'
     AND t.created_at > pg_catalog.now() - v_hold
   ORDER BY t.created_at DESC
   LIMIT 1;

  IF v_cloud.id IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'accepted', false,
      'duplicate', false,
      'reason', 'owner_cloud_simulation_active',
      'cloud_row_id', v_cloud.id,
      'held_until', v_cloud.created_at + v_hold
    );
  END IF;

  INSERT INTO public.sensor_devices (
    device_id, display_name, device_type, is_demo_location,
    latitude, longitude, location_description, is_active
  )
  VALUES (
    v_device_id,
    pg_catalog.left(v_device_id || ' flood station', 80),
    CASE WHEN v_simulation THEN 'simulated' ELSE 'physical' END,
    v_simulation,
    p_latitude, p_longitude,
    CASE WHEN v_simulation THEN 'Simulated flood station registered by device ingestion.'
         ELSE 'Physical flood station registered by device ingestion.' END,
    true
  )
  ON CONFLICT (device_id) DO NOTHING;

  v_mode := pg_catalog.upper(coalesce(nullif(pg_catalog.btrim(p_mode), ''), 'AUTO'));
  IF pg_catalog.length(v_mode) > 32 THEN v_mode := 'AUTO'; END IF;

  v_timestamp := coalesce(p_sensor_timestamp, pg_catalog.now());
  IF v_timestamp < pg_catalog.now() - interval '30 days'
     OR v_timestamp > pg_catalog.now() + interval '5 minutes' THEN
    v_timestamp := pg_catalog.now();
  END IF;

  INSERT INTO public.flood_telemetry (
    station_id, mode,
    rainfall_intensity_mm_h, rainfall_24h_mm, rainfall_72h_mm,
    river_water_level_m, water_level_rise_rate_m_h, river_discharge_m3_s,
    soil_moisture_pct, reservoir_level_m, reservoir_inflow_m3_s, reservoir_outflow_m3_s,
    latitude, longitude, sensor_timestamp, created_at,
    risk_level, provenance, ingest_key, source, simulation
  ) VALUES (
    v_device_id, v_mode,
    p_rainfall_intensity_mm_h, p_rainfall_24h_mm, p_rainfall_72h_mm,
    p_river_water_level_m, p_water_level_rise_rate_m_h, p_river_discharge_m3_s,
    p_soil_moisture_pct, p_reservoir_level_m, p_reservoir_inflow_m3_s, p_reservoir_outflow_m3_s,
    p_latitude, p_longitude, v_timestamp, v_timestamp,
    public.classify_flood_risk(p_river_water_level_m),
    coalesce(p_provenance, '{}'::jsonb),
    p_ingest_key,
    CASE WHEN v_simulation THEN 'renode-simulation' ELSE 'device' END,
    v_simulation
  )
  ON CONFLICT (station_id, ingest_key) WHERE ingest_key IS NOT NULL DO NOTHING
  RETURNING * INTO v_row;

  IF v_row.id IS NULL THEN
    v_duplicate := true;
    SELECT * INTO v_row FROM public.flood_telemetry AS t
     WHERE t.station_id = v_device_id AND t.ingest_key = p_ingest_key;
  END IF;

  UPDATE public.device_credentials
     SET last_ingest_at = pg_catalog.now()
   WHERE device_id = v_device_id;

  RETURN pg_catalog.jsonb_build_object(
    'accepted', true,
    'id', v_row.id,
    'created_at', v_row.created_at,
    'duplicate', v_duplicate,
    'risk_level', v_row.risk_level,
    'simulation', v_row.simulation
  );
END;
$$;

-- Re-assert intended function grants (device-secret RPCs stay callable by bridge).
REVOKE ALL ON FUNCTION public.claim_simulation_command(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_simulation_command(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.finish_simulation_command(text, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.finish_simulation_command(text, text, uuid, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.ingest_flood_telemetry(
  text, text, text, double precision, double precision, double precision, double precision,
  double precision, double precision, double precision, double precision, double precision, double precision,
  double precision, double precision, timestamptz, text, jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ingest_flood_telemetry(
  text, text, text, double precision, double precision, double precision, double precision,
  double precision, double precision, double precision, double precision, double precision, double precision,
  double precision, double precision, timestamptz, text, jsonb
) TO anon, authenticated, service_role;

-- Harden helper RPCs: revoke PUBLIC/anon from is_owner() so it matches is_admin().
REVOKE ALL ON FUNCTION public.is_owner() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_owner() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

-- Re-assert legacy RPC revocations (defense in depth).
REVOKE ALL ON FUNCTION public.ingest_telemetry(text, text, text, double precision, double precision, double precision, double precision, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.owner_set_telemetry(double precision, double precision, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.promote_owner(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_owner(text) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Tighten broad table grant surfaces (defense in depth behind RLS)
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.sensor_telemetry_backup_20261202 FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.sensor_telemetry_backup_20261202 TO service_role;

REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

REVOKE ALL ON public.simulation_commands FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.simulation_commands TO authenticated;
GRANT ALL ON public.simulation_commands TO service_role;

REVOKE ALL ON public.flood_alerts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.flood_alerts TO authenticated;
GRANT ALL ON public.flood_alerts TO service_role;

REVOKE ALL ON public.hazard_zones FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.hazard_zones TO authenticated;
GRANT ALL ON public.hazard_zones TO service_role;

REVOKE ALL ON public.road_closures FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.road_closures TO authenticated;
GRANT ALL ON public.road_closures TO service_role;

REVOKE ALL ON public.shelters FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shelters TO authenticated;
GRANT ALL ON public.shelters TO service_role;

REVOKE ALL ON public.alert_zones FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.alert_zones TO authenticated;
GRANT ALL ON public.alert_zones TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Eliminate multiple permissive SELECT policies & optimize RLS initplans
-- ---------------------------------------------------------------------------
-- flood_alerts
DROP POLICY IF EXISTS "flood_alerts owner write" ON public.flood_alerts;
DROP POLICY IF EXISTS "flood_alerts owner insert" ON public.flood_alerts;
DROP POLICY IF EXISTS "flood_alerts owner update" ON public.flood_alerts;
DROP POLICY IF EXISTS "flood_alerts owner delete" ON public.flood_alerts;
CREATE POLICY "flood_alerts owner insert" ON public.flood_alerts
  FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "flood_alerts owner update" ON public.flood_alerts
  FOR UPDATE TO authenticated USING ((SELECT public.is_owner())) WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "flood_alerts owner delete" ON public.flood_alerts
  FOR DELETE TO authenticated USING ((SELECT public.is_owner()));

-- hazard_zones
DROP POLICY IF EXISTS "hazard_zones owner write" ON public.hazard_zones;
DROP POLICY IF EXISTS "hazard_zones owner insert" ON public.hazard_zones;
DROP POLICY IF EXISTS "hazard_zones owner update" ON public.hazard_zones;
DROP POLICY IF EXISTS "hazard_zones owner delete" ON public.hazard_zones;
CREATE POLICY "hazard_zones owner insert" ON public.hazard_zones
  FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "hazard_zones owner update" ON public.hazard_zones
  FOR UPDATE TO authenticated USING ((SELECT public.is_owner())) WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "hazard_zones owner delete" ON public.hazard_zones
  FOR DELETE TO authenticated USING ((SELECT public.is_owner()));

-- road_closures
DROP POLICY IF EXISTS "road_closures owner write" ON public.road_closures;
DROP POLICY IF EXISTS "road_closures owner insert" ON public.road_closures;
DROP POLICY IF EXISTS "road_closures owner update" ON public.road_closures;
DROP POLICY IF EXISTS "road_closures owner delete" ON public.road_closures;
CREATE POLICY "road_closures owner insert" ON public.road_closures
  FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "road_closures owner update" ON public.road_closures
  FOR UPDATE TO authenticated USING ((SELECT public.is_owner())) WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "road_closures owner delete" ON public.road_closures
  FOR DELETE TO authenticated USING ((SELECT public.is_owner()));

-- shelters
DROP POLICY IF EXISTS "shelters owner write" ON public.shelters;
DROP POLICY IF EXISTS "shelters owner insert" ON public.shelters;
DROP POLICY IF EXISTS "shelters owner update" ON public.shelters;
DROP POLICY IF EXISTS "shelters owner delete" ON public.shelters;
CREATE POLICY "shelters owner insert" ON public.shelters
  FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "shelters owner update" ON public.shelters
  FOR UPDATE TO authenticated USING ((SELECT public.is_owner())) WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "shelters owner delete" ON public.shelters
  FOR DELETE TO authenticated USING ((SELECT public.is_owner()));

-- alert_zones
DROP POLICY IF EXISTS "alert_zones owner manage" ON public.alert_zones;
DROP POLICY IF EXISTS "alert_zones owner insert" ON public.alert_zones;
DROP POLICY IF EXISTS "alert_zones owner update" ON public.alert_zones;
DROP POLICY IF EXISTS "alert_zones owner delete" ON public.alert_zones;
CREATE POLICY "alert_zones owner insert" ON public.alert_zones
  FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "alert_zones owner update" ON public.alert_zones
  FOR UPDATE TO authenticated USING ((SELECT public.is_owner())) WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "alert_zones owner delete" ON public.alert_zones
  FOR DELETE TO authenticated USING ((SELECT public.is_owner()));

-- sensor_devices (initplan optimization)
DROP POLICY IF EXISTS "sensor_devices owner insert" ON public.sensor_devices;
DROP POLICY IF EXISTS "sensor_devices owner update" ON public.sensor_devices;
DROP POLICY IF EXISTS "sensor_devices owner delete" ON public.sensor_devices;
CREATE POLICY "sensor_devices owner insert" ON public.sensor_devices
  FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "sensor_devices owner update" ON public.sensor_devices
  FOR UPDATE TO authenticated USING ((SELECT public.is_owner())) WITH CHECK ((SELECT public.is_owner()));
CREATE POLICY "sensor_devices owner delete" ON public.sensor_devices
  FOR DELETE TO authenticated USING ((SELECT public.is_owner()));

-- profiles, simulation_commands, security_audit_logs, private locations, SOS, profiles, alert_deliveries
DROP POLICY IF EXISTS "profiles read own or owner" ON public.profiles;
CREATE POLICY "profiles read own or owner" ON public.profiles
  FOR SELECT TO authenticated
  USING (id = (SELECT auth.uid()) OR (SELECT public.is_owner()));

DROP POLICY IF EXISTS "simulation_commands owner read" ON public.simulation_commands;
CREATE POLICY "simulation_commands owner read" ON public.simulation_commands
  FOR SELECT TO authenticated
  USING ((SELECT public.is_owner()));

DROP POLICY IF EXISTS "simulation_commands owner insert" ON public.simulation_commands;
CREATE POLICY "simulation_commands owner insert" ON public.simulation_commands
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_owner()) AND requested_by = (SELECT auth.uid()));

DROP POLICY IF EXISTS "security_audit_logs admin read" ON public.security_audit_logs;
CREATE POLICY "security_audit_logs admin read" ON public.security_audit_logs
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "user_locations read own" ON public.user_locations;
CREATE POLICY "user_locations read own" ON public.user_locations
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "user_location_history read own" ON public.user_location_history;
CREATE POLICY "user_location_history read own" ON public.user_location_history
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "sos_events read own" ON public.sos_events;
CREATE POLICY "sos_events read own" ON public.sos_events
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "user_profiles read own" ON public.user_profiles;
CREATE POLICY "user_profiles read own" ON public.user_profiles
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "alert_deliveries own read" ON public.alert_deliveries;
CREATE POLICY "alert_deliveries own read" ON public.alert_deliveries
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.is_owner()));

-- ---------------------------------------------------------------------------
-- 5. Add missing foreign-key covering indexes
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS sensor_devices_updated_by_idx
  ON public.sensor_devices (updated_by);

CREATE INDEX IF NOT EXISTS simulation_commands_requested_by_idx
  ON public.simulation_commands (requested_by);

-- ---------------------------------------------------------------------------
-- ROLLBACK (manual reference only - prefer restoring pre-migration snapshot):
--   Restore prior function bodies from 20261202150000 and 20261219120000.
--   DROP INDEX IF EXISTS public.simulation_commands_requested_by_idx;
--   DROP INDEX IF EXISTS public.sensor_devices_updated_by_idx;
--   DROP FUNCTION IF EXISTS public.verify_device_credentials(text, text);
-- ---------------------------------------------------------------------------
