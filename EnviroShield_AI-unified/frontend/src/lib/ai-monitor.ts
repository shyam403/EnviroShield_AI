import {
  classifyFloodRisk,
  normalizeRiskLabel,
  type SensorRiskLevel,
} from "./risk-thresholds.generated.ts";
import {
  evaluateCriticalPercent,
  type AlertTier,
  type CriticalPercentEvaluation,
} from "./critical-percent.ts";

export type LocalRisk = "none" | "green" | "yellow" | "red";
export type AIMode = "online" | "offline";
export type AISeverity = "safe" | "caution" | "high" | "critical";
export type RiskLevel = SensorRiskLevel;

export type TelemetryRiskInput = {
  river_water_level_m?: number | null;
  flood_risk?: string | null;
  risk_level?: string | null;
  rainfall_intensity_mm_h?: number | null;
  rainfall_24h_mm?: number | null;
  water_level_rise_rate_m_h?: number | null;
  soil_moisture_pct?: number | null;
  reservoir_level_m?: number | null;
  mode?: string | null;
  sensor_timestamp?: string | null;
  created_at?: string | null;
};

export interface TelemetryAlert {
  id: string;
  type: string;
  sensor: string;
  value: string;
  risk: RiskLevel;
  criticalPercent?: number;
  severity: "info" | "watch" | "warning" | "severe";
  message: string;
  source: string;
  timestamp: string;
}

export interface RiskLabelMismatch {
  sensor: "flood";
  /** Risk level the supplied label mapped to. */
  label: RiskLevel;
  /** Risk level derived from the numeric reading, which wins. */
  derived: RiskLevel;
}

export interface TelemetryRiskResult {
  overallRisk: RiskLevel;
  isSafe: boolean;
  severity: AISeverity;
  criticalPercent: number;
  criticalTier: AlertTier;
  criticalEvaluation: CriticalPercentEvaluation;
  alerts: TelemetryAlert[];
  reason: string;
  dominantRisk: string | null;
  /** Diagnostics: supplied labels that disagree with the numeric reading. */
  labelMismatch: RiskLabelMismatch[];
}

export interface AIMonitorInput {
  online: boolean;
  datasetAvailable: boolean;
  gpsAvailable: boolean;
  gpsOutsideMap: boolean;
  risk: LocalRisk;
  hazardAhead: boolean;
  routeSafetyScore: number | null;
  dangerousSections: number;
  remainingDistanceM: number | null;
  nearestSafeZoneName: string | null;
  nearestSafeZoneDistanceM: number | null;
  dataFreshness: string;
}

export interface AIMonitorResult {
  mode: AIMode;
  severity: AISeverity;
  score: number;
  title: string;
  summary: string;
  actions: string[];
  signals: string[];
  confidence: "high" | "medium" | "limited";
  updatedAt: number;
  sourceLabel: string;
}

const riskToSeverity = (risk: RiskLevel): AISeverity => {
  switch (risk) {
    case "CRITICAL":
      return "critical";
    case "HIGH":
      return "high";
    case "MODERATE":
      return "caution";
    default:
      return "safe";
  }
};

const parseNumber = (value: number | null | undefined): number | null => {
  if (typeof value !== "number" || Number.isNaN(value) || !Number.isFinite(value)) return null;
  return value;
};

/**
 * Flood risk comes from shared/risk_thresholds.json v2 through the generated
 * binding: river water level in metres, higher is worse, five risk levels.
 * The thresholds are configurable local operational thresholds, not official
 * river danger levels.
 *
 * Also computes R2's 0-100% criticality score (`criticalPercent`,
 * `criticalTier`, `criticalEvaluation`) for alert notifications and gauges.
 */
export function evaluateOverallRisk(
  telemetry: TelemetryRiskInput | null | undefined,
): TelemetryRiskResult {
  const current = telemetry ?? {};
  const labelMismatch: RiskLabelMismatch[] = [];

  const levelM = parseNumber(current.river_water_level_m);
  const derived = classifyFloodRisk(levelM);
  const fromLabel = normalizeRiskLabel(current.flood_risk ?? current.risk_level);
  if (derived && fromLabel && derived !== fromLabel) {
    labelMismatch.push({ sensor: "flood", label: fromLabel, derived });
  }
  const overallRisk: RiskLevel = derived ?? fromLabel ?? "NORMAL";
  const criticalEvaluation = evaluateCriticalPercent(current);

  const timestamp = current.sensor_timestamp ?? current.created_at ?? new Date().toISOString();
  const alerts: TelemetryAlert[] = [];
  const active = overallRisk === "MODERATE" || overallRisk === "HIGH" || overallRisk === "CRITICAL";

  if (active) {
    const severity =
      overallRisk === "CRITICAL" ? "severe" : overallRisk === "HIGH" ? "warning" : "watch";
    const message =
      overallRisk === "CRITICAL"
        ? "River water level is in the critical flood band. Immediate evacuation is recommended."
        : overallRisk === "HIGH"
          ? "River water level is in the high flood-risk band. Move to higher ground and follow local advisories."
          : "River water level is in the moderate flood-watch band. Stay informed and monitor updates.";
    alerts.push({
      id: `flood-river-level-${timestamp}`,
      type: "Flood",
      sensor: "river_water_level_m",
      value: levelM != null ? `${levelM.toFixed(2)} m` : "--",
      risk: overallRisk,
      criticalPercent: criticalEvaluation.sensors.flood.percent,
      severity,
      message,
      source: "telemetry",
      timestamp,
    });
  }

  const reason =
    overallRisk === "NORMAL"
      ? "River water level is below all configured flood thresholds."
      : `${overallRisk} flood risk based on river water level${levelM != null ? ` (${levelM.toFixed(2)} m)` : ""}.`;

  return {
    overallRisk,
    isSafe: overallRisk === "NORMAL" || overallRisk === "LOW",
    severity: riskToSeverity(overallRisk),
    criticalPercent: criticalEvaluation.overallPercent,
    criticalTier: criticalEvaluation.tier,
    criticalEvaluation,
    alerts,
    reason,
    dominantRisk: active ? overallRisk : null,
    labelMismatch,
  };
}

