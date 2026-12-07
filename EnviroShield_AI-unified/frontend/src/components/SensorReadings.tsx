/**
 * Shared sensor presentation: canonical risk levels, reading rows and the
 * provenance line (source + freshness) used by the map sheet and the owner's
 * sensor-location manager.
 *
 * Every risk label comes from `shared/risk_thresholds.json` through
 * `lib/risk-thresholds.generated.ts`. Nothing here invents a reading: a missing
 * value renders as "--" with a NO DATA badge.
 */

import { formatAge } from "@/lib/local-cache";
import {
  SOURCE_KIND_LABEL,
  TELEMETRY_PHASE_LABEL,
  sourceKindOf,
  type TelemetryPhase,
} from "@/lib/cloud-telemetry";
import {
  classifySensorRisk,
  normalizeRiskLabel,
  type SensorKey,
  type SensorRiskLevel,
} from "@/lib/risk-thresholds.generated";
import { DEVICE_TYPE_LABEL, type SensorDeviceType } from "@/lib/sensor-devices";
import type { SensorTelemetry } from "@/lib/sync";

/** Marks a device as a simulation entity rather than installed hardware. */
export function DeviceTypeBadge({ deviceType }: { deviceType: SensorDeviceType }) {
  const simulated = deviceType === "simulated";
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide ${
        simulated
          ? "border-info/50 bg-info/10 text-info"
          : "border-safe/50 bg-safe/10 text-safe"
      }`}
    >
      {DEVICE_TYPE_LABEL[deviceType]}
    </span>
  );
}

/**
 * Plain-language disclosure for a demo coordinate. Never claims the position is
 * a real installation site, and never blames the reader's phone GPS.
 */
export function DemoLocationNote() {
  return (
    <p className="rounded-lg border border-warn/30 bg-warn/10 px-2 py-1.5 text-[10px] leading-relaxed text-warn">
      <span className="font-black uppercase tracking-wide">Demo / simulation location</span> — these
      coordinates are a demonstration position on the offline map, not a surveyed physical sensor
      installation.
    </p>
  );
}

export const RISK_BADGE: Record<SensorRiskLevel, string> = {
  LOW: "border-safe/30 bg-safe/10 text-safe",
  MEDIUM: "border-warn/30 bg-warn/10 text-warn",
  HIGH: "border-warn/50 bg-warn/20 text-warn",
  CRITICAL: "border-danger/40 bg-danger/15 text-danger",
};

export const PHASE_BADGE: Record<TelemetryPhase, string> = {
  live: "border-safe/40 bg-safe/10 text-safe",
  simulation: "border-info/40 bg-info/10 text-info",
  stale: "border-warn/40 bg-warn/10 text-warn",
  offline: "border-danger/40 bg-danger/10 text-danger",
  waiting: "border-border bg-secondary/60 text-muted-foreground",
};

const RISK_ORDER: SensorRiskLevel[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

export function sensorLevel(
  sensor: SensorKey,
  value: number | null | undefined,
  label: string | null | undefined,
): SensorRiskLevel | null {
  return classifySensorRisk(sensor, value) ?? normalizeRiskLabel(label);
}

export function worstLevel(levels: (SensorRiskLevel | null)[]): SensorRiskLevel | null {
  let worst: SensorRiskLevel | null = null;
  for (const level of levels) {
    if (!level) continue;
    if (!worst || RISK_ORDER.indexOf(level) > RISK_ORDER.indexOf(worst)) worst = level;
  }
  return worst;
}

export function levelsOf(telemetry: SensorTelemetry | null | undefined) {
  return {
    flood: sensorLevel("flood", telemetry?.water_distance_cm, telemetry?.flood_risk),
    seismic: sensorLevel("earthquake", telemetry?.earthquake_level, telemetry?.earthquake_risk),
    air: sensorLevel("air", telemetry?.air_quality, telemetry?.air_risk),
    water: sensorLevel("water", telemetry?.water_quality, telemetry?.water_risk),
  };
}

export function worstLevelOf(
  telemetry: SensorTelemetry | null | undefined,
): SensorRiskLevel | null {
  const levels = levelsOf(telemetry);
  return worstLevel([levels.flood, levels.seismic, levels.air, levels.water]);
}

export function SensorReadingGrid({ telemetry }: { telemetry: SensorTelemetry | null }) {
  const levels = levelsOf(telemetry);
  const rows = [
    {
      label: "Flood clearance",
      value: telemetry?.water_distance_cm,
      unit: "cm",
      level: levels.flood,
    },
    { label: "Seismic", value: telemetry?.earthquake_level, unit: "index", level: levels.seismic },
    { label: "Air quality", value: telemetry?.air_quality, unit: "%", level: levels.air },
    { label: "Water quality", value: telemetry?.water_quality, unit: "%", level: levels.water },
  ];

  return (
    <div className="space-y-1.5">
      {rows.map((row) => (
        <div
          key={row.label}
          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 px-2.5 py-1.5 text-[11px]"
        >
          <span className="text-muted-foreground">{row.label}</span>
          <span className="flex items-center gap-1.5">
            <span className="font-bold text-foreground">
              {row.value != null ? `${row.value} ${row.unit}` : "—"}
            </span>
            {row.level ? (
              <span
                className={`rounded border px-1 text-[9px] font-black ${RISK_BADGE[row.level]}`}
              >
                {row.level}
              </span>
            ) : (
              <span className="rounded border border-border px-1 text-[9px] font-bold text-muted-foreground">
                NO DATA
              </span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

export function SensorProvenance({
  telemetry,
  phase,
}: {
  telemetry: SensorTelemetry | null;
  phase: TelemetryPhase;
}) {
  return (
    <div className="space-y-1">
      <span
        className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide ${PHASE_BADGE[phase]}`}
      >
        {TELEMETRY_PHASE_LABEL[phase]}
      </span>
      <p className="text-[10px] leading-relaxed text-muted-foreground">
        Source:{" "}
        <span className="font-bold text-foreground">
          {telemetry ? SOURCE_KIND_LABEL[sourceKindOf(telemetry)] : "NO DATA"}
        </span>{" "}
        · Last update {formatAge(telemetry?.created_at ?? null)}
      </p>
      <p className="text-[9px] leading-relaxed text-muted-foreground/80">
        Simulation reading — no physical sensor is installed at this device.
      </p>
    </div>
  );
}
