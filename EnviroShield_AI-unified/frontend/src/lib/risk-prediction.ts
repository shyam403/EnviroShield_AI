/**
 * Client for the EnviroShield East Godavari flood-risk API.
 *
 * The API is a separate local Python service. Every response is labelled by the
 * UI as a live forecast estimate, a frozen historical snapshot, historical
 * validation, a simulated scenario, or unavailable data.
 */

export type RiskLevel = "Low" | "Moderate" | "High" | "Critical";

export type RiskFeatureKey =
  | "precipitation_mm"
  | "rain_3d_mm"
  | "rain_7d_mm"
  | "temperature_mean_c"
  | "relative_humidity_mean_pct"
  | "soil_moisture_0_7"
  | "soil_moisture_7_28"
  | "river_discharge_m3s"
  | "river_discharge_change_3d_m3s";

export type RiskFeatures = Record<RiskFeatureKey, number>;

export interface RiskThresholds {
  low_below: number;
  moderate_from: number;
  high_from: number;
  critical_from: number;
}

export interface FeatureRange {
  min: number;
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
}

export interface RiskFactor {
  feature: string;
  label: string;
  value: number;
  unit: string;
  contribution: number;
  direction: "raises" | "lowers";
  description: string;
}

export type PredictionContext =
  | "user_input"
  | "historical_example"
  | "forecast_input"
  | "scenario_baseline";

export interface PredictionResponse {
  prediction_type: "model_prediction";
  district: string;
  hazard: string;
  context: PredictionContext | string;
  risk_level: RiskLevel;
  flood_probability: number;
  probability_percent: number;
  confidence_percent: number;
  confidence_definition: string;
  alert_threshold: number;
  risk_thresholds: RiskThresholds;
  top_factors: RiskFactor[];
  all_contributions: RiskFactor[];
  inputs: RiskFeatures;
  model_name: string;
  disclaimer: string;
  location_id?: string;
  location_name?: string;
  prediction_scope?: string;
  scope_note?: string;
  forecast_date?: string;
}

export interface InputsResponse {
  snapshot_type: "frozen_recent_condition";
  note: string;
  latest_date: string;
  features: RiskFeatures;
  example_flood_date: string | null;
  example_flood_features: RiskFeatures | null;
  feature_ranges: Record<RiskFeatureKey, FeatureRange>;
  feature_labels: Record<RiskFeatureKey, string>;
  feature_units: Record<RiskFeatureKey, string>;
  feature_groups: Record<RiskFeatureKey, string>;
  feature_descriptions: Record<RiskFeatureKey, string>;
  alert_threshold: number;
  risk_thresholds: RiskThresholds;
  risk_levels: RiskLevel[];
}

export interface MetadataResponse {
  district: string;
  study_area: string;
  study_area_note: string;
  model_scope_note: string;
  hazard: string;
  model_name: string;
  model_display_name: string;
  training_period: string;
  training_rows: number;
  positive_days: number;
  buffer_days_excluded: number;
  event_count: number;
  location_count: number;
  alert_threshold: number;
  risk_thresholds: RiskThresholds;
  risk_levels: RiskLevel[];
  feature_names: RiskFeatureKey[];
  feature_labels: Record<RiskFeatureKey, string>;
  feature_units: Record<RiskFeatureKey, string>;
  feature_groups: Record<RiskFeatureKey, string>;
  feature_descriptions: Record<RiskFeatureKey, string>;
  feature_ranges: Record<RiskFeatureKey, FeatureRange>;
  data_period: { start_date: string; end_date: string };
  dataset_sha256: string;
  validation: SelectedValidation;
  disclaimer: string;
  target_note: string;
  live_forecast_sources: {
    weather: string;
    river: string;
    forecast_horizon_days: number;
    cache_minutes: number;
    note: string;
  };
}

export interface SelectedValidation {
  loeo_hit_rate: number | null;
  loeo_false_positive_rate: number | null;
  loeo_events_detected: string;
  chronological_hit_rate: number | null;
  chronological_false_positive_rate: number | null;
  chronological_roc_auc: number | null;
}

export interface PooledMetrics {
  rows: number;
  positive_days: number;
  negative_days: number;
  true_positives: number;
  false_negatives: number;
  false_positives: number;
  true_negatives: number;
  hit_rate: number | null;
  false_positive_rate: number | null;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  roc_auc: number | null;
}

