/**
 * Phase-2 R1 client helpers:
 *   - Regional environmental data fusion (Weather + River + USGS Earthquakes)
 *   - 30-day paginated alert history
 *   - Privacy-preserving in-memory location alert matching
 */
import { useCallback, useEffect, useState } from "react";
import { ApiError, apiRequest } from "./api";

export type DataStatus = "LIVE" | "SIMULATED" | "DERIVED" | "STALE" | "UNAVAILABLE" | "PARTIAL";
export type PersistenceStatus = "SAVED" | "FAILED" | "NOT_CONFIGURED";

export interface WeatherSnapshot {
  region_id: string;
  location_name: string;
  observed_at?: string | null;
  observed_date?: string | null;
  rainfall_intensity_mm_h: number | null;
  rainfall_24h_mm: number | null;
  temperature_c: number | null;
  humidity_pct: number | null;
  soil_moisture_pct: number | null;
  soil_moisture_0_7_m3_m3?: number | null;
  soil_moisture_7_28_m3_m3?: number | null;
  weather_code: number | null;
  condition_label: string | null;
  source: string;
  fetch_status?: DataStatus;
  data_status: DataStatus;
  persistence_status?: PersistenceStatus;
  persistence_error?: string | null;
  retrieved_at: string | null;
  error?: string;
}

export interface RiverForecastSnapshot {
  station_id: string;
  station_name: string;
  river_water_level_m: number | null;
  river_discharge_m3_s: number | null;
  river_discharge_change_3d_m3s?: number | null;
  measurement_timestamp: string | null;
  measurement_date?: string | null;
  source: string;
  fetch_status?: DataStatus;
  data_status: DataStatus;
  persistence_status?: PersistenceStatus;
  persistence_error?: string | null;
  quality_note: string;
  retrieved_at: string | null;
  error?: string;
}

export interface LiveFloodPredictionFactor {
  feature: string;
  label: string;
  value: number;
  unit: string;
  contribution: number;
  direction: "raises" | "lowers";
  description: string;
}

export interface LiveFloodScenarioItem {
  id: string;
  name: string;
  percentile: number;
  rain_7d_mm: number;
  description: string;
  risk_level: string;
  flood_probability: number;
  probability_percent: number;
  confidence_percent: number;
  top_factors: LiveFloodPredictionFactor[];
}

export interface LiveFloodPredictionResponse {
  status: "OK" | "STALE_INPUTS" | "MISSING_INPUTS" | "INVALID_INPUTS" | "RISK_ENGINE_UNAVAILABLE";
  prediction_engine: string;
  district: string;
  risk_engine_url: string;
  model_available: boolean | null;
  forecast_date: string | null;
  inputs: Record<string, number | null>;
  units: Record<string, string>;
  missing_fields?: string[];
  invalid_fields?: Array<{ feature: string; value: number; min: number; max: number }>;
  river_water_level_m: null;
  river_level_status: "UNAVAILABLE";
  river_level_note: string;
  model?: {
    name: string;
    display_name: string;
    training_period: string | null;
    training_rows: number | null;
    positive_days: number | null;
    event_count: number | null;
    alert_threshold: number;
  };
  validation?: {
    loeo_hit_rate: number | null;
    loeo_events_detected: string | number | null;
    loeo_events_total: number | null;
    loeo_false_positive_rate: number | null;
    chronological_hit_rate: number | null;
    chronological_roc_auc: number | null;
    chronological_false_positive_rate: number | null;
    target_hit_rate: number;
    note: string;
  } | null;
  prediction?: {
    risk_level: string;
    flood_probability: number;
    probability_percent: number;
    confidence_percent: number;
    alert_threshold: number;
    top_factors: LiveFloodPredictionFactor[];
    model_name?: string;
    disclaimer?: string;
  } | null;
  scenarios?: {
    scenario_type: string;
    warning: string;
    rainfall_percentiles_mm: { p50: number; p90: number; p99: number };
    scenarios: LiveFloodScenarioItem[];
  } | null;
  weather_summary?: {
    temperature_c: number | null;
    temperature_mean_c: number | null;
    rainfall_current_mm_h: number | null;
    rainfall_today_mm: number | null;
    rain_3d_mm: number | null;
    rain_7d_mm: number | null;
    humidity_pct: number | null;
    soil_moisture_0_7_m3_m3: number | null;
    soil_moisture_7_28_m3_m3: number | null;
    condition_label: string | null;
    source: string;
    fetch_status?: DataStatus;
    data_status: DataStatus;
    persistence_status?: PersistenceStatus;
    persistence_error?: string | null;
    observed_at: string | null;
    retrieved_at: string | null;
    error: string | null;
  };
  river_summary?: {
    station_id: string;
    station_name: string;
    river_discharge_m3_s: number | null;
    river_discharge_change_3d_m3s: number | null;
    river_water_level_m: null;
    river_level_status: "UNAVAILABLE";
    river_level_note: string;
    measurement_timestamp: string | null;
    measurement_date: string | null;
    source: string;
    fetch_status?: DataStatus;
    data_status: DataStatus;
    persistence_status?: PersistenceStatus;
    persistence_error?: string | null;
    retrieved_at: string | null;
    error: string | null;
  };
  provenance?: {
    weather: {
      source: string;
      fetch_status?: DataStatus;
      data_status: DataStatus;
      persistence_status?: PersistenceStatus;
      persistence_error?: string | null;
      observed_at: string | null;
      retrieved_at: string | null;
    };
    river: {
      source: string;
      fetch_status?: DataStatus;
      data_status: DataStatus;
      persistence_status?: PersistenceStatus;
      persistence_error?: string | null;
      measurement_timestamp: string | null;
      retrieved_at: string | null;
    };
  };
  message?: string;
  error?: string;
  disclaimer?: string;
  generated_at: string;
}

