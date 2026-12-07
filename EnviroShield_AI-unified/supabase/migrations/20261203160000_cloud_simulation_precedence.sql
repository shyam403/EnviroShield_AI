-- EnviroShield AI - owner CLOUD SIMULATION takes precedence over device ingest
--
-- Problem: the Renode bridge writes a row every ~2 s. The dashboard shows the
-- newest row, so an owner CLOUD SIMULATION save was replaced within seconds by
-- the next Renode tick, even though the owner had just chosen those values.
--
-- Fix: while a CLOUD SIMULATION row is fresh, device readings are validated and
-- authenticated as before but are not stored. The window is bounded (2 minutes,
-- the same freshness window the app uses before calling a reading STALE), so a
-- running Renode feed resumes on its own and no permanent switch is needed.
--
-- Additive only: no table, row, column, policy or grant is dropped or reset.
-- The function keeps its signature, so existing clients and the bridge work
-- unchanged; a suppressed reading returns accepted = false instead of a row.

CREATE OR REPLACE FUNCTION public.ingest_telemetry(
  p_device_id text,
  p_secret text,
  p_ingest_key text,
  p_water_distance_cm double precision,
  p_earthquake_level double precision,
  p_air_quality double precision,
  p_water_quality double precision,
  p_mode text DEFAULT 'AUTO',
  p_recorded_at timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_device public.device_credentials%ROWTYPE;
  v_row public.sensor_telemetry%ROWTYPE;
  v_cloud public.sensor_telemetry%ROWTYPE;
  v_mode text;
  v_recorded timestamptz;
  v_duplicate boolean := false;
  v_hold constant interval := interval '2 minutes';
BEGIN
  IF p_device_id IS NULL OR length(btrim(p_device_id)) = 0 OR length(p_device_id) > 128 THEN
    RAISE EXCEPTION 'invalid device_id' USING ERRCODE = '22023';
  END IF;
  IF p_ingest_key IS NULL OR length(p_ingest_key) < 8 OR length(p_ingest_key) > 128 THEN
    RAISE EXCEPTION 'invalid ingest_key' USING ERRCODE = '22023';
  END IF;

  IF p_water_distance_cm IS NULL OR p_earthquake_level IS NULL
     OR p_air_quality IS NULL OR p_water_quality IS NULL
     OR NOT (p_water_distance_cm >= 0 AND p_water_distance_cm <= 200)
     OR NOT (p_earthquake_level >= 0 AND p_earthquake_level <= 100)
     OR NOT (p_air_quality >= 0 AND p_air_quality <= 100)
     OR NOT (p_water_quality >= 0 AND p_water_quality <= 100) THEN
    RAISE EXCEPTION 'sensor reading out of range' USING ERRCODE = '22023';
  END IF;

  v_device := public.assert_device(p_device_id, p_secret);

  -- Precedence check: the owner's explicit save wins over automatic ingest.
  SELECT * INTO v_cloud
    FROM public.sensor_telemetry t
   WHERE t.source = 'cloud-simulation'
     AND t.created_at > now() - v_hold
   ORDER BY t.created_at DESC
   LIMIT 1;

  IF v_cloud.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'accepted', false,
      'duplicate', false,
      'reason', 'owner_cloud_simulation_active',
      'cloud_row_id', v_cloud.id,
      'held_until', v_cloud.created_at + v_hold
    );
  END IF;

  v_mode := upper(coalesce(nullif(btrim(p_mode), ''), 'AUTO'));
  IF length(v_mode) > 32 THEN
    v_mode := 'AUTO';
  END IF;

  v_recorded := coalesce(p_recorded_at, now());
  IF v_recorded < now() - interval '7 days' OR v_recorded > now() + interval '5 minutes' THEN
    v_recorded := now();
  END IF;

  INSERT INTO public.sensor_telemetry (
    device_id, water_distance_cm, flood_risk,
    earthquake_level, earthquake_risk,
    air_quality, air_risk,
    water_quality, water_risk,
    mode, created_at, ingest_key, source, simulation, recorded_at
  ) VALUES (
    p_device_id, p_water_distance_cm, public.classify_sensor_reading('flood', p_water_distance_cm),
    p_earthquake_level, public.classify_sensor_reading('earthquake', p_earthquake_level),
    p_air_quality, public.classify_sensor_reading('air', p_air_quality),
    p_water_quality, public.classify_sensor_reading('water', p_water_quality),
    v_mode, v_recorded, p_ingest_key,
    CASE WHEN v_device.simulation THEN 'renode-simulation' ELSE 'device' END,
    v_device.simulation, v_recorded
  )
  ON CONFLICT (device_id, ingest_key) WHERE ingest_key IS NOT NULL DO NOTHING
  RETURNING * INTO v_row;

  IF v_row.id IS NULL THEN
    v_duplicate := true;
    SELECT * INTO v_row
      FROM public.sensor_telemetry t
     WHERE t.device_id = p_device_id AND t.ingest_key = p_ingest_key;
  END IF;

  UPDATE public.device_credentials
     SET last_ingest_at = now()
   WHERE device_id = p_device_id;

  RETURN jsonb_build_object(
    'accepted', true,
    'id', v_row.id,
    'created_at', v_row.created_at,
    'duplicate', v_duplicate,
    'flood_risk', v_row.flood_risk,
    'simulation', v_row.simulation
  );
END;
$$;

COMMENT ON FUNCTION public.ingest_telemetry(text, text, text, double precision, double precision, double precision, double precision, text, timestamptz) IS
  'Device ingestion. Suppresses device rows for 2 minutes after an owner CLOUD SIMULATION snapshot so a live Renode feed cannot overwrite the owner''s save.';
