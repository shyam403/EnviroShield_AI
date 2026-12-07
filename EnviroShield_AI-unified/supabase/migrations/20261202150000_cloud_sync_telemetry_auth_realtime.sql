-- EnviroShield AI - two-device cloud synchronisation
-- Additive only: no table, row or column is dropped, truncated or reset.
-- Existing telemetry is snapshotted into a backup table before any change.

-- ---------------------------------------------------------------------------
-- 0. Protect existing telemetry (read-only copy, additive)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sensor_telemetry_backup_20261202 AS
SELECT * FROM public.sensor_telemetry;

-- ---------------------------------------------------------------------------
-- 1. Telemetry provenance + idempotent ingestion
-- ---------------------------------------------------------------------------
ALTER TABLE public.sensor_telemetry
  ADD COLUMN IF NOT EXISTS ingest_key text,
  ADD COLUMN IF NOT EXISTS source text,
  ADD COLUMN IF NOT EXISTS simulation boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS recorded_at timestamptz;

UPDATE public.sensor_telemetry
   SET source = 'renode'
 WHERE source IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS sensor_telemetry_device_ingest_key_uidx
  ON public.sensor_telemetry (device_id, ingest_key)
  WHERE ingest_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS sensor_telemetry_created_at_desc_idx
  ON public.sensor_telemetry (created_at DESC);

-- ---------------------------------------------------------------------------
-- 2. Roles: owner/admin and friend/viewer
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, role)
  VALUES (NEW.id, NEW.email, 'viewer')
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

CREATE OR REPLACE FUNCTION public.is_owner()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = auth.uid() AND p.role = 'owner'
  );
$$;

