// GENERATED FILE - DO NOT EDIT BY HAND.
// Source of truth: shared/risk_thresholds.json (version 2)
// Regenerate with: node scripts/gen_risk_thresholds.mjs
// spec-sha256: d6ce31f2b00a522251ff722c056c5f7948dbbeb6deb4f9b1b20f595353ace017
/* eslint-disable */

export const RISK_SPEC_VERSION = 2;
export const RISK_SPEC_SHA256 = "d6ce31f2b00a522251ff722c056c5f7948dbbeb6deb4f9b1b20f595353ace017";

export type SensorRiskLevel = "NORMAL" | "LOW" | "MODERATE" | "HIGH" | "CRITICAL";
export type FloodSensorKey = "flood";

export interface FloodThresholdSpec {
  readonly field: "river_water_level_m";
  readonly unit: "m";
  readonly direction: "higher-is-worse";
  readonly range: readonly [number, number];
  readonly criticalMin: number;
  readonly highMin: number;
  readonly moderateMin: number;
  readonly lowMin: number;
}

export const UNKNOWN_LABEL_FALLBACK: SensorRiskLevel = "MODERATE";

export const FLOOD_THRESHOLDS: FloodThresholdSpec = { field: "river_water_level_m", unit: "m", direction: "higher-is-worse", range: [0, 30], criticalMin: 8, highMin: 6, moderateMin: 4.5, lowMin: 3 };
export const SENSOR_THRESHOLDS = { flood: FLOOD_THRESHOLDS } as const;

export const RISK_LABEL_ALIASES: Readonly<Record<string, SensorRiskLevel>> = {
  "CRITICAL": "CRITICAL",
  "SEVERE": "CRITICAL",
  "HIGH": "HIGH",
  "WARNING": "HIGH",
  "MODERATE": "MODERATE",
  "MEDIUM": "MODERATE",
  "ELEVATED": "MODERATE",
  "LOW": "LOW",
  "WATCH": "LOW",
  "NORMAL": "NORMAL",
  "SAFE": "NORMAL",
  "GREEN": "NORMAL",
  "STABLE": "NORMAL",
};

export const FLOOD_ALERT_SEVERITY: Readonly<Record<SensorRiskLevel, string | null>> = {
  NORMAL: null,
  LOW: null,
  MODERATE: "watch",
  HIGH: "warning",
  CRITICAL: "severe",
};

export function classifyFloodRisk(levelM: number | null | undefined): SensorRiskLevel | null {
  if (levelM == null || !Number.isFinite(levelM)) return null;
  if (levelM >= FLOOD_THRESHOLDS.criticalMin) return "CRITICAL";
  if (levelM >= FLOOD_THRESHOLDS.highMin) return "HIGH";
  if (levelM >= FLOOD_THRESHOLDS.moderateMin) return "MODERATE";
  if (levelM >= FLOOD_THRESHOLDS.lowMin) return "LOW";
  return "NORMAL";
}

export function classifySensorRisk(
  sensor: FloodSensorKey,
  value: number | null | undefined,
): SensorRiskLevel | null {
  if (sensor !== "flood") return null;
  return classifyFloodRisk(value);
}

export function normalizeRiskLabel(
  label: string | null | undefined,
): SensorRiskLevel | null {
  if (label == null) return null;
  const key = String(label).trim().toUpperCase();
  if (!key) return null;
  const mapped = RISK_LABEL_ALIASES[key];
  if (mapped !== undefined) return mapped;
  return UNKNOWN_LABEL_FALLBACK;
}

export function isRecognisedRiskLabel(label: string | null | undefined): boolean {
  if (label == null) return false;
  const key = String(label).trim().toUpperCase();
  if (!key) return false;
  if (RISK_LABEL_ALIASES[key] !== undefined) return true;
  return /^(CRIT|SEVERE|HIGH|WARN|MOD|MED|ELEV|LOW|WATCH|NORM|SAFE|GREEN|STABLE)/.test(key);
}