export interface EarthquakeEventItem {
  event_id: string;
  magnitude: number;
  latitude: number;
  longitude: number;
  depth_km: number | null;
  event_time: string;
  place: string;
  distance_km: number | null;
  severity: "info" | "watch" | "warning" | "severe";
  source_url: string | null;
  source: string;
}

export interface EarthquakeSnapshot {
  source: string;
  fetch_status?: DataStatus;
  data_status: DataStatus;
  persistence_status?: PersistenceStatus;
  persistence_error?: string | null;
  days: number;
  radius_km: number;
  count: number;
  retrieved_at: string | null;
  error?: string;
  events: EarthquakeEventItem[];
}

export interface RegionalFusionSnapshot {
  region: { id: string; name: string };
  generated_at: string;
  overall_status: DataStatus;
  sources: {
    weather: DataStatus;
    river_forecast: DataStatus;
    river_station: DataStatus;
    earthquakes: DataStatus;
  };
  persistence?: {
    weather: PersistenceStatus;
    river_forecast: PersistenceStatus;
    earthquakes: PersistenceStatus;
  };
  weather: WeatherSnapshot;
  river: {
    forecast: RiverForecastSnapshot;
    station: Record<string, unknown> | null;
    provenance_note: string;
  };
  earthquakes: EarthquakeSnapshot;
}

export interface PaginatedAlertsResponse {
  items: Array<{
    id: string | number;
    station_id?: string | null;
    risk_level?: string | null;
    severity: string;
    title: string;
    message: string;
    source?: string;
    issued_at: string;
    water_level_m?: number | null;
    alert_code?: string | null;
    alert_params?: Record<string, unknown> | null;
    hazard_type?: string | null;
    zone_code?: string | null;
  }>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    days: number;
    since: string;
    hasMore: boolean;
  };
}

export function useRegionalFusion(enabled: boolean) {
  const [data, setData] = useState<RegionalFusionSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (refresh = false) => {
    if (!enabled) return;
    setLoading(true);
    try {
      const result = await apiRequest<RegionalFusionSnapshot>(
        `/api/environment/fusion${refresh ? "?refresh=true" : ""}`,
      );
      setData(result);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Regional fusion service unavailable");
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void load(false);
  }, [load]);

  return { data, loading, error, refresh: () => load(true) };
}

export function useLiveFloodPrediction(enabled: boolean, includeScenarios = true) {
  const [data, setData] = useState<LiveFloodPredictionResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);

  const load = useCallback(async (refresh = false) => {
    if (!enabled) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (refresh) qs.set("refresh", "true");
      if (!includeScenarios) qs.set("include_scenarios", "false");
      const query = qs.toString();
      const result = await apiRequest<LiveFloodPredictionResponse>(
        `/api/environment/prediction${query ? `?${query}` : ""}`,
      );
      setData(result);
      setError(null);
      setErrorStatus(null);
    } catch (err: unknown) {
      setData(null);
      if (err instanceof ApiError) {
        setError(err.message);
        setErrorStatus(err.status);
      } else {
        setError(err instanceof Error ? err.message : "Risk Engine unavailable");
        setErrorStatus(0);
      }
    } finally {
      setLoading(false);
    }
  }, [enabled, includeScenarios]);

  useEffect(() => {
    void load(false);
  }, [load]);

  return { data, loading, error, errorStatus, refresh: () => load(true) };
}

export function useAlertHistory30d({
  enabled,
  page,
  limit = 20,
  riskLevel,
  hazardType,
  stationId,
}: {
  enabled: boolean;
  page: number;
  limit?: number;
  riskLevel?: string;
  hazardType?: string;
  stationId?: string;
}) {
  const [data, setData] = useState<PaginatedAlertsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams({
      days: "30",
      page: String(page),
      limit: String(limit),
      paginated: "true",
    });
    if (riskLevel && riskLevel !== "ALL") params.set("risk_level", riskLevel);
    if (hazardType && hazardType !== "all") params.set("hazard_type", hazardType);
    if (stationId) params.set("station_id", stationId);

    void apiRequest<PaginatedAlertsResponse>(`/api/flood/alerts?${params.toString()}`)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "History API unavailable");
        setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, page, limit, riskLevel, hazardType, stationId]);

  return { data, loading, error };
}
