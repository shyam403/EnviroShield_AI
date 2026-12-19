import {
  FLOOD_THRESHOLDS,
  classifyFloodRisk,
  normalizeRiskLabel,
  type SensorRiskLevel,
} from "./risk-thresholds.generated.ts";

export type AlertTier = "normal" | "warning" | "high" | "critical";
export type FloodCriticalSensorKey =
  | "flood"
  | "rainfall"
  | "rise_rate"
  | "soil_moisture"
  | "reservoir";

export const CRITICAL_TIER_THRESHOLDS = {
  warning: 50,
  high: 75,
  critical: 90,
} as const;

export interface SensorCriticalInfo {
  sensor: FloodCriticalSensorKey;
  label: string;
  percent: number;
  tier: AlertTier;
  risk: SensorRiskLevel;
  hasNumericReading: boolean;
  valueText: string;
}

export interface CriticalPercentEvaluation {
  overallPercent: number;
  tier: AlertTier;
  dominantSensor: FloodCriticalSensorKey | null;
  dominantLabel: string | null;
  sensors: Record<FloodCriticalSensorKey, SensorCriticalInfo>;
}

export interface TelemetryCriticalInput {
  river_water_level_m?: number | null;
  flood_risk?: string | null;
  risk_level?: string | null;
  rainfall_intensity_mm_h?: number | null;
  rainfall_24h_mm?: number | null;
  water_level_rise_rate_m_h?: number | null;
  soil_moisture_pct?: number | null;
  reservoir_level_m?: number | null;
}

const SENSOR_LABELS: Record<FloodCriticalSensorKey, string> = {
  flood: "River Water Level",
  rainfall: "Rainfall Intensity",
  rise_rate: "Water Rise Rate",
  soil_moisture: "Soil Moisture",
  reservoir: "Reservoir Level",
};

const LABEL_FALLBACK_PERCENT: Record<SensorRiskLevel, number> = {
  NORMAL: 12,
  LOW: 35,
  MODERATE: 58,
  HIGH: 80,
  CRITICAL: 94,
};

