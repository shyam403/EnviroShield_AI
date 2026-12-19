-- EnviroShield AI - Phase-2 R1 & R2 additive migration
--
-- Fully additive and reversible. Does NOT drop, rename, truncate, or weaken
-- any existing table, RLS policy, RBAC function, migration, or audit trail.
--
-- Adds:
--   1. public.weather_observations  (Open-Meteo live/forecast weather data)
--   2. public.earthquake_events     (USGS Earthquake API - isolated from flood_telemetry!)
--   3. public.alert_zones           (Admin-managed monitoring zones & alert radii)
--   4. public.alert_deliveries      (Delivery timestamps & latency audit, NO raw GPS!)
--   5. Structured i18n alert fields on public.flood_alerts (alert_code, alert_params, hazard_type, zone_id)
--   6. Timestamp indexes for fast 30-day alert history pagination
--   7. Updated create_flood_alert_for_telemetry() trigger populating structured i18n codes
--   8. Idempotent Realtime publication registration for weather_observations & earthquake_events

-- ---------------------------------------------------------------------------
-- 1. Weather observations (separate from simulated firmware rainfall)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.weather_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region_id text NOT NULL DEFAULT 'east-godavari',
  location_name text NOT NULL DEFAULT 'East Godavari / Kakinada',
  latitude double precision NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude double precision NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  observed_at timestamptz NOT NULL,
  rainfall_intensity_mm_h double precision CHECK (rainfall_intensity_mm_h IS NULL OR (rainfall_intensity_mm_h >= 0 AND rainfall_intensity_mm_h <= 500)),
  rainfall_24h_mm double precision CHECK (rainfall_24h_mm IS NULL OR (rainfall_24h_mm >= 0 AND rainfall_24h_mm <= 2000)),
  temperature_c double precision CHECK (temperature_c IS NULL OR (temperature_c >= -20 AND temperature_c <= 60)),
  humidity_pct double precision CHECK (humidity_pct IS NULL OR (humidity_pct >= 0 AND humidity_pct <= 100)),
  soil_moisture_pct double precision CHECK (soil_moisture_pct IS NULL OR (soil_moisture_pct >= 0 AND soil_moisture_pct <= 100)),
  weather_code integer,
  condition_label text,
  source text NOT NULL DEFAULT 'open-meteo',
  data_status text NOT NULL DEFAULT 'LIVE' CHECK (data_status IN ('LIVE', 'SIMULATED', 'DERIVED', 'STALE', 'UNAVAILABLE')),
  is_forecast boolean NOT NULL DEFAULT true,
  retrieved_at timestamptz NOT NULL DEFAULT now(),
  dedup_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS weather_observations_region_time_idx
  ON public.weather_observations (region_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS weather_observations_created_idx
  ON public.weather_observations (created_at DESC);

ALTER TABLE public.weather_observations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.weather_observations FROM PUBLIC, anon;
GRANT SELECT ON public.weather_observations TO authenticated;
GRANT ALL ON public.weather_observations TO service_role;

DROP POLICY IF EXISTS "weather_observations signed-in read" ON public.weather_observations;
CREATE POLICY "weather_observations signed-in read"
  ON public.weather_observations FOR SELECT TO authenticated USING (true);

COMMENT ON TABLE public.weather_observations IS
  'External weather observations/forecasts (Open-Meteo) for the East Godavari / Kakinada region. Separate from Renode simulated telemetry.';

-- ---------------------------------------------------------------------------
-- 2. Earthquake events (isolated USGS channel — NOT inside flood_telemetry)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.earthquake_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE CHECK (char_length(btrim(event_id)) BETWEEN 1 AND 128),
  region_id text NOT NULL DEFAULT 'east-godavari',
  magnitude double precision NOT NULL CHECK (magnitude >= -2 AND magnitude <= 12),
  latitude double precision NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude double precision NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  depth_km double precision CHECK (depth_km IS NULL OR (depth_km >= -5 AND depth_km <= 800)),
  event_time timestamptz NOT NULL,
  place text NOT NULL DEFAULT 'Unknown location',
  distance_km double precision CHECK (distance_km IS NULL OR distance_km >= 0),
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'watch', 'warning', 'severe')),
  source_url text,
  source text NOT NULL DEFAULT 'usgs',
  retrieved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS earthquake_events_region_time_idx
  ON public.earthquake_events (region_id, event_time DESC);
CREATE INDEX IF NOT EXISTS earthquake_events_magnitude_idx
  ON public.earthquake_events (magnitude DESC);

