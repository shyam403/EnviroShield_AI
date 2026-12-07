CREATE TABLE IF NOT EXISTS public.sensor_telemetry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id text NOT NULL,
  water_distance_cm double precision NOT NULL,
  flood_risk text NOT NULL,
  earthquake_level double precision NOT NULL,
  earthquake_risk text,
  air_quality double precision NOT NULL,
  air_risk text,
  water_quality double precision NOT NULL,
  water_risk text,
  mode text DEFAULT 'AUTO',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sensor_telemetry_device_created_idx
  ON public.sensor_telemetry (device_id, created_at DESC);

ALTER TABLE public.sensor_telemetry ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.sensor_telemetry TO anon, authenticated;
GRANT INSERT ON public.sensor_telemetry TO service_role;
GRANT ALL ON public.sensor_telemetry TO service_role;

CREATE POLICY "Sensor telemetry public read"
  ON public.sensor_telemetry
  FOR SELECT
  TO anon, authenticated
  USING (true);