const SENSOR_KEYS: readonly FloodCriticalSensorKey[] = [
  "flood",
  "rainfall",
  "rise_rate",
  "soil_moisture",
  "reservoir",
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function mapRange(
  value: number,
  inStart: number,
  inEnd: number,
  outStart: number,
  outEnd: number,
): number {
  if (inStart === inEnd) return outEnd;
  const ratio = clamp((value - inStart) / (inEnd - inStart), 0, 1);
  return Math.round(outStart + ratio * (outEnd - outStart));
}

function percentFromHigherIsWorse(
  value: number,
  lowMin: number,
  moderateMin: number,
  highMin: number,
  criticalMin: number,
  rangeMin: number,
  rangeMax: number,
): number {
  const clamped = clamp(value, rangeMin, rangeMax);
  if (clamped >= criticalMin) return mapRange(clamped, criticalMin, rangeMax, 90, 100);
  if (clamped >= highMin) return mapRange(clamped, highMin, criticalMin, 75, 89);
  if (clamped >= moderateMin) return mapRange(clamped, moderateMin, highMin, 50, 74);
  if (clamped >= lowMin) return mapRange(clamped, lowMin, moderateMin, 30, 49);
  return mapRange(clamped, rangeMin, lowMin, 0, 29);
}

function classifyHigherIsWorse(
  value: number | null,
  lowMin: number,
  moderateMin: number,
  highMin: number,
  criticalMin: number,
): SensorRiskLevel | null {
  if (value === null) return null;
  if (value >= criticalMin) return "CRITICAL";
  if (value >= highMin) return "HIGH";
  if (value >= moderateMin) return "MODERATE";
  if (value >= lowMin) return "LOW";
  return "NORMAL";
}

/**
 * Computes a 0-100% flood criticality score calibrated to R1's
 * `shared/risk_thresholds.json` (version 2) and `shared/flood_telemetry_contract.json`:
 * - NORMAL   ->  0% - 29% (Normal tier)
 * - LOW      -> 30% - 49% (Normal tier)
 * - MODERATE -> 50% - 74% (Warning tier starts at 50%)
 * - HIGH     -> 75% - 89% (High tier starts at 75%)
 * - CRITICAL -> 90% - 100% (Critical tier starts at 90%)
 */
export function computeSensorCriticalPercent(
  sensor: FloodCriticalSensorKey,
  value: number | null | undefined,
  fallbackLabel?: string | null,
): number {
  const numeric = parseFiniteNumber(value);
  if (numeric === null) {
    const normalized = normalizeRiskLabel(fallbackLabel);
    return normalized ? LABEL_FALLBACK_PERCENT[normalized] : 0;
  }

  switch (sensor) {
    case "flood":
      return percentFromHigherIsWorse(
        numeric,
        FLOOD_THRESHOLDS.lowMin,
        FLOOD_THRESHOLDS.moderateMin,
        FLOOD_THRESHOLDS.highMin,
        FLOOD_THRESHOLDS.criticalMin,
        FLOOD_THRESHOLDS.range[0],
        FLOOD_THRESHOLDS.range[1],
      );
    case "rainfall":
      return percentFromHigherIsWorse(numeric, 8, 15, 30, 65, 0, 120);
    case "rise_rate":
      return percentFromHigherIsWorse(Math.max(0, numeric), 0.1, 0.25, 0.5, 1.0, 0, 2.5);
    case "soil_moisture":
      return percentFromHigherIsWorse(numeric, 40, 60, 75, 90, 0, 100);
    case "reservoir":
      return percentFromHigherIsWorse(numeric, 10, 14, 18, 22, 0, 30);
  }
}

export function tierFromCriticalPercent(percent: number): AlertTier {
  if (percent >= CRITICAL_TIER_THRESHOLDS.critical) return "critical";
  if (percent >= CRITICAL_TIER_THRESHOLDS.high) return "high";
  if (percent >= CRITICAL_TIER_THRESHOLDS.warning) return "warning";
  return "normal";
}

function formatSensorReading(sensor: FloodCriticalSensorKey, value: number | null): string {
  if (value === null) return "--";
  switch (sensor) {
    case "flood":
      return `${value.toFixed(2)} m`;
    case "rainfall":
      return `${value.toFixed(1)} mm/h`;
    case "rise_rate":
      return `${value > 0 ? "+" : ""}${value.toFixed(2)} m/h`;
    case "soil_moisture":
      return `${Math.round(value)}%`;
    case "reservoir":
      return `${value.toFixed(2)} m`;
  }
}

export function evaluateCriticalPercent(
  telemetry: TelemetryCriticalInput | null | undefined,
): CriticalPercentEvaluation {
  const current = telemetry ?? {};

  const buildSensor = (
    sensor: FloodCriticalSensorKey,
    rawValue: number | null | undefined,
    rawLabel?: string | null,
  ): SensorCriticalInfo => {
    const numeric = parseFiniteNumber(rawValue);
    let derived: SensorRiskLevel | null = null;
    switch (sensor) {
      case "flood":
        derived = classifyFloodRisk(numeric);
        break;
      case "rainfall":
        derived = classifyHigherIsWorse(numeric, 8, 15, 30, 65);
        break;
      case "rise_rate":
        derived = classifyHigherIsWorse(numeric !== null ? Math.max(0, numeric) : null, 0.1, 0.25, 0.5, 1.0);
        break;
      case "soil_moisture":
        derived = classifyHigherIsWorse(numeric, 40, 60, 75, 90);
        break;
      case "reservoir":
        derived = classifyHigherIsWorse(numeric, 10, 14, 18, 22);
        break;
    }
    const fromLabel = normalizeRiskLabel(rawLabel);
    const risk: SensorRiskLevel = derived ?? fromLabel ?? "NORMAL";
    const percent = computeSensorCriticalPercent(sensor, numeric, rawLabel);
    return {
      sensor,
      label: SENSOR_LABELS[sensor],
      percent,
      tier: tierFromCriticalPercent(percent),
      risk,
      hasNumericReading: numeric !== null,
      valueText: formatSensorReading(sensor, numeric),
    };
  };

  const sensors: Record<FloodCriticalSensorKey, SensorCriticalInfo> = {
    flood: buildSensor("flood", current.river_water_level_m, current.flood_risk ?? current.risk_level),
    rainfall: buildSensor("rainfall", current.rainfall_intensity_mm_h),
    rise_rate: buildSensor("rise_rate", current.water_level_rise_rate_m_h),
    soil_moisture: buildSensor("soil_moisture", current.soil_moisture_pct),
    reservoir: buildSensor("reservoir", current.reservoir_level_m),
  };

  let overallPercent = 0;
  let dominantSensor: FloodCriticalSensorKey | null = null;

  for (const key of SENSOR_KEYS) {
    const info = sensors[key];
    if (info.percent > overallPercent) {
      overallPercent = info.percent;
      dominantSensor = key;
    }
  }

  return {
    overallPercent,
    tier: tierFromCriticalPercent(overallPercent),
    dominantSensor,
    dominantLabel: dominantSensor ? sensors[dominantSensor].label : null,
    sensors,
  };
}

export interface AlertTriggerSnapshot {
  percent: number;
  tier: AlertTier;
  dominantSensor: FloodCriticalSensorKey | null;
  alertedAt: number;
}

export interface AlertDecision {
  shouldNotify: boolean;
  reason:
    | "disabled"
    | "below-threshold"
    | "crossed-threshold"
    | "tier-escalated"
    | "hazard-changed"
    | "cooldown-escalation"
    | "suppressed";
  nextSnapshot: AlertTriggerSnapshot | null;
}

const TIER_RANK: Record<AlertTier, number> = {
  normal: 0,
  warning: 1,
  high: 2,
  critical: 3,
};

export const DEFAULT_ALERT_COOLDOWN_MS = 90_000;

/**
 * Decides whether a live telemetry evaluation should fire a user alert notification
 * based on the configured critical percentage threshold and cooldown/escalation rules.
 */
export function shouldTriggerCriticalAlert(
  previous: AlertTriggerSnapshot | null,
  evaluation: CriticalPercentEvaluation,
  options: {
    enabled: boolean;
    thresholdPercent: number;
    cooldownMs?: number;
  },
  now = Date.now(),
): AlertDecision {
  if (!options.enabled) {
    return { shouldNotify: false, reason: "disabled", nextSnapshot: previous };
  }

  const effectiveThreshold = Math.max(CRITICAL_TIER_THRESHOLDS.warning, options.thresholdPercent);
  if (evaluation.tier === "normal" || evaluation.overallPercent < effectiveThreshold) {
    return { shouldNotify: false, reason: "below-threshold", nextSnapshot: null };
  }

  const nextSnapshot: AlertTriggerSnapshot = {
    percent: evaluation.overallPercent,
    tier: evaluation.tier,
    dominantSensor: evaluation.dominantSensor,
    alertedAt: now,
  };

  if (!previous) {
    return { shouldNotify: true, reason: "crossed-threshold", nextSnapshot };
  }

  if (TIER_RANK[evaluation.tier] > TIER_RANK[previous.tier]) {
    return { shouldNotify: true, reason: "tier-escalated", nextSnapshot };
  }

  if (evaluation.dominantSensor !== null && evaluation.dominantSensor !== previous.dominantSensor) {
    return { shouldNotify: true, reason: "hazard-changed", nextSnapshot };
  }

  const cooldownMs = options.cooldownMs ?? DEFAULT_ALERT_COOLDOWN_MS;
  const elapsed = now - previous.alertedAt;
  if (
    elapsed >= cooldownMs &&
    (evaluation.overallPercent - previous.percent >= 5 || evaluation.tier === "critical")
  ) {
    return { shouldNotify: true, reason: "cooldown-escalation", nextSnapshot };
  }

  return { shouldNotify: false, reason: "suppressed", nextSnapshot: previous };
}
