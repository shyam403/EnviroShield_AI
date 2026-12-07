-- EnviroShield AI - cloud-controlled simulation (owner only)
-- Additive only: no table, row, column or policy is dropped, truncated or reset.
-- Existing telemetry rows and the Renode device-ingestion path stay intact.

-- ---------------------------------------------------------------------------
-- 1. One canonical classifier, mirroring shared/risk_thresholds.json (v1)
-- ---------------------------------------------------------------------------
-- Thresholds are NOT re-invented here: these are exactly the values in
-- shared/risk_thresholds.json and its generated module
-- frontend/src/lib/risk-thresholds.generated.ts:
--   flood  lower-is-worse  critical <= 8, high <= 12, medium <= 20   (0..200 cm)
--   air    lower-is-worse  high <= 54, medium <= 69                  (0..100 %)
--   water  lower-is-worse  high <= 64, medium <= 79                  (0..100 %)
--   quake  higher-is-worse high >= 25, medium >= 18                  (0..100)
-- Keeping one function means the owner path and the device path cannot drift.
CREATE OR REPLACE FUNCTION public.classify_sensor_reading(p_sensor text, p_value double precision)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE lower(p_sensor)
    WHEN 'flood' THEN CASE
      WHEN p_value <= 8 THEN 'CRITICAL'
      WHEN p_value <= 12 THEN 'HIGH'
      WHEN p_value <= 20 THEN 'MEDIUM'
      ELSE 'LOW' END
    WHEN 'air' THEN CASE
      WHEN p_value <= 54 THEN 'HIGH'
      WHEN p_value <= 69 THEN 'MEDIUM'
      ELSE 'LOW' END
    WHEN 'water' THEN CASE
      WHEN p_value <= 64 THEN 'HIGH'
      WHEN p_value <= 79 THEN 'MEDIUM'
      ELSE 'LOW' END
    WHEN 'earthquake' THEN CASE
      WHEN p_value >= 25 THEN 'HIGH'
      WHEN p_value >= 18 THEN 'MEDIUM'
      ELSE 'LOW' END
    ELSE NULL END;
$$;

REVOKE ALL ON FUNCTION public.classify_sensor_reading(text, double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.classify_sensor_reading(text, double precision) TO authenticated, service_role;

COMMENT ON FUNCTION public.classify_sensor_reading(text, double precision) IS
  'Canonical EnviroShield risk classifier. Mirrors shared/risk_thresholds.json v1.';

-- ---------------------------------------------------------------------------
-- 2. Device ingestion keeps its behaviour but now uses the shared classifier
-- ---------------------------------------------------------------------------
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
  v_mode text;
  v_recorded timestamptz;
  v_duplicate boolean := false;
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
    'id', v_row.id,
    'created_at', v_row.created_at,
    'duplicate', v_duplicate,
    'flood_risk', v_row.flood_risk,
    'simulation', v_row.simulation
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Owner-authorized cloud simulation snapshot
-- ---------------------------------------------------------------------------
-- The role is checked on the server from auth.uid(); a viewer calling this RPC
-- directly (even with the publishable key and a valid session) is rejected.
-- Values are always stored as simulation = true and source = 'cloud-simulation'
-- so manually entered readings can never be presented as physical sensors.
CREATE OR REPLACE FUNCTION public.owner_set_telemetry(
  p_water_distance_cm double precision,
  p_earthquake_level double precision,
  p_air_quality double precision,
  p_water_quality double precision
)
RETURNS public.sensor_telemetry
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.sensor_telemetry%ROWTYPE;
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '28000';
  END IF;

  IF NOT public.is_owner() THEN
    RAISE EXCEPTION 'owner role required' USING ERRCODE = '42501';
  END IF;

  IF p_water_distance_cm IS NULL OR p_earthquake_level IS NULL
     OR p_air_quality IS NULL OR p_water_quality IS NULL
     OR NOT (p_water_distance_cm >= 0 AND p_water_distance_cm <= 200)
     OR NOT (p_earthquake_level >= 0 AND p_earthquake_level <= 100)
     OR NOT (p_air_quality >= 0 AND p_air_quality <= 100)
     OR NOT (p_water_quality >= 0 AND p_water_quality <= 100) THEN
    RAISE EXCEPTION 'sensor reading out of range' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.sensor_telemetry (
    device_id, water_distance_cm, flood_risk,
    earthquake_level, earthquake_risk,
    air_quality, air_risk,
    water_quality, water_risk,
    mode, created_at, ingest_key, source, simulation, recorded_at
  ) VALUES (
    'ENVIRO-001',
    p_water_distance_cm, public.classify_sensor_reading('flood', p_water_distance_cm),
    p_earthquake_level, public.classify_sensor_reading('earthquake', p_earthquake_level),
    p_air_quality, public.classify_sensor_reading('air', p_air_quality),
    p_water_quality, public.classify_sensor_reading('water', p_water_quality),
    'CLOUD', now(), gen_random_uuid()::text, 'cloud-simulation', true, now()
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.owner_set_telemetry(double precision, double precision, double precision, double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owner_set_telemetry(double precision, double precision, double precision, double precision) TO authenticated;

COMMENT ON FUNCTION public.owner_set_telemetry(double precision, double precision, double precision, double precision) IS
  'Owner-only: stores a CLOUD SIMULATION telemetry snapshot. Rejects viewers server-side.';

-- ---------------------------------------------------------------------------
-- 4. Confirm client write paths stay closed on the telemetry table itself
-- ---------------------------------------------------------------------------
-- (Idempotent re-assertion; RLS was already enabled by the previous migration.)
ALTER TABLE public.sensor_telemetry ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.sensor_telemetry FROM anon, authenticated;
GRANT SELECT ON public.sensor_telemetry TO authenticated;
