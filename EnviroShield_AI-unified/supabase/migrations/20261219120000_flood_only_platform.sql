-- EnviroShield AI - Flood-only platform schema
--
-- Additive and repeatable. Existing authentication, profiles, role mapping
-- (owner = Admin, viewer = Citizen), location privacy, SOS, audit logs and
-- RLS policies are preserved. The old pollution/earthquake telemetry table is
-- left in place as a read-only legacy archive (no data is dropped) but its
-- client RPCs and Realtime feed are disabled because the application no longer
-- reads or writes it.
--
-- Flood risk thresholds are CONFIGURABLE LOCAL OPERATIONAL THRESHOLDS from
-- shared/risk_thresholds.json v2 (not official river danger levels).

-- ---------------------------------------------------------------------------
-- 1. Flood risk classifier (mirrors shared/risk_thresholds.json v2)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.classify_flood_risk(p_level_m double precision)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_level_m IS NULL OR p_level_m < 0 OR p_level_m > 30 THEN NULL
    WHEN p_level_m >= 8 THEN 'CRITICAL'
    WHEN p_level_m >= 6 THEN 'HIGH'
    WHEN p_level_m >= 4.5 THEN 'MODERATE'
    WHEN p_level_m >= 3 THEN 'LOW'
    ELSE 'NORMAL' END;
$$;