export interface ValidationPerEvent {
  event_id: string;
  event_start: string;
  event_end: string;
  positive_days: number;
  hit_days: number;
  hit_rate: number | null;
  event_detected: boolean;
  same_year_negative_days: number;
  same_year_false_positives: number;
  same_year_false_positive_rate: number | null;
  mean_positive_probability: number | null;
  mean_negative_probability: number | null;
}

export interface ModelValidationResult {
  leave_one_event_out: {
    per_event: ValidationPerEvent[];
    pooled: PooledMetrics;
    event_hit_rate_mean: number;
    events_detected: number;
    events_total: number;
  };
  chronological_2023_2024: {
    train_period: string;
    test_period: string;
    train_rows: number;
    test_rows: number;
    per_event: ValidationPerEvent[];
    pooled: PooledMetrics;
  };
}

export interface HistoricalEvent {
  event_id: string;
  event_type: string;
  start_date: string;
  end_date: string;
  days: number;
  rain_total_mm: number;
  rain_max_day_mm: number;
  rain_max_day_date: string;
  rain_previous_7_days_mm: number;
  river_discharge_peak_m3s: number;
  river_discharge_peak_date: string;
  river_discharge_mean_m3s: number;
  source_ids: string;
  window_basis: string;
}

export interface RiskSource {
  id: string;
  publisher: string;
  title: string;
  url: string;
}

export interface ValidationResponse {
  district: string;
  hazard: string;
  protocol: Record<string, string>;
  selected_model: string;
  selected_validation: SelectedValidation;
  models: Record<string, ModelValidationResult>;
  target_hit_rate: number;
  target_note: string;
  events: HistoricalEvent[];
  events_total: number;
  event_days: number;
  training_rows: number;
  buffer_days_excluded: number;
  alert_threshold: number;
  risk_thresholds: RiskThresholds;
  risk_levels: RiskLevel[];
  caveats: string[];
  weather_point: Record<string, unknown>;
  river_point: Record<string, unknown>;
  data_period: { start_date: string; end_date: string };
  sources: RiskSource[];
}

export interface SimulatedScenario {
  id: string;
  name: string;
  percentile: number;
  rain_7d_mm: number;
  description: string;
  risk_level: RiskLevel;
  flood_probability: number;
  probability_percent: number;
  confidence_percent: number;
  top_factors: RiskFactor[];
  inputs: RiskFeatures;
}

export interface ScenariosResponse {
  scenario_type: "simulated_scenario";
  warning: string;
  baseline: {
    risk_level: RiskLevel;
    flood_probability: number;
    probability_percent: number;
    inputs: RiskFeatures;
  };
  rainfall_source: string;
  rainfall_percentiles_mm: { p50: number; p90: number; p99: number };
  scenarios: SimulatedScenario[];
}

/* ------------------------------------------------------------------ */
/* Town forecasts, historical replay, evacuation graph and assistant   */
/* ------------------------------------------------------------------ */

export interface RiskPeriod {
  date: string;
  risk_level: RiskLevel;
  flood_probability: number;
  probability_percent: number;
  confidence_percent: number;
}

export interface LocationEvidence {
  event_id: string;
  fact: string;
  source_id: string;
}

export interface EventReplay {
  event_id: string;
  start_date: string;
  end_date: string;
  days_evaluated: number;
  peak_date: string;
  peak_probability: number;
  peak_probability_percent: number;
  peak_risk_level: RiskLevel;
  mean_probability: number;
  mean_probability_percent: number;
  mean_risk_level: RiskLevel;
  peak_day_rain_mm: number;
  peak_day_rain_7d_mm: number;
  river_discharge_on_peak_day_m3s: number;
}

export interface LocationRisk {
  id: string;
  name: string;
  current_district: string;
  lat: number;
  lng: number;
  osm_display_name: string;
  local_context: string;
  historical_evidence: LocationEvidence[];
  historical_event_replay: EventReplay[];
  historical_replay_peak: EventReplay | null;
  data_status: "ok" | "unavailable";
  data_unavailable_reason: string | null;
  data_kind?: string;
  forecast_source?: string;
  forecast_grid?: {
    latitude: number | null;
    longitude: number | null;
    elevation_m: number | null;
  };
  today: (PredictionResponse & { forecast_date?: string }) | null;
  risk_periods: RiskPeriod[];
  peak: RiskPeriod | null;
  scope_note?: string;
}

