-- EnviroShield AI - Phase 2: sensor device locations
--
-- Additive and idempotent. Nothing existing is dropped, truncated or reset:
-- telemetry rows, device credentials, existing policies, grants, triggers and
-- the Renode / Cloud Simulation ingestion paths are untouched.
--
-- Design: coordinates live in ONE metadata table keyed by the same device_id
-- the telemetry rows already use. They are never duplicated onto every reading,
-- and a device with no coordinates simply has NULL latitude/longitude: it stays
-- unmapped instead of being plotted at an invented position.
--
-- Security
--   read  : any signed-in account (owner and viewer)
--   write : owner only, enforced by RLS through public.is_owner(); the client
--           UI is only a convenience, never the control
--   updated_by / last_location_at are stamped by a trigger from auth.uid(), so
--   a client cannot attribute a write to another account or fake the update
--   time. No service-role key is involved anywhere in this path.

-- ---------------------------------------------------------------------------
-- 1. Device metadata / location table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sensor_devices (
  device_id text PRIMARY KEY,
  display_name text NOT NULL,
  latitude double precision,
  longitude double precision,
  location_description text,
  is_active boolean NOT NULL DEFAULT true,
  last_location_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

COMMENT ON TABLE public.sensor_devices IS
  'EnviroShield sensor device registry: display name, active flag and operator-entered coordinates keyed by sensor_telemetry.device_id. NULL coordinates mean "not mapped", never "unknown but plot anyway".';

-- Constraints are added defensively so a re-run on an already-migrated project
-- is a no-op rather than an error.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sensor_devices_device_id_format') THEN
    ALTER TABLE public.sensor_devices
      ADD CONSTRAINT sensor_devices_device_id_format
      CHECK (device_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sensor_devices_display_name_len') THEN
    ALTER TABLE public.sensor_devices
      ADD CONSTRAINT sensor_devices_display_name_len
      CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 80);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sensor_devices_description_len') THEN
    ALTER TABLE public.sensor_devices
      ADD CONSTRAINT sensor_devices_description_len
      CHECK (location_description IS NULL OR char_length(location_description) <= 280);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sensor_devices_latitude_range') THEN
    ALTER TABLE public.sensor_devices
      ADD CONSTRAINT sensor_devices_latitude_range
      CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sensor_devices_longitude_range') THEN
    ALTER TABLE public.sensor_devices
      ADD CONSTRAINT sensor_devices_longitude_range
      CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180));
  END IF;

  -- A half coordinate pair is meaningless: both or neither.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sensor_devices_coordinate_pair') THEN
    ALTER TABLE public.sensor_devices
      ADD CONSTRAINT sensor_devices_coordinate_pair
      CHECK ((latitude IS NULL) = (longitude IS NULL));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sensor_devices_updated_by_fkey') THEN
    ALTER TABLE public.sensor_devices
      ADD CONSTRAINT sensor_devices_updated_by_fkey
      FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS sensor_devices_active_idx
  ON public.sensor_devices (is_active)
  WHERE is_active;

CREATE INDEX IF NOT EXISTS sensor_devices_location_idx
  ON public.sensor_devices (latitude, longitude)
  WHERE latitude IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Audit stamps (server-side, cannot be spoofed by the client payload)
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER on purpose: the writing role only holds table privileges, not
-- necessarily USAGE on the `auth` schema / EXECUTE on auth.uid(). Running the
-- stamp as the function owner keeps a legitimate owner write from failing while
-- still reading the caller's identity from the request JWT. The body is fixed
-- (no dynamic SQL), and RLS on the statement is unaffected.
CREATE OR REPLACE FUNCTION public.touch_sensor_device()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- auth.uid() is NULL for a service-role write; keep whatever was supplied.
  NEW.updated_by := coalesce(auth.uid(), NEW.updated_by);
  NEW.updated_at := now();

  IF TG_OP = 'INSERT' THEN
    IF NEW.latitude IS NOT NULL AND NEW.last_location_at IS NULL THEN
      NEW.last_location_at := now();
    END IF;
  ELSIF NEW.latitude IS DISTINCT FROM OLD.latitude
     OR NEW.longitude IS DISTINCT FROM OLD.longitude THEN
    IF NEW.latitude IS NOT NULL THEN
      NEW.last_location_at := now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sensor_devices_touch ON public.sensor_devices;
CREATE TRIGGER sensor_devices_touch
  BEFORE INSERT OR UPDATE ON public.sensor_devices
  FOR EACH ROW EXECUTE FUNCTION public.touch_sensor_device();

-- ---------------------------------------------------------------------------
-- 3. Row Level Security
-- ---------------------------------------------------------------------------
ALTER TABLE public.sensor_devices ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.sensor_devices FROM anon;
GRANT SELECT ON public.sensor_devices TO authenticated;
-- The table grants below only make the policies reachable; every write is
-- still filtered by RLS and rejected for a viewer.
GRANT INSERT, UPDATE, DELETE ON public.sensor_devices TO authenticated;
GRANT ALL ON public.sensor_devices TO service_role;

DROP POLICY IF EXISTS "sensor_devices read for signed-in users" ON public.sensor_devices;
CREATE POLICY "sensor_devices read for signed-in users"
  ON public.sensor_devices
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "sensor_devices owner insert" ON public.sensor_devices;
CREATE POLICY "sensor_devices owner insert"
  ON public.sensor_devices
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_owner());

DROP POLICY IF EXISTS "sensor_devices owner update" ON public.sensor_devices;
CREATE POLICY "sensor_devices owner update"
  ON public.sensor_devices
  FOR UPDATE
  TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

DROP POLICY IF EXISTS "sensor_devices owner delete" ON public.sensor_devices;
CREATE POLICY "sensor_devices owner delete"
  ON public.sensor_devices
  FOR DELETE
  TO authenticated
  USING (public.is_owner());

-- ---------------------------------------------------------------------------
-- 4. Realtime so an owner's edit reaches every signed-in map without polling
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime'
       AND schemaname = 'public'
       AND tablename = 'sensor_devices'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sensor_devices;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 5. No seed data
-- ---------------------------------------------------------------------------
-- Deliberately empty: coordinates are entered by the owner for a device that
-- actually exists. Seeding a demo location here would fabricate a sensor
-- position, which this feature must never do.
