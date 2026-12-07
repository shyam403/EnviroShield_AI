// GENERATED FILE - DO NOT EDIT BY HAND.
// Source of truth: shared/risk_thresholds.json (version 1)
// Regenerate with: node scripts/gen_risk_thresholds.mjs
// spec-sha256: a2278ac71b8ef4e6e68a4db0637368e6cb99137417f1371cd657b0cd43c63047
/* eslint-disable */

export const RISK_SPEC_VERSION = 1;
export const RISK_SPEC_SHA256 = "a2278ac71b8ef4e6e68a4db0637368e6cb99137417f1371cd657b0cd43c63047";

export type SensorKey = "flood" | "air" | "water" | "earthquake";
export type SensorRiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export interface DescendingSensorSpec {
  readonly direction: "lower-is-worse";
  readonly field: string;
  readonly unit: string;
  readonly range: readonly [number, number];
  readonly criticalMax: number | null;
  readonly highMax: number;
  readonly mediumMax: number;
}

export interface AscendingSensorSpec {
  readonly direction: "higher-is-worse";
  readonly field: string;
  readonly unit: string;
  readonly range: readonly [number, number];
  readonly highMin: number;
  readonly mediumMin: number;
}

export type SensorSpec = DescendingSensorSpec | AscendingSensorSpec;

export const UNKNOWN_LABEL_FALLBACK: SensorRiskLevel = "MEDIUM";

export const SENSOR_THRESHOLDS: Readonly<Record<SensorKey, SensorSpec>> = {
  flood: { direction: "lower-is-worse", field: "water_distance_cm", unit: "cm", range: [0, 200], criticalMax: 8, highMax: 12, mediumMax: 20 },
  air: { direction: "lower-is-worse", field: "air_quality", unit: "percent-purity", range: [0, 100], criticalMax: null, highMax: 54, mediumMax: 69 },
  water: { direction: "lower-is-worse", field: "water_quality", unit: "percent-purity", range: [0, 100], criticalMax: null, highMax: 64, mediumMax: 79 },
  earthquake: { direction: "higher-is-worse", field: "earthquake_level", unit: "seismic-index", range: [0, 100], highMin: 25, mediumMin: 18 },
};

export const RISK_LABEL_ALIASES: Readonly<Record<string, SensorRiskLevel>> = {
  "CRITICAL": "CRITICAL",
  "SEVERE": "CRITICAL",
  "HIGH": "HIGH",
  "RED": "HIGH",
  "DANGEROUS": "HIGH",
  "MEDIUM": "MEDIUM",
  "MODERATE": "MEDIUM",
  "YELLOW": "MEDIUM",
  "ELEVATED": "MEDIUM",
  "WARNING": "MEDIUM",
  "POOR": "MEDIUM",
  "UNSAFE": "MEDIUM",
  "LOW": "LOW",
  "SAFE": "LOW",
  "STABLE": "LOW",
  "GOOD": "LOW",
  "NORMAL": "LOW",
  "GREEN": "LOW",
};

export function classifySensorRisk(
  sensor: SensorKey,
  value: number | null | undefined,
): SensorRiskLevel | null {
  if (value == null || !Number.isFinite(value)) return null;
  const spec = SENSOR_THRESHOLDS[sensor];
  if (spec.direction === "higher-is-worse") {
    if (value >= spec.highMin) return "HIGH";
    if (value >= spec.mediumMin) return "MEDIUM";
    return "LOW";
  }
  if (spec.criticalMax != null && value <= spec.criticalMax) return "CRITICAL";
  if (value <= spec.highMax) return "HIGH";
  if (value <= spec.mediumMax) return "MEDIUM";
  return "LOW";
}

export function normalizeRiskLabel(
  label: string | null | undefined,
): SensorRiskLevel | null {
  if (label == null) return null;
  const key = String(label).trim().toUpperCase();
  if (!key) return null;
  const mapped = RISK_LABEL_ALIASES[key];
  if (mapped !== undefined) return mapped;
  if (/^CRIT|^SEVERE/.test(key)) return "CRITICAL";
  if (/^HIGH|^DANGER|^RED/.test(key)) return "HIGH";
  if (/^MED|^MOD|^WARN|^ELEV|^POOR|^UNSAFE/.test(key)) return "MEDIUM";
  if (/^LOW|^SAFE|^GOOD|^STABLE|^NORM|^GREEN/.test(key)) return "LOW";
  return UNKNOWN_LABEL_FALLBACK;
}

export function isRecognisedRiskLabel(label: string | null | undefined): boolean {
  if (label == null) return false;
  const key = String(label).trim().toUpperCase();
  if (!key) return false;
  if (RISK_LABEL_ALIASES[key] !== undefined) return true;
  return /^(CRIT|SEVERE|HIGH|DANGER|RED|MED|MOD|WARN|ELEV|POOR|UNSAFE|LOW|SAFE|GOOD|STABLE|NORM|GREEN)/.test(key);
}
