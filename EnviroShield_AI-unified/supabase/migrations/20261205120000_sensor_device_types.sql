-- EnviroShield AI - Phase 3: simulated vs physical sensor devices
--
-- Additive and idempotent. No existing row, column, policy, grant, trigger or
-- ingestion path is dropped or reset.
--
-- EnviroShield currently has NO physical sensors: every reading comes from the
-- Renode simulation or from the owner Cloud Simulation. The registry therefore
-- records WHAT a device is, so a simulation can never be presented as a
-- physically installed sensor:
--
--   device_type       'simulated' | 'physical'
--                     Defaults to 'simulated' on purpose: an unspecified or
--                     legacy device is never claimed as physical hardware.
--   is_demo_location  true when the coordinates are a demonstration position on
--                     the Rivermouth District demo map rather than a verified
--                     installation site. Physical devices must not be flagged as
--                     demo locations (constraint below).
--
-- Coordinates still live only in public.sensor_devices, keyed by the same
-- device_id the telemetry rows use, and remain owner-write / signed-in-read via
-- the existing RLS policies from 20261204090000_sensor_device_locations.sql.

-- ---------------------------------------------------------------------------
-- 1. Typing columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.sensor_devices
  ADD COLUMN IF NOT EXISTS device_type text NOT NULL DEFAULT 'simulated',
  ADD COLUMN IF NOT EXISTS is_demo_location boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.sensor_devices.device_type IS
  'simulated = a Renode / Cloud Simulation device with no hardware behind it; physical = a real installed sensor. Defaults to simulated so nothing is ever presented as physical by omission.';

COMMENT ON COLUMN public.sensor_devices.is_demo_location IS
  'True when latitude/longitude describe a DEMO / SIMULATION LOCATION on the EnviroShield demo map, not a verified physical installation site.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sensor_devices_device_type_valid') THEN
    ALTER TABLE public.sensor_devices
      ADD CONSTRAINT sensor_devices_device_type_valid
      CHECK (device_type IN ('simulated', 'physical'));
  END IF;

  -- A physical device is never a demo location; a simulated one always is.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sensor_devices_demo_location_by_type') THEN
    ALTER TABLE public.sensor_devices
      ADD CONSTRAINT sensor_devices_demo_location_by_type
      CHECK (
        (device_type = 'simulated' AND is_demo_location)
        OR (device_type = 'physical' AND NOT is_demo_location)
      );
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. Register the Renode simulation device
-- ---------------------------------------------------------------------------
-- ENVIRO-001 is the only device identifier present in the firmware, the Renode
-- platform description, the serial bridge defaults and the ingestion backend
-- (firmware/src/main.c, renode/.env, renode/serial_bridge.py, backend/server.js).
-- No other device ID is invented here.
--
-- The position is a DEMO position on the bundled Rivermouth District demo map
-- (bundled bounds lat 20.296-20.360, lng 85.780-85.860), placed on the
-- Nadi Ghat riverbank where the offline dataset draws the river. It is NOT a
-- survey of any real installation, and no phone GPS value is ever used.
--
-- ON CONFLICT DO NOTHING keeps this idempotent and preserves any later owner
-- edit of the demo position; re-running the migration never overwrites it.
INSERT INTO public.sensor_devices (
  device_id,
  display_name,
  device_type,
  is_demo_location,
  latitude,
  longitude,
  location_description,
  is_active
)
SELECT
  'ENVIRO-001',
  'ENVIRO-001 river gauge (simulated)',
  'simulated',
  true,
  20.3085,
  85.7990,
  'DEMO / SIMULATION LOCATION - synthetic river-gauge position on the Nadi Ghat riverbank of the Rivermouth District demo map. Renode and Cloud Simulation only; no physical sensor is installed here.',
  true
WHERE NOT EXISTS (
  SELECT 1 FROM public.sensor_devices WHERE device_id = 'ENVIRO-001'
);
