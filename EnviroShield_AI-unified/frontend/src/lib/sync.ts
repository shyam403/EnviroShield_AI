/**
 * Cloud sync for the shared flood hazard dataset (zones, alerts, closures, shelters).
 *
 * Live flood telemetry is deliberately NOT part of this dataset: it is fetched
 * and subscribed to by `useCloudTelemetry`, so a slow dataset sync can never
 * overwrite the latest reading. When Supabase has no telemetry row the app shows
 * "waiting"; it never substitutes a fabricated reading.
 */

import { supabase } from "@/integrations/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase-config";
import type { Place, Zone } from "@/data/city";
import { loadLocal, saveLocal } from "./local-cache";

export interface FloodAlert {
  id: string;
  title: string;
  message: string;
  severity: "info" | "watch" | "warning" | "severe";
  area: string | null;
  water_level_m: number | null;
  source: string;
  issued_at: string;
  station_id?: string | null;
  risk_level?: string | null;
  trigger_type?: "measurement" | "prediction" | null;
  trigger_telemetry_id?: string | null;
  trigger_prediction_id?: string | null;
  contributing_parameters?: Record<string, unknown> | null;
  active?: boolean | null;
}

export interface RoadClosure {
  id: string;
  road_name: string;
  reason: string | null;
  lat: number;
  lng: number;
  passable: boolean;
  source: string;
  reported_at: string;
}

export interface ShelterStatus {
  id: string;
  name: string;
  kind: Place["kind"];
  lat: number;
  lng: number;
  capacity: number | null;
  occupancy: number | null;
  is_open: boolean;
  contact: string | null;
  source: string;
  updated_at: string;
}

export type FloodRiskLevel = "NORMAL" | "LOW" | "MODERATE" | "HIGH" | "CRITICAL";

export interface FloodTelemetryProvenance {
  rainfall_intensity_mm_h?: string;
  rainfall_24h_mm?: string;
  rainfall_72h_mm?: string;
  river_water_level_m?: string;
  water_level_rise_rate_m_h?: string;
  river_discharge_m3_s?: string;
  soil_moisture_pct?: string;
  reservoir_level_m?: string;
  reservoir_inflow_m3_s?: string;
  reservoir_outflow_m3_s?: string;
}

/** Canonical flood telemetry row (shared/flood_telemetry_contract.json). */
export interface SensorTelemetry {
  id: string;
  station_id: string;
  station_name?: string | null;
  mode: string;
  rainfall_intensity_mm_h: number;
  rainfall_24h_mm: number | null;
  rainfall_72h_mm: number | null;
  river_water_level_m: number;
  water_level_rise_rate_m_h: number | null;
  river_discharge_m3_s: number | null;
  soil_moisture_pct: number;
  reservoir_level_m: number;
  reservoir_inflow_m3_s: number | null;
  reservoir_outflow_m3_s: number | null;
  latitude?: number | null;
  longitude?: number | null;
  sensor_timestamp: string;
  created_at: string;
  risk_level: FloodRiskLevel | string;
  provenance?: FloodTelemetryProvenance | null;
  source?: string | null;
  simulation?: boolean | null;
  ingest_key?: string | null;
}

export interface SyncedDataset {
  zones: Zone[];
  alerts: FloodAlert[];
  closures: RoadClosure[];
  shelters: ShelterStatus[];
  telemetry: SensorTelemetry | null;
  syncedAt: string;
}

const CACHE_KEY = "dataset";

export function loadCachedDataset(): SyncedDataset | null {
  return loadLocal<SyncedDataset | null>(CACHE_KEY, null);
}

export async function syncDataset(): Promise<SyncedDataset> {
  if (!isSupabaseConfigured) {
    throw new Error("Cloud sync is unavailable because Supabase is not configured.");
  }

  const [zonesRes, alertsRes, closuresRes, sheltersRes] = await Promise.all([
    supabase.from("hazard_zones").select("*"),
    supabase.from("flood_alerts").select("*").order("issued_at", { ascending: false }),
    supabase.from("road_closures").select("*").order("reported_at", { ascending: false }),
    supabase.from("shelters").select("*"),
  ]);

  const failure = [zonesRes, alertsRes, closuresRes, sheltersRes].find((result) => result.error);
  if (failure?.error) throw new Error(failure.error.message);

  const zones: Zone[] = (zonesRes.data ?? []).map((z) => ({
    id: z.id,
    name: z.name,
    risk: z.risk as Zone["risk"],
    reason: z.reason ?? "",
    polygon: z.polygon as [number, number][],
    source: z.source,
    reportedAt: z.reported_at,
  }));

  const dataset: SyncedDataset = {
    zones,
    alerts: (alertsRes.data ?? []) as FloodAlert[],
    closures: (closuresRes.data ?? []) as RoadClosure[],
    shelters: (sheltersRes.data ?? []) as ShelterStatus[],
    // The sensor row is owned by useCloudTelemetry; never resurrect a cached
    // reading here, or a dataset sync could relabel old data as current.
    telemetry: null,
    syncedAt: new Date().toISOString(),
  };

  saveLocal(CACHE_KEY, dataset);
  return dataset;
}