REVOKE ALL ON FUNCTION public.classify_flood_risk(double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.classify_flood_risk(double precision) TO authenticated, service_role;

COMMENT ON FUNCTION public.classify_flood_risk(double precision) IS
  'Flood risk from river water level (m). Mirrors shared/risk_thresholds.json v2. Configurable local operational thresholds, not official danger levels.';

ALTER TABLE public.sensor_devices
  ADD COLUMN IF NOT EXISTS region text NOT NULL DEFAULT 'Kakinada District / Godavari Basin (simulated)';

COMMENT ON COLUMN public.sensor_devices.region IS
  'Monitoring region label for the flood station registry.';

-- ---------------------------------------------------------------------------
-- 2. Flood telemetry table (canonical contract: shared/flood_telemetry_contract.json)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.flood_telemetry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id text NOT NULL CHECK (char_length(btrim(station_id)) BETWEEN 1 AND 128),
  station_name text,
  mode text NOT NULL DEFAULT 'AUTO' CHECK (char_length(mode) <= 32),
  rainfall_intensity_mm_h double precision NOT NULL CHECK (rainfall_intensity_mm_h >= 0 AND rainfall_intensity_mm_h <= 500),
  rainfall_24h_mm double precision CHECK (rainfall_24h_mm IS NULL OR (rainfall_24h_mm >= 0 AND rainfall_24h_mm <= 2000)),
  rainfall_72h_mm double precision CHECK (rainfall_72h_mm IS NULL OR (rainfall_72h_mm >= 0 AND rainfall_72h_mm <= 4000)),
  river_water_level_m double precision NOT NULL CHECK (river_water_level_m >= 0 AND river_water_level_m <= 30),
  water_level_rise_rate_m_h double precision CHECK (water_level_rise_rate_m_h IS NULL OR (water_level_rise_rate_m_h >= -5 AND water_level_rise_rate_m_h <= 10)),
  river_discharge_m3_s double precision CHECK (river_discharge_m3_s IS NULL OR (river_discharge_m3_s >= 0 AND river_discharge_m3_s <= 10000)),
  soil_moisture_pct double precision NOT NULL CHECK (soil_moisture_pct >= 0 AND soil_moisture_pct <= 100),
  reservoir_level_m double precision NOT NULL CHECK (reservoir_level_m >= 0 AND reservoir_level_m <= 50),
  reservoir_inflow_m3_s double precision CHECK (reservoir_inflow_m3_s IS NULL OR (reservoir_inflow_m3_s >= 0 AND reservoir_inflow_m3_s <= 5000)),
  reservoir_outflow_m3_s double precision CHECK (reservoir_outflow_m3_s IS NULL OR (reservoir_outflow_m3_s >= 0 AND reservoir_outflow_m3_s <= 5000)),
  latitude double precision CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude double precision CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  sensor_timestamp timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  risk_level text NOT NULL CHECK (risk_level IN ('NORMAL', 'LOW', 'MODERATE', 'HIGH', 'CRITICAL')),
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  ingest_key text,
  source text NOT NULL DEFAULT 'unknown',
  simulation boolean NOT NULL DEFAULT true,
  CONSTRAINT flood_telemetry_coordinate_pair CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CONSTRAINT flood_telemetry_station_fkey FOREIGN KEY (station_id)
    REFERENCES public.sensor_devices (device_id) ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS flood_telemetry_station_ingest_key_uidx
  ON public.flood_telemetry (station_id, ingest_key) WHERE ingest_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS flood_telemetry_station_time_idx
  ON public.flood_telemetry (station_id, sensor_timestamp DESC);
CREATE INDEX IF NOT EXISTS flood_telemetry_created_idx
  ON public.flood_telemetry (created_at DESC);
CREATE INDEX IF NOT EXISTS flood_telemetry_risk_idx
  ON public.flood_telemetry (risk_level);

COMMENT ON TABLE public.flood_telemetry IS
  'Canonical flood-only telemetry. One row per reading from Renode simulation, owner cloud simulation or a future physical station. Missing readings stay NULL and are never fabricated.';

ALTER TABLE public.flood_telemetry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.flood_telemetry FROM PUBLIC, anon;
GRANT SELECT ON public.flood_telemetry TO authenticated;
GRANT ALL ON public.flood_telemetry TO service_role;

DROP POLICY IF EXISTS "flood_telemetry signed-in read" ON public.flood_telemetry;
CREATE POLICY "flood_telemetry signed-in read"
  ON public.flood_telemetry FOR SELECT TO authenticated USING (true);

-- ---------------------------------------------------------------------------
-- 3. Flood prediction table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.flood_predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id text NOT NULL REFERENCES public.sensor_devices (device_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  horizon_hours integer NOT NULL CHECK (horizon_hours IN (6, 12, 24, 48)),
  flood_probability_pct double precision CHECK (flood_probability_pct IS NULL OR (flood_probability_pct >= 0 AND flood_probability_pct <= 100)),
  risk_category text CHECK (risk_category IS NULL OR risk_category IN ('NORMAL', 'LOW', 'MODERATE', 'HIGH', 'CRITICAL')),
  warning_status text NOT NULL DEFAULT 'UNAVAILABLE' CHECK (warning_status IN ('NONE', 'WATCH', 'WARNING', 'CRITICAL', 'UNAVAILABLE')),
  model_name text NOT NULL DEFAULT 'none',
  model_version text,
  model_status text NOT NULL DEFAULT 'not_trained' CHECK (model_status IN ('trained', 'not_trained', 'synthetic_test')),
  calibrated boolean NOT NULL DEFAULT false,
  model_confidence double precision CHECK (model_confidence IS NULL OR (model_confidence >= 0 AND model_confidence <= 1)),
  contributing_parameters jsonb NOT NULL DEFAULT '[]'::jsonb,
  input_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  trigger_telemetry_id uuid REFERENCES public.flood_telemetry (id) ON DELETE SET NULL,
  predicted_for timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS flood_predictions_station_created_idx
  ON public.flood_predictions (station_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS flood_predictions_latest_uidx
  ON public.flood_predictions (station_id, horizon_hours, created_at);

COMMENT ON TABLE public.flood_predictions IS
  'AI flood predictions. Rows are only written by the backend service role. A row with model_status = not_trained and NULL probability means no trained model exists; the UI must show that honestly.';

ALTER TABLE public.flood_predictions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.flood_predictions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.flood_predictions TO authenticated;
GRANT ALL ON public.flood_predictions TO service_role;

DROP POLICY IF EXISTS "flood_predictions signed-in read" ON public.flood_predictions;
CREATE POLICY "flood_predictions signed-in read"
  ON public.flood_predictions FOR SELECT TO authenticated USING (true);

-- ---------------------------------------------------------------------------
-- 4. Extend flood_alerts with traceability + deduplication (existing RLS kept)
-- ---------------------------------------------------------------------------
ALTER TABLE public.flood_alerts
  ADD COLUMN IF NOT EXISTS station_id text REFERENCES public.sensor_devices (device_id) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS risk_level text CHECK (risk_level IS NULL OR risk_level IN ('NORMAL', 'LOW', 'MODERATE', 'HIGH', 'CRITICAL')),
  ADD COLUMN IF NOT EXISTS trigger_type text CHECK (trigger_type IS NULL OR trigger_type IN ('measurement', 'prediction')),
  ADD COLUMN IF NOT EXISTS trigger_telemetry_id uuid REFERENCES public.flood_telemetry (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS trigger_prediction_id uuid REFERENCES public.flood_predictions (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS contributing_parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS dedup_key text,
  ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;

-- Non-partial unique index on purpose: PostgREST upserts use on_conflict=dedup_key
-- and cannot express a partial-index WHERE predicate. In PostgreSQL a unique
-- index allows multiple NULL dedup_key values, so legacy alert rows are safe.
CREATE UNIQUE INDEX IF NOT EXISTS flood_alerts_dedup_key_uidx
  ON public.flood_alerts (dedup_key);
CREATE INDEX IF NOT EXISTS flood_alerts_station_issued_idx
  ON public.flood_alerts (station_id, issued_at DESC);

-- ---------------------------------------------------------------------------
-- 5. Automatic measurement alerts from thresholds, traceable and deduplicated
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_flood_alert_for_telemetry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_severity text;
  v_title text;
  v_message text;
  v_bucket text;
BEGIN
  IF NEW.risk_level NOT IN ('MODERATE', 'HIGH', 'CRITICAL') THEN
    RETURN NEW;
  END IF;

  v_severity := CASE NEW.risk_level
    WHEN 'CRITICAL' THEN 'severe'
    WHEN 'HIGH' THEN 'warning'
    ELSE 'watch' END;
  v_title := CASE NEW.risk_level
    WHEN 'CRITICAL' THEN 'Critical flood risk - ' || NEW.station_id
    WHEN 'HIGH' THEN 'High flood risk - ' || NEW.station_id
    ELSE 'Moderate flood watch - ' || NEW.station_id END;
  v_message := format(
    'River water level is %.2f m at station %s (rainfall %.1f mm/h, soil moisture %.0f%%, reservoir %.2f m). Risk level: %s. Simulated/configured threshold alert.',
    NEW.river_water_level_m, NEW.station_id, NEW.rainfall_intensity_mm_h,
    NEW.soil_moisture_pct, NEW.reservoir_level_m, NEW.risk_level
  );
  v_bucket := to_char(date_trunc('hour', NEW.sensor_timestamp), 'YYYYMMDDHH24');

  INSERT INTO public.flood_alerts (
    title, message, severity, area, water_level_m, source, issued_at, updated_at,
    station_id, risk_level, trigger_type, trigger_telemetry_id,
    contributing_parameters, dedup_key, active
  ) VALUES (
    v_title, v_message, v_severity, 'Kakinada District / Godavari Basin', NEW.river_water_level_m,
    'EnviroShield flood threshold engine', now(), now(),
    NEW.station_id, NEW.risk_level, 'measurement', NEW.id,
    jsonb_build_object(
      'river_water_level_m', NEW.river_water_level_m,
      'rainfall_intensity_mm_h', NEW.rainfall_intensity_mm_h,
      'soil_moisture_pct', NEW.soil_moisture_pct,
      'reservoir_level_m', NEW.reservoir_level_m,
      'reading_simulation', NEW.simulation
    ),
    NEW.station_id || ':' || NEW.risk_level || ':' || v_bucket, true
  )
  ON CONFLICT (dedup_key) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.create_flood_alert_for_telemetry() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS flood_telemetry_create_alert ON public.flood_telemetry;
CREATE TRIGGER flood_telemetry_create_alert
  AFTER INSERT ON public.flood_telemetry
  FOR EACH ROW EXECUTE FUNCTION public.create_flood_alert_for_telemetry();

-- ---------------------------------------------------------------------------
-- 6. Secure device ingestion RPC (bridge -> Supabase)
-- ---------------------------------------------------------------------------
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
SET search_path = public, pg_temp
AS $$
DECLARE
  v_device public.device_credentials%ROWTYPE;
  v_row public.flood_telemetry%ROWTYPE;
  v_cloud public.flood_telemetry%ROWTYPE;
  v_mode text;
  v_timestamp timestamptz;
  v_duplicate boolean := false;
  v_hold constant interval := interval '2 minutes';
BEGIN
  IF p_station_id IS NULL OR length(btrim(p_station_id)) = 0 OR length(p_station_id) > 128 THEN
    RAISE EXCEPTION 'invalid station_id' USING ERRCODE = '22023';
  END IF;
  IF p_ingest_key IS NULL OR length(p_ingest_key) < 8 OR length(p_ingest_key) > 128 THEN
    RAISE EXCEPTION 'invalid ingest_key' USING ERRCODE = '22023';
  END IF;

  -- Required direct-sensor fields must be present. Derived/external fields may be NULL.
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

  v_device := public.assert_device(p_station_id, p_secret);

  SELECT * INTO v_cloud
    FROM public.flood_telemetry t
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

  -- Ensure the station exists in the registry. Device credentials are trusted,
  -- so a new device_id creates a simulated station only when its credential says so.
  INSERT INTO public.sensor_devices (device_id, display_name, device_type, is_demo_location, latitude, longitude, location_description, is_active)
  VALUES (
    p_station_id,
    left(p_station_id || ' flood station', 80),
    CASE WHEN v_device.simulation THEN 'simulated' ELSE 'physical' END,
    v_device.simulation,
    p_latitude, p_longitude,
    CASE WHEN v_device.simulation THEN 'Simulated flood station registered by device ingestion.' ELSE 'Physical flood station registered by device ingestion.' END,
    true
  )
  ON CONFLICT (device_id) DO NOTHING;

  v_mode := upper(coalesce(nullif(btrim(p_mode), ''), 'AUTO'));
  IF length(v_mode) > 32 THEN v_mode := 'AUTO'; END IF;

  v_timestamp := coalesce(p_sensor_timestamp, now());
  IF v_timestamp < now() - interval '30 days' OR v_timestamp > now() + interval '5 minutes' THEN
    v_timestamp := now();
  END IF;

  INSERT INTO public.flood_telemetry (
    station_id, mode,
    rainfall_intensity_mm_h, rainfall_24h_mm, rainfall_72h_mm,
    river_water_level_m, water_level_rise_rate_m_h, river_discharge_m3_s,
    soil_moisture_pct, reservoir_level_m, reservoir_inflow_m3_s, reservoir_outflow_m3_s,
    latitude, longitude, sensor_timestamp, created_at,
    risk_level, provenance, ingest_key, source, simulation
  ) VALUES (
    p_station_id, v_mode,
    p_rainfall_intensity_mm_h, p_rainfall_24h_mm, p_rainfall_72h_mm,
    p_river_water_level_m, p_water_level_rise_rate_m_h, p_river_discharge_m3_s,
    p_soil_moisture_pct, p_reservoir_level_m, p_reservoir_inflow_m3_s, p_reservoir_outflow_m3_s,
    p_latitude, p_longitude, v_timestamp, v_timestamp,
    public.classify_flood_risk(p_river_water_level_m),
    coalesce(p_provenance, '{}'::jsonb),
    p_ingest_key,
    CASE WHEN v_device.simulation THEN 'renode-simulation' ELSE 'device' END,
    v_device.simulation
  )
  ON CONFLICT (station_id, ingest_key) WHERE ingest_key IS NOT NULL DO NOTHING
  RETURNING * INTO v_row;

  IF v_row.id IS NULL THEN
    v_duplicate := true;
    SELECT * INTO v_row FROM public.flood_telemetry t
     WHERE t.station_id = p_station_id AND t.ingest_key = p_ingest_key;
  END IF;

  UPDATE public.device_credentials SET last_ingest_at = now() WHERE device_id = p_station_id;

  RETURN jsonb_build_object(
    'accepted', true,
    'id', v_row.id,
    'created_at', v_row.created_at,
    'duplicate', v_duplicate,
    'risk_level', v_row.risk_level,
    'simulation', v_row.simulation
  );
END;
$$;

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

-- ---------------------------------------------------------------------------
-- 7. Owner cloud simulation RPC (flood-only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.owner_set_flood_telemetry(
  p_rainfall_intensity_mm_h double precision,
  p_river_water_level_m double precision,
  p_water_level_rise_rate_m_h double precision DEFAULT NULL,
  p_soil_moisture_pct double precision DEFAULT NULL,
  p_reservoir_level_m double precision DEFAULT NULL,
  p_station_id text DEFAULT 'ENVIRO-001'
)
RETURNS public.flood_telemetry
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.flood_telemetry%ROWTYPE;
  v_uid uuid := auth.uid();
  v_name text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.is_owner() THEN
    RAISE EXCEPTION 'owner role required' USING ERRCODE = '42501';
  END IF;

  IF p_rainfall_intensity_mm_h IS NULL OR p_river_water_level_m IS NULL
     OR p_soil_moisture_pct IS NULL OR p_reservoir_level_m IS NULL
     OR NOT (p_rainfall_intensity_mm_h >= 0 AND p_rainfall_intensity_mm_h <= 500)
     OR NOT (p_river_water_level_m >= 0 AND p_river_water_level_m <= 30)
     OR NOT (p_soil_moisture_pct >= 0 AND p_soil_moisture_pct <= 100)
     OR NOT (p_reservoir_level_m >= 0 AND p_reservoir_level_m <= 50)
     OR (p_water_level_rise_rate_m_h IS NOT NULL AND NOT (p_water_level_rise_rate_m_h >= -5 AND p_water_level_rise_rate_m_h <= 10)) THEN
    RAISE EXCEPTION 'flood reading out of range' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.sensor_devices WHERE device_id = p_station_id) THEN
    RAISE EXCEPTION 'unknown station' USING ERRCODE = '22023';
  END IF;

  SELECT display_name INTO v_name FROM public.sensor_devices WHERE device_id = p_station_id;

  INSERT INTO public.flood_telemetry (
    station_id, station_name, mode,
    rainfall_intensity_mm_h, rainfall_24h_mm, rainfall_72h_mm,
    river_water_level_m, water_level_rise_rate_m_h, river_discharge_m3_s,
    soil_moisture_pct, reservoir_level_m, reservoir_inflow_m3_s, reservoir_outflow_m3_s,
    latitude, longitude, sensor_timestamp, created_at,
    risk_level, provenance, ingest_key, source, simulation
  ) VALUES (
    p_station_id, v_name, 'CLOUD',
    p_rainfall_intensity_mm_h, NULL, NULL,
    p_river_water_level_m, p_water_level_rise_rate_m_h, NULL,
    p_soil_moisture_pct, p_reservoir_level_m, NULL, NULL,
    NULL, NULL, now(), now(),
    public.classify_flood_risk(p_river_water_level_m),
    jsonb_build_object(
      'rainfall_intensity_mm_h', 'simulated_direct_sensor',
      'river_water_level_m', 'simulated_direct_sensor',
      'water_level_rise_rate_m_h', CASE WHEN p_water_level_rise_rate_m_h IS NULL THEN NULL ELSE 'derived' END,
      'soil_moisture_pct', 'simulated_direct_sensor',
      'reservoir_level_m', 'simulated_direct_sensor'
    ),
    gen_random_uuid()::text, 'cloud-simulation', true
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.owner_set_flood_telemetry(double precision, double precision, double precision, double precision, double precision, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owner_set_flood_telemetry(double precision, double precision, double precision, double precision, double precision, text) TO authenticated;

COMMENT ON FUNCTION public.owner_set_flood_telemetry(double precision, double precision, double precision, double precision, double precision, text) IS
  'Owner-only flood cloud simulation snapshot. Stored as simulation = true and source = cloud-simulation. Rejects citizens server-side.';

-- ---------------------------------------------------------------------------
-- 8. Retire obsolete monitoring paths without deleting data
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.ingest_telemetry(text, text, text, double precision, double precision, double precision, double precision, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.owner_set_telemetry(double precision, double precision, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.sensor_telemetry FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.sensor_telemetry FROM service_role;

COMMENT ON TABLE public.sensor_telemetry IS
  'DEPRECATED legacy pollution/earthquake telemetry archive (kept for historical rows only). Not readable or writable by clients; the flood pipeline uses public.flood_telemetry.';

DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.sensor_telemetry;
  EXCEPTION WHEN undefined_object THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'flood_telemetry') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.flood_telemetry;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'flood_predictions') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.flood_predictions;
  END IF;
END;
$$;