ALTER TABLE public.earthquake_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.earthquake_events FROM PUBLIC, anon;
GRANT SELECT ON public.earthquake_events TO authenticated;
GRANT ALL ON public.earthquake_events TO service_role;

DROP POLICY IF EXISTS "earthquake_events signed-in read" ON public.earthquake_events;
CREATE POLICY "earthquake_events signed-in read"
  ON public.earthquake_events FOR SELECT TO authenticated USING (true);

COMMENT ON TABLE public.earthquake_events IS
  'Isolated regional earthquake events ingested from the USGS Earthquake API. Kept separate from flood_telemetry so flood sensor contracts remain clean.';

-- ---------------------------------------------------------------------------
-- 3. Alert zones (admin-defined monitoring zones & alert radii)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.alert_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  zone_code text NOT NULL UNIQUE CHECK (char_length(btrim(zone_code)) BETWEEN 1 AND 64),
  name text NOT NULL,
  region_id text NOT NULL DEFAULT 'east-godavari',
  center_lat double precision NOT NULL CHECK (center_lat >= -90 AND center_lat <= 90),
  center_lng double precision NOT NULL CHECK (center_lng >= -180 AND center_lng <= 180),
  radius_km double precision NOT NULL DEFAULT 50 CHECK (radius_km > 0 AND radius_km <= 500),
  station_id text REFERENCES public.sensor_devices (device_id) ON UPDATE CASCADE ON DELETE SET NULL,
  hazard_types text[] NOT NULL DEFAULT ARRAY['flood', 'earthquake']::text[],
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.alert_zones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.alert_zones FROM PUBLIC, anon;
GRANT SELECT ON public.alert_zones TO authenticated;
GRANT ALL ON public.alert_zones TO service_role;

DROP POLICY IF EXISTS "alert_zones signed-in read" ON public.alert_zones;
CREATE POLICY "alert_zones signed-in read"
  ON public.alert_zones FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "alert_zones owner manage" ON public.alert_zones;
CREATE POLICY "alert_zones owner manage"
  ON public.alert_zones FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- Seed default regional monitoring zone (idempotent)
INSERT INTO public.alert_zones (zone_code, name, region_id, center_lat, center_lng, radius_km, station_id, hazard_types, active)
VALUES (
  'EAST_GODAVARI_CORE',
  'East Godavari / Kakinada & Godavari Basin',
  'east-godavari',
  16.9891,
  82.2475,
  80,
  'ENVIRO-001',
  ARRAY['flood', 'earthquake'],
  true
)
ON CONFLICT (zone_code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Extend flood_alerts with structured i18n codes & 30-day history indexes
-- ---------------------------------------------------------------------------
ALTER TABLE public.flood_alerts
  ADD COLUMN IF NOT EXISTS alert_code text,
  ADD COLUMN IF NOT EXISTS alert_params jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS hazard_type text NOT NULL DEFAULT 'flood' CHECK (hazard_type IN ('flood', 'earthquake', 'weather')),
  ADD COLUMN IF NOT EXISTS zone_id uuid REFERENCES public.alert_zones (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS flood_alerts_issued_at_desc_idx
  ON public.flood_alerts (issued_at DESC);
CREATE INDEX IF NOT EXISTS flood_alerts_risk_issued_idx
  ON public.flood_alerts (risk_level, issued_at DESC);
CREATE INDEX IF NOT EXISTS flood_alerts_hazard_issued_idx
  ON public.flood_alerts (hazard_type, issued_at DESC);

-- Backfill alert_code on existing measurement alerts safely
UPDATE public.flood_alerts
   SET alert_code = CASE upper(coalesce(risk_level, ''))
     WHEN 'CRITICAL' THEN 'flood.critical'
     WHEN 'HIGH' THEN 'flood.high'
     WHEN 'MODERATE' THEN 'flood.moderate'
     ELSE 'flood.advisory'
   END
 WHERE alert_code IS NULL
   AND hazard_type = 'flood';

-- ---------------------------------------------------------------------------
-- 5. Alert delivery records (latency verification; NO precise GPS stored)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.alert_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id uuid REFERENCES public.flood_alerts (id) ON DELETE CASCADE,
  dedup_key text,
  user_id uuid REFERENCES auth.users (id) ON DELETE CASCADE,
  zone_code text,
  match_reason text NOT NULL CHECK (match_reason IN ('inside_zone', 'within_radius', 'no_location_summary', 'admin_broadcast')),
  distance_band text,
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'te', 'hi')),
  channel text NOT NULL DEFAULT 'realtime' CHECK (channel IN ('realtime', 'in_app', 'push', 'local_notification')),
  triggered_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz NOT NULL DEFAULT now(),
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  CONSTRAINT alert_deliveries_unique_user_alert UNIQUE (dedup_key, user_id, channel)
);