-- Owner promotion is administrative only: it is not callable by app clients.
CREATE OR REPLACE FUNCTION public.promote_owner(p_email text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.profiles
     SET role = 'owner'
   WHERE lower(email) = lower(p_email);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'no profile found for %', p_email;
  END IF;
  RETURN format('%s profile(s) promoted to owner', v_count);
END;
$$;

REVOKE ALL ON FUNCTION public.promote_owner(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.promote_owner(text) TO service_role;

GRANT SELECT ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

DROP POLICY IF EXISTS "profiles read own or owner" ON public.profiles;
CREATE POLICY "profiles read own or owner"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (id = auth.uid() OR public.is_owner());

-- ---------------------------------------------------------------------------
-- 3. Hazard map tables (created only if missing) + seed data (only if empty)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hazard_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  risk text NOT NULL CHECK (risk IN ('red', 'yellow', 'green')),
  reason text,
  polygon jsonb NOT NULL,
  source text NOT NULL DEFAULT 'State Disaster Management Authority',
  reported_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.shelters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('shelter', 'hospital', 'police', 'relief', 'safe_zone')),
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  capacity integer,
  occupancy integer,
  is_open boolean NOT NULL DEFAULT true,
  contact text,
  source text NOT NULL DEFAULT 'District Emergency Operations Centre',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.flood_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  message text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info', 'watch', 'warning', 'severe')),
  area text,
  water_level_m double precision,
  source text NOT NULL DEFAULT 'Central Water Commission',
  issued_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.road_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  road_name text NOT NULL,
  reason text,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  passable boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'Municipal Corporation',
  reported_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS hazard_zones_risk_idx ON public.hazard_zones (risk);
CREATE INDEX IF NOT EXISTS flood_alerts_issued_at_idx ON public.flood_alerts (issued_at DESC);
CREATE INDEX IF NOT EXISTS road_closures_reported_at_idx ON public.road_closures (reported_at DESC);
CREATE INDEX IF NOT EXISTS shelters_kind_idx ON public.shelters (kind);

ALTER TABLE public.hazard_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shelters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.flood_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.road_closures ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.hazard_zones, public.shelters, public.flood_alerts, public.road_closures TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.hazard_zones, public.shelters, public.flood_alerts, public.road_closures TO authenticated;
GRANT ALL ON public.hazard_zones, public.shelters, public.flood_alerts, public.road_closures TO service_role;

DROP POLICY IF EXISTS "Hazard zones are public" ON public.hazard_zones;
DROP POLICY IF EXISTS "Shelters are public" ON public.shelters;
DROP POLICY IF EXISTS "Flood alerts are public" ON public.flood_alerts;
DROP POLICY IF EXISTS "Road closures are public" ON public.road_closures;

CREATE POLICY "hazard_zones read for signed-in users" ON public.hazard_zones
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "shelters read for signed-in users" ON public.shelters
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "flood_alerts read for signed-in users" ON public.flood_alerts
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "road_closures read for signed-in users" ON public.road_closures
  FOR SELECT TO authenticated USING (true);

CREATE POLICY "hazard_zones owner write" ON public.hazard_zones
  FOR ALL TO authenticated USING (public.is_owner()) WITH CHECK (public.is_owner());
CREATE POLICY "shelters owner write" ON public.shelters
  FOR ALL TO authenticated USING (public.is_owner()) WITH CHECK (public.is_owner());
CREATE POLICY "flood_alerts owner write" ON public.flood_alerts
  FOR ALL TO authenticated USING (public.is_owner()) WITH CHECK (public.is_owner());
CREATE POLICY "road_closures owner write" ON public.road_closures
  FOR ALL TO authenticated USING (public.is_owner()) WITH CHECK (public.is_owner());

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.hazard_zones) THEN
    INSERT INTO public.hazard_zones (name, risk, reason, polygon, source) VALUES
    ('Nadi Ghat Riverbank', 'red', 'Water level above danger mark; bank overtopped', '[[20.302,85.786],[20.318,85.800],[20.312,85.812],[20.298,85.798]]', 'State Disaster Management Authority'),
    ('Old Market Low Ground', 'red', 'Standing water 1.2 m, drainage backflow', '[[20.318,85.802],[20.330,85.812],[20.326,85.822],[20.314,85.814]]', 'Municipal Corporation'),
    ('Canal Colony', 'yellow', 'Rising canal level, may flood within 12 hours', '[[20.326,85.788],[20.340,85.800],[20.336,85.810],[20.322,85.800]]', 'State Disaster Management Authority'),
    ('South Drain Corridor', 'yellow', 'Overflow risk during heavy rainfall', '[[20.304,85.812],[20.318,85.824],[20.312,85.834],[20.300,85.824]]', 'Municipal Corporation'),
    ('Hill View Plateau', 'green', 'Elevated ground, designated evacuation zone', '[[20.336,85.822],[20.354,85.834],[20.350,85.852],[20.332,85.842]]', 'District Emergency Operations Centre'),
    ('Ridge Road Heights', 'green', 'High ground with all-weather access road', '[[20.322,85.836],[20.336,85.846],[20.330,85.858],[20.316,85.848]]', 'District Emergency Operations Centre');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.shelters) THEN
    INSERT INTO public.shelters (name, kind, lat, lng, capacity, occupancy, is_open, contact) VALUES
    ('Hill View Government High School Shelter', 'shelter', 20.3440, 85.8340, 800, 410, true, '1077'),
    ('Ridge Road Community Centre', 'shelter', 20.3280, 85.8450, 450, 445, true, '1077'),
    ('Plateau Stadium Evacuation Centre', 'shelter', 20.3480, 85.8420, 1500, 260, true, '1070'),
    ('Old Market Municipal Hall', 'shelter', 20.3200, 85.8120, 300, 300, false, '1077'),
    ('District General Hospital', 'hospital', 20.3360, 85.8300, NULL, NULL, true, '108'),
    ('Plateau Trauma Centre', 'hospital', 20.3460, 85.8480, NULL, NULL, true, '108'),
    ('Ridge Road Police Station', 'police', 20.3300, 85.8400, NULL, NULL, true, '100'),
    ('Canal Colony Police Outpost', 'police', 20.3320, 85.7980, NULL, NULL, true, '100'),
    ('Hill View Relief Distribution Point', 'relief', 20.3400, 85.8380, NULL, NULL, true, '1077'),
    ('South Ward Relief Camp', 'relief', 20.3120, 85.8280, NULL, NULL, true, '1077');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.flood_alerts) THEN
    INSERT INTO public.flood_alerts (title, message, severity, area, water_level_m, source) VALUES
    ('Severe flood warning - Nadi river', 'River is 0.9 m above the danger mark and still rising. Residents of riverbank wards must evacuate to higher ground immediately.', 'severe', 'Nadi Ghat, Old Market', 8.7, 'Central Water Commission'),
    ('Heavy rainfall warning', 'Very heavy rainfall expected for the next 24 hours. Expect rapid water rise in low-lying wards.', 'warning', 'Whole district', NULL, 'Meteorological Department'),
    ('Canal level watch', 'Canal running near full capacity. Canal Colony residents should prepare to move.', 'watch', 'Canal Colony', 4.2, 'Irrigation Department');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.road_closures) THEN
    INSERT INTO public.road_closures (road_name, reason, lat, lng, passable, source) VALUES
    ('Nadi Ghat Bridge', 'Bridge submerged, structurally unsafe', 20.3100, 85.8000, false, 'Municipal Corporation'),
    ('Market Link Road', 'Water depth over 1 m', 20.3220, 85.8140, false, 'Municipal Corporation'),
    ('Canal Side Road', 'Partially flooded, passable on foot only', 20.3300, 85.7980, true, 'Municipal Corporation'),
    ('South Drain Crossing', 'Culvert washed out', 20.3080, 85.8220, false, 'Municipal Corporation');
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Secure device ingestion (no service-role key on any client)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.device_credentials (
  device_id text PRIMARY KEY,
  secret_sha256 text NOT NULL,
  label text,
  simulation boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_ingest_at timestamptz
);

