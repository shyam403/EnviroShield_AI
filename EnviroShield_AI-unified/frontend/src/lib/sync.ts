/**
 * Cloud sync for the shared hazard dataset (zones, alerts, closures, shelters).
 *
 * Live sensor telemetry is deliberately NOT part of this dataset: it is fetched
 * and subscribed to by `useCloudTelemetry`, so a slow dataset sync can never
 * overwrite the latest reading. When Supabase has no telemetry row the app shows
 * "waiting"; it never substitutes a fabricated demo reading.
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

export interface SensorTelemetry {
  id: string;
  device_id: string;
  water_distance_cm: number;
  flood_risk: string;
  earthquake_level: number;
  earthquake_risk: string | null;
  air_quality: number;
  air_risk: string;
  water_quality: number;
  water_risk: string;
  mode: string;
  created_at: string;
  source?: string | null;
  simulation?: boolean | null;
  recorded_at?: string | null;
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
