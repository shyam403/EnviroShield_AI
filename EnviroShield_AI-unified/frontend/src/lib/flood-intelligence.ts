/**
 * Flood intelligence hooks: AI predictions from the backend and telemetry
 * history from Supabase. Prediction values are shown only when the backend
 * returns a trained-model result; otherwise the UI shows UNAVAILABLE.
 */
import { useEffect, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase-config";
import { apiRequest } from "./api";
import type { SensorTelemetry } from "./sync";

export const FLOOD_HORIZONS = [6, 12, 24, 48] as const;

export interface FloodPrediction {
  horizon_hours: number;
  flood_probability_pct: number | null;
  risk_category: string | null;
  warning_status: "NONE" | "WATCH" | "WARNING" | "CRITICAL" | "UNAVAILABLE";
  contributing_parameters: Array<{ parameter?: string; importance?: number; value?: unknown }>;
  model_confidence: number | null;
  calibrated: boolean;
  predicted_for: string | null;
}

export interface PredictionModelInfo {
  name: string;
  version: string | null;
  status: "trained" | "not_trained";
  trained: boolean;
  region: string;
  historical_period: string;
  calibrated: boolean;
  calibration_method: string | null;
  reason: string | null;
}

export interface FloodPredictionResponse {
  station_id: string;
  generated_at?: string;
  reference_time?: string;
  model: PredictionModelInfo;
  available?: boolean;
  message: string;
  predictions: FloodPrediction[];
}

export function useFloodPredictions(
  stationId: string,
  enabled: boolean,
  refreshKey?: string | null,
) {
  const [data, setData] = useState<FloodPredictionResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    void apiRequest<FloodPredictionResponse>(
      `/api/flood/predictions?station_id=${encodeURIComponent(stationId)}`,
    )
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : "Prediction service is unavailable. No AI probability is shown.",
        );
        setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stationId, enabled, refreshKey]);

  return { data, loading, error };
}

export function useFloodHistory(
  stationId: string,
  enabled: boolean,
  hours = 24,
  refreshKey?: string | null,
) {
  const [rows, setRows] = useState<SensorTelemetry[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !isSupabaseConfigured) return;
    let cancelled = false;
    const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
    void supabase
      .from("flood_telemetry")
      .select("*")
      .eq("station_id", stationId)
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .limit(500)
      .then(({ data, error: queryError }) => {
        if (cancelled) return;
        if (queryError) {
          setError(queryError.message);
          return;
        }
        setError(null);
        setRows((data ?? []) as SensorTelemetry[]);
      });
    return () => {
      cancelled = true;
    };
  }, [stationId, enabled, hours, refreshKey]);

  return { rows, error };
}