/**
 * EnviroShield AI Monitor V1
 *
 * This is deliberately an on-device decision engine. It works without
 * internet and becomes more current when online dataset synchronization
 * succeeds. It never invents live hazard information.
 */
export function assessSituation(input: AIMonitorInput, now = Date.now()): AIMonitorResult {
  const mode: AIMode = input.online && input.datasetAvailable ? "online" : "offline";
  const signals: string[] = [];
  const actions: string[] = [];

  let score = 100;

  if (!input.gpsAvailable) {
    score -= 18;
    signals.push("GPS position is unavailable");
    actions.push("Set your position manually on the stored map");
  } else if (input.gpsOutsideMap) {
    score -= 12;
    signals.push("Live GPS is outside the stored offline map");
    actions.push("Do not use long-distance offline routing from this GPS position");
    actions.push("Select a valid position on the stored map before routing");
  } else {
    signals.push("Position is available for local assessment");
  }

  if (input.risk === "red") {
    score -= 42;
    signals.push("Current stored zone is high risk");
    actions.push("Move away from the high-risk zone toward safer or elevated ground");
  } else if (input.risk === "yellow") {
    score -= 22;
    signals.push("Current stored zone requires caution");
    actions.push("Prefer a safer route and avoid low-lying or blocked sections");
  } else if (input.risk === "green") {
    signals.push("Current stored zone is marked safer / elevated");
  } else {
    signals.push("No stored hazard zone is currently assigned to this position");
  }

  if (input.hazardAhead) {
    score -= 30;
    signals.push("Selected route contains a hazard ahead");
    actions.push("Use the safer alternative route if one is available");
  }

  if (input.routeSafetyScore != null) {
    if (input.routeSafetyScore < 50) {
      score -= 24;
      signals.push(`Current route safety score is ${input.routeSafetyScore}/100`);
    } else if (input.routeSafetyScore < 78) {
      score -= 10;
      signals.push(`Current route safety score is ${input.routeSafetyScore}/100`);
    } else {
      signals.push(`Current route safety score is ${input.routeSafetyScore}/100`);
    }
  }

  if (input.dangerousSections > 0) {
    score -= Math.min(18, input.dangerousSections * 6);
    signals.push(
      `${input.dangerousSections} dangerous route section${input.dangerousSections === 1 ? "" : "s"} detected`,
    );
  }

  if (input.nearestSafeZoneName && input.nearestSafeZoneDistanceM != null) {
    const distanceKm = input.nearestSafeZoneDistanceM / 1000;
    signals.push(
      `Nearest stored safe zone: ${input.nearestSafeZoneName} (${distanceKm.toFixed(1)} km)`,
    );
    if (input.risk === "red" || input.hazardAhead) {
      actions.push(`Consider ${input.nearestSafeZoneName} as the next safe destination`);
    }
  }

  if (mode === "offline") {
    signals.push("Assessment is running locally from stored/cached disaster data");
  } else {
    signals.push(`Online data available · ${input.dataFreshness}`);
  }

  score = Math.max(0, Math.min(100, score));

  let severity: AISeverity = "safe";
  let title = "Conditions look stable";
  let summary = "No high-priority hazard signal is currently detected in the stored disaster data.";
  let confidence: AIMonitorResult["confidence"] = mode === "online" ? "high" : "medium";

  if (score < 35 || (input.risk === "red" && input.hazardAhead)) {
    severity = "critical";
    title = "Immediate caution required";
    summary =
      "Multiple high-risk signals are active. Avoid hazardous sections and move toward a safer destination.";
  } else if (score < 60 || input.risk === "red" || input.hazardAhead) {
    severity = "high";
    title = "High-risk conditions detected";
    summary =
      "The current stored data indicates a significant hazard. Prefer the safest available route and avoid red-zone sections.";
  } else if (score < 80 || input.risk === "yellow" || input.dangerousSections > 0) {
    severity = "caution";
    title = "Stay alert";
    summary =
      "Caution signals are present. Keep monitoring the route and prefer safer or elevated areas.";
  }

  if (!input.datasetAvailable) {
    confidence = "limited";
    summary +=
      " The stored disaster dataset is limited, so this assessment should not be treated as a live official warning.";
  }

  if (!input.gpsAvailable || input.gpsOutsideMap) {
    confidence = "limited";
  }

  return {
    mode,
    severity,
    score,
    title,
    summary,
    actions: Array.from(new Set(actions)).slice(0, 3),
    signals: Array.from(new Set(signals)).slice(0, 6),
    confidence,
    updatedAt: now,
    sourceLabel:
      mode === "online"
        ? "Local AI + latest synced disaster dataset"
        : "Local AI + stored offline disaster dataset",
  };
}