export interface OfficialEventImpact {
  event_id: string;
  headline: string;
  facts: string[];
  source_ids: string[];
  pages: string;
}

export interface OfficialImpacts {
  district: string;
  purpose: string;
  district_reorganisation_note: string;
  event_impacts: OfficialEventImpact[];
  cyclone_and_extreme_weather: string[];
  relief_and_emergency_contacts: string[];
}

export interface LocationsResponse {
  data_kind: "live_forecast_model_predictions";
  data_status: "live" | "partial" | "unavailable";
  generated_at_utc: string | null;
  age_seconds: number | null;
  refresh_after_seconds: number;
  horizon_dates: string[];
  forecast_source: {
    weather: { name: string; url: string; note: string | null };
    river: {
      name: string;
      url: string;
      status: string;
      requested_latitude: number;
      requested_longitude: number;
      response_latitude: number | null;
      response_longitude: number | null;
      note: string;
    };
    forecast_horizon_note: string | null;
  };
  errors: string[];
  study_area: string;
  study_area_note: string;
  model_scope_note: string;
  risk_levels: RiskLevel[];
  risk_level_counts: Record<RiskLevel, number>;
  highest_today: string | null;
  locations: LocationRisk[];
  river_water_level: {
    status: "unavailable";
    message: string;
    verified_historical_readings: Array<{
      event_id: string;
      reading: string;
      source_id: string;
    }>;
  };
  historical_replay_meta: {
    data_kind: string;
    method: string | null;
    labels_note: string | null;
    sources: Record<string, string> | null;
    events: Array<{
      event_id: string;
      start_date: string;
      end_date: string;
      source_ids: string;
    }>;
  };
  official_impacts: OfficialImpacts;
  limitations: string[];
  emergency_contacts: Array<{ label: string; number: string }>;
}

export type GeoPoint = [number, number]; // [lat, lng]

export type FacilityKind =
  | "hospital"
  | "clinic"
  | "school"
  | "community_centre"
  | "shelter"
  | "police"
  | "fire_station";

export interface EvacuationFacility {
  id: string;
  name: string;
  kind: FacilityKind;
  evacuation_candidate: boolean;
  lat: number;
  lng: number;
  distance_from_town_m: number;
  town_id: string;
  osm_type: string;
  osm_id: number;
  source_type: string;
  source_url: string;
  availability: string;
  availability_note: string;
}

export interface EvacuationNode {
  id: string;
  kind: "town" | "facility";
  name: string;
  town_id: string;
  lat: number;
  lng: number;
  facility_kind?: FacilityKind;
  evacuation_candidate?: boolean;
}

export interface EvacuationEdge {
  id: string;
  a: string;
  b: string;
  kind: "town_link" | "facility_access";
  distance_m: number;
  duration_s: number;
  road_names: string[];
  geometry: GeoPoint[];
  routing_source: string;
  indicative_only: boolean;
}

export interface EvacuationResponse {
  schema_version: number;
  district: string;
  generated_at_utc: string;
  retrieved_on: string;
  data_kind: "openstreetmap_osrm_evacuation_network";
  attribution: Record<string, unknown>;
  bounds: { min_lat: number; max_lat: number; min_lng: number; max_lng: number };
  network_notes: string[];
  road_status: {
    status: "unavailable" | "available";
    message: string;
    verified_closures: Array<{ edge_id?: string; node_id?: string; reason?: string }>;
  };
  towns: Array<{
    node_id: string;
    location_id: string;
    name: string;
    lat: number;
    lng: number;
    current_district: string;
  }>;
  facilities: EvacuationFacility[];
  nodes: EvacuationNode[];
  edges: EvacuationEdge[];
  build: Record<string, unknown>;
  emergency_contacts: Array<{ label: string; number: string }>;
  safety_disclaimer: string;
}

export interface AssistantResponse {
  generated_at_utc: string;
  assistant_note: string;
  assistant_type: string;
  answer: string;
  location_id: string | null;
  location_name: string | null;
  data_basis: string[];
  risk_level: RiskLevel | null;
  probability_percent: number | null;
  sources: string[];
  limitations: string[];
  suggested_questions: string[];
}

export interface RiskHistoryResponse {
  data_kind: string;
  database: string;
  predictions: Array<{
    id: number;
    created_at_utc: string;
    source: string;
    location_id: string | null;
    risk_level: RiskLevel;
    probability_percent: number;
  }>;
  forecast_runs: Array<{
    id: number;
    created_at_utc: string;
    data_status: string;
    forecast_generated_at_utc: string;
    summary: Record<string, unknown>;
  }>;
}