ALTER TABLE public.device_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.device_credentials FROM anon, authenticated;
GRANT ALL ON public.device_credentials TO service_role;

CREATE OR REPLACE FUNCTION public.assert_device(p_device_id text, p_secret text)
RETURNS public.device_credentials
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_device public.device_credentials%ROWTYPE;
  v_hash text;
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 16 OR length(p_secret) > 200 THEN
    RAISE EXCEPTION 'device authentication failed' USING ERRCODE = '28000';
  END IF;

  v_hash := encode(sha256(convert_to(p_secret, 'UTF8')), 'hex');

  SELECT * INTO v_device
    FROM public.device_credentials c
   WHERE c.device_id = p_device_id
     AND c.secret_sha256 = v_hash
     AND c.is_active;

  IF v_device.device_id IS NULL THEN
    RAISE EXCEPTION 'device authentication failed' USING ERRCODE = '28000';
  END IF;

  RETURN v_device;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_device(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assert_device(text, text) TO service_role;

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
  v_flood text;
  v_air text;
  v_water text;
  v_quake text;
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

  IF p_water_distance_cm IS NULL OR p_water_distance_cm < 0 OR p_water_distance_cm > 200
     OR p_earthquake_level IS NULL OR p_earthquake_level < 0 OR p_earthquake_level > 100
     OR p_air_quality IS NULL OR p_air_quality < 0 OR p_air_quality > 100
     OR p_water_quality IS NULL OR p_water_quality < 0 OR p_water_quality > 100 THEN
    RAISE EXCEPTION 'sensor reading out of range' USING ERRCODE = '22023';
  END IF;

  v_device := public.assert_device(p_device_id, p_secret);

  -- Classifications always come from the canonical shared thresholds, never
  -- from a client-supplied label.
  v_flood := CASE
    WHEN p_water_distance_cm <= 8 THEN 'CRITICAL'
    WHEN p_water_distance_cm <= 12 THEN 'HIGH'
    WHEN p_water_distance_cm <= 20 THEN 'MEDIUM'
    ELSE 'LOW' END;
  v_air := CASE
    WHEN p_air_quality <= 54 THEN 'HIGH'
    WHEN p_air_quality <= 69 THEN 'MEDIUM'
    ELSE 'LOW' END;
  v_water := CASE
    WHEN p_water_quality <= 64 THEN 'HIGH'
    WHEN p_water_quality <= 79 THEN 'MEDIUM'
    ELSE 'LOW' END;
  v_quake := CASE
    WHEN p_earthquake_level >= 25 THEN 'HIGH'
    WHEN p_earthquake_level >= 18 THEN 'MEDIUM'
    ELSE 'LOW' END;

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
    p_device_id, p_water_distance_cm, v_flood,
    p_earthquake_level, v_quake,
    p_air_quality, v_air,
    p_water_quality, v_water,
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

REVOKE ALL ON FUNCTION public.ingest_telemetry(text, text, text, double precision, double precision, double precision, double precision, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ingest_telemetry(text, text, text, double precision, double precision, double precision, double precision, text, timestamptz) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Owner -> simulation command queue (bridge claims with device secret)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.simulation_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action text NOT NULL CHECK (action IN ('mode', 'set', 'scenario')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'failed')),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  result text
);