CREATE INDEX IF NOT EXISTS alert_deliveries_user_time_idx
  ON public.alert_deliveries (user_id, delivered_at DESC);

ALTER TABLE public.alert_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.alert_deliveries FROM PUBLIC, anon;
GRANT SELECT ON public.alert_deliveries TO authenticated;
GRANT ALL ON public.alert_deliveries TO service_role;

DROP POLICY IF EXISTS "alert_deliveries own read" ON public.alert_deliveries;
CREATE POLICY "alert_deliveries own read"
  ON public.alert_deliveries FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_owner());

COMMENT ON TABLE public.alert_deliveries IS
  'Tracks alert delivery timestamps and latency without storing precise user GPS coordinates.';

-- ---------------------------------------------------------------------------
-- 6. Update flood telemetry alert trigger to emit structured i18n codes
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
  v_code text;
  v_bucket text;
  v_zone_id uuid;
BEGIN
  IF NEW.risk_level NOT IN ('MODERATE', 'HIGH', 'CRITICAL') THEN
    RETURN NEW;
  END IF;

  v_severity := CASE NEW.risk_level
    WHEN 'CRITICAL' THEN 'severe'
    WHEN 'HIGH' THEN 'warning'
    ELSE 'watch' END;
  v_code := CASE NEW.risk_level
    WHEN 'CRITICAL' THEN 'flood.critical'
    WHEN 'HIGH' THEN 'flood.high'
    ELSE 'flood.moderate' END;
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

  SELECT id INTO v_zone_id
    FROM public.alert_zones
   WHERE station_id = NEW.station_id AND active = true
   ORDER BY created_at ASC
   LIMIT 1;

  INSERT INTO public.flood_alerts (
    title, message, severity, area, water_level_m, source, issued_at, updated_at,
    station_id, risk_level, trigger_type, trigger_telemetry_id,
    contributing_parameters, dedup_key, active,
    alert_code, alert_params, hazard_type, zone_id
  ) VALUES (
    v_title, v_message, v_severity, 'East Godavari / Kakinada & Godavari Basin', NEW.river_water_level_m,
    'EnviroShield flood threshold engine', now(), now(),
    NEW.station_id, NEW.risk_level, 'measurement', NEW.id,
    jsonb_build_object(
      'river_water_level_m', NEW.river_water_level_m,
      'rainfall_intensity_mm_h', NEW.rainfall_intensity_mm_h,
      'soil_moisture_pct', NEW.soil_moisture_pct,
      'reservoir_level_m', NEW.reservoir_level_m,
      'reading_simulation', NEW.simulation
    ),
    NEW.station_id || ':' || NEW.risk_level || ':' || v_bucket, true,
    v_code,
    jsonb_build_object(
      'station_id', NEW.station_id,
      'river_water_level_m', round(NEW.river_water_level_m::numeric, 2),
      'rainfall_intensity_mm_h', round(NEW.rainfall_intensity_mm_h::numeric, 1),
      'soil_moisture_pct', round(NEW.soil_moisture_pct::numeric, 0),
      'reservoir_level_m', round(NEW.reservoir_level_m::numeric, 2),
      'risk_level', NEW.risk_level,
      'simulation', NEW.simulation
    ),
    'flood',
    v_zone_id
  )
  ON CONFLICT (dedup_key) DO NOTHING;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Realtime publication (idempotent)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'weather_observations') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.weather_observations;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'earthquake_events') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.earthquake_events;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'flood_alerts') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.flood_alerts;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- ROLLBACK (manual reference only - do NOT run automatically on production):
--   DROP TABLE IF EXISTS public.alert_deliveries;
--   ALTER TABLE public.flood_alerts
--     DROP COLUMN IF EXISTS zone_id,
--     DROP COLUMN IF EXISTS hazard_type,
--     DROP COLUMN IF EXISTS alert_params,
--     DROP COLUMN IF EXISTS alert_code;
--   DROP TABLE IF EXISTS public.alert_zones;
--   DROP TABLE IF EXISTS public.earthquake_events;
--   DROP TABLE IF EXISTS public.weather_observations;
-- ---------------------------------------------------------------------------