export const RISK_FEATURE_ORDER: RiskFeatureKey[] = [
  "precipitation_mm",
  "rain_3d_mm",
  "rain_7d_mm",
  "temperature_mean_c",
  "relative_humidity_mean_pct",
  "soil_moisture_0_7",
  "soil_moisture_7_28",
  "river_discharge_m3s",
  "river_discharge_change_3d_m3s",
];

export const RISK_API_FALLBACK = "http://127.0.0.1:8010";

export function riskApiBaseUrl(): string {
  const configured = import.meta.env["VITE_RISK_API_URL"] as string | undefined;
  const isProduction = import.meta.env.PROD === true;
  const base = configured && configured.trim().length > 0 ? configured.trim() : RISK_API_FALLBACK;
  const trimmed = base.replace(/\/+$/, "");
  const lower = trimmed.toLowerCase();

  if (isProduction) {
    if (!configured || configured.trim().length === 0) {
      throw new Error(
        "VITE_RISK_API_URL is not set. Configure a public Risk Engine URL for production builds.",
      );
    }
    if (lower.includes("localhost") || lower.includes("127.0.0.1")) {
      throw new Error(
        "VITE_RISK_API_URL must not point to localhost or 127.0.0.1 in production. A real device cannot reach the development machine's loopback address.",
      );
    }
    if (!lower.startsWith("https://")) {
      throw new Error(
        "VITE_RISK_API_URL must use HTTPS in production.",
      );
    }
  } else if (lower.includes("localhost") || lower.includes("127.0.0.1")) {
    console.warn(
      `[risk-prediction] VITE_RISK_API_URL points to localhost/127.0.0.1 (${trimmed}); this works only for local development, not on a real device.`,
    );
  }
  return trimmed;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${riskApiBaseUrl()}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new Error(
      `Cannot reach the flood-risk API at ${riskApiBaseUrl()}. Start it with the RUNBOOK command and try again.`,
    );
  }

  if (!response.ok) {
    let detail = `Risk API request failed (${response.status}).`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
      else if (Array.isArray(body.detail)) {
        const first = body.detail[0] as { msg?: string } | undefined;
        if (first?.msg) detail = first.msg;
      }
    } catch {
      // Keep the status-based message.
    }
    throw new Error(detail);
  }

  return (await response.json()) as T;
}

export function fetchRiskInputs(): Promise<InputsResponse> {
  return requestJson<InputsResponse>("/api/risk/inputs");
}

export function fetchRiskMetadata(): Promise<MetadataResponse> {
  return requestJson<MetadataResponse>("/api/risk/metadata");
}

export function fetchRiskValidation(): Promise<ValidationResponse> {
  return requestJson<ValidationResponse>("/api/risk/validation");
}

export function predictRisk(
  features: RiskFeatures,
  context: PredictionContext = "user_input",
  locationId?: string | null,
): Promise<PredictionResponse> {
  return requestJson<PredictionResponse>("/api/risk/predict", {
    method: "POST",
    body: JSON.stringify({ features, context, ...(locationId ? { location_id: locationId } : {}) }),
  });
}

export function fetchRiskScenarios(features: RiskFeatures): Promise<ScenariosResponse> {
  return requestJson<ScenariosResponse>("/api/risk/scenarios", {
    method: "POST",
    body: JSON.stringify({ features }),
  });
}

export function fetchRiskLocations(refresh = false): Promise<LocationsResponse> {
  return requestJson<LocationsResponse>(`/api/risk/locations${refresh ? "?refresh=true" : ""}`);
}

export function fetchRiskEvacuation(): Promise<EvacuationResponse> {
  return requestJson<EvacuationResponse>("/api/risk/evacuation");
}

export function fetchRiskHistory(limit = 10): Promise<RiskHistoryResponse> {
  return requestJson<RiskHistoryResponse>(`/api/risk/history?limit=${limit}`);
}

export function askRiskAssistant(message: string, locationId?: string | null): Promise<AssistantResponse> {
  return requestJson<AssistantResponse>("/api/assistant/chat", {
    method: "POST",
    body: JSON.stringify({ message, ...(locationId ? { location_id: locationId } : {}) }),
  });
}