CREATE INDEX IF NOT EXISTS simulation_commands_status_created_idx
  ON public.simulation_commands (status, created_at);

ALTER TABLE public.simulation_commands ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON public.simulation_commands TO authenticated;
GRANT ALL ON public.simulation_commands TO service_role;

CREATE POLICY "simulation_commands owner read" ON public.simulation_commands
  FOR SELECT TO authenticated USING (public.is_owner());
CREATE POLICY "simulation_commands owner insert" ON public.simulation_commands
  FOR INSERT TO authenticated WITH CHECK (public.is_owner() AND requested_by = auth.uid());

CREATE OR REPLACE FUNCTION public.claim_simulation_command(p_device_id text, p_secret text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cmd public.simulation_commands%ROWTYPE;
BEGIN
  PERFORM public.assert_device(p_device_id, p_secret);

  UPDATE public.simulation_commands
     SET status = 'processing', processed_at = now()
   WHERE id = (
     SELECT id FROM public.simulation_commands
      WHERE status = 'pending'
      ORDER BY created_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
   )
   RETURNING * INTO v_cmd;

  IF v_cmd.id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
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
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.assert_device(p_device_id, p_secret);

  IF p_status NOT IN ('done', 'failed') THEN
    RAISE EXCEPTION 'invalid status' USING ERRCODE = '22023';
  END IF;

  UPDATE public.simulation_commands
     SET status = p_status, processed_at = now(), result = left(coalesce(p_result, ''), 500)
   WHERE id = p_id AND status = 'processing';

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_simulation_command(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finish_simulation_command(text, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_simulation_command(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_simulation_command(text, text, uuid, text, text) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Telemetry RLS: signed-in read only, no client-side writes at all
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Allow telemetry insert" ON public.sensor_telemetry;
DROP POLICY IF EXISTS "Allow telemetry read" ON public.sensor_telemetry;
DROP POLICY IF EXISTS "Sensor telemetry is public" ON public.sensor_telemetry;
DROP POLICY IF EXISTS "Sensor telemetry public read" ON public.sensor_telemetry;

REVOKE ALL ON public.sensor_telemetry FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.sensor_telemetry FROM authenticated;
GRANT SELECT ON public.sensor_telemetry TO authenticated;
GRANT ALL ON public.sensor_telemetry TO service_role;

CREATE POLICY "Sensor telemetry read for signed-in users"
  ON public.sensor_telemetry
  FOR SELECT
  TO authenticated
  USING (true);

-- ---------------------------------------------------------------------------
-- 7. Realtime publication for telemetry and hazard data
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                  WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'sensor_telemetry') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sensor_telemetry;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                  WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'hazard_zones') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.hazard_zones;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                  WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'flood_alerts') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.flood_alerts;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                  WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'road_closures') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.road_closures;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                  WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'shelters') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.shelters;
  END IF;
END;
$$;
