/**
 * Shared flood station presentation: canonical risk levels, reading rows and
 * the provenance line (source + freshness) used by the map sheet and the
 * owner's station manager.
 *
 * Every risk label comes from `shared/risk_thresholds.json` through
 * `lib/risk-thresholds.generated.ts`. Nothing here invents a reading: a missing
 * value renders as "—" with a NO DATA badge.
 */
import {
  formatLocalizedAge,
  localizePhaseLabel,
  localizeRiskLevel,
  localizeSourceKind,
} from "@/lib/i18n-core";
import { useI18n } from "@/lib/i18n";
import { sourceKindOf, type TelemetryPhase } from "@/lib/cloud-telemetry";
import {
  classifyFloodRisk,
  normalizeRiskLabel,
  type SensorRiskLevel,
} from "@/lib/risk-thresholds.generated";
import type { SensorDeviceType } from "@/lib/sensor-devices";
import type { SensorTelemetry } from "@/lib/sync";

export function DeviceTypeBadge({ deviceType }: { deviceType: SensorDeviceType }) {
  const { t } = useI18n();
  const simulated = deviceType === "simulated";
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide ${
        simulated ? "border-info/50 bg-info/10 text-info" : "border-safe/50 bg-safe/10 text-safe"
      }`}
    >
      {simulated ? t("sensor.simulatedBadge") : t("sensor.physicalBadge")}
    </span>
  );
}

export function DemoLocationNote() {
  const { t } = useI18n();
  return (
    <p className="rounded-lg border border-warn/30 bg-warn/10 px-2 py-1.5 text-[10px] leading-relaxed text-warn">
      <span className="font-black uppercase tracking-wide">{t("sensor.demoLocationTitle")}</span> —{" "}
      {t("sensor.demoLocationBody")}
    </p>
  );
}

export const RISK_BADGE: Record<SensorRiskLevel, string> = {
  NORMAL: "border-safe/30 bg-safe/10 text-safe",
  LOW: "border-safe/30 bg-safe/10 text-safe",
  MODERATE: "border-warn/30 bg-warn/10 text-warn",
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

const RISK_ORDER: SensorRiskLevel[] = ["NORMAL", "LOW", "MODERATE", "HIGH", "CRITICAL"];

export function sensorLevel(
  _sensor: "flood",
  value: number | null | undefined,
  label: string | null | undefined,
): SensorRiskLevel | null {
  return classifyFloodRisk(value) ?? normalizeRiskLabel(label);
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
    flood: sensorLevel("flood", telemetry?.river_water_level_m, telemetry?.risk_level),
  };
}

export function worstLevelOf(
  telemetry: SensorTelemetry | null | undefined,
): SensorRiskLevel | null {
  const levels = levelsOf(telemetry);
  return worstLevel([levels.flood]);
}

export function SensorReadingGrid({ telemetry }: { telemetry: SensorTelemetry | null }) {
  const { t } = useI18n();
  const level = levelsOf(telemetry).flood;
  const rows = [
    {
      id: "river",
      label: t("sensor.grid.riverLevel"),
      value: telemetry?.river_water_level_m,
      unit: "m",
    },
    {
      id: "rain",
      label: t("sensor.grid.rainfall"),
      value: telemetry?.rainfall_intensity_mm_h,
      unit: "mm/h",
    },
    {
      id: "rain24",
      label: t("sensor.grid.rain24h"),
      value: telemetry?.rainfall_24h_mm,
      unit: "mm",
    },
    {
      id: "rain72",
      label: "Rainfall 72 h",
      value: telemetry?.rainfall_72h_mm,
      unit: "mm",
    },
    {
      id: "rise",
      label: t("sensor.grid.riseRate"),
      value: telemetry?.water_level_rise_rate_m_h,
      unit: "m/h",
    },
    {
      id: "discharge",
      label: t("sensor.grid.discharge"),
      value: telemetry?.river_discharge_m3_s,
      unit: "m³/s",
    },
    {
      id: "soil",
      label: t("sensor.grid.soilMoisture"),
      value: telemetry?.soil_moisture_pct,
      unit: "%",
    },
    {
      id: "reservoir",
      label: t("sensor.grid.reservoir"),
      value: telemetry?.reservoir_level_m,
      unit: "m",
    },
    {
      id: "inflow",
      label: "Reservoir inflow",
      value: telemetry?.reservoir_inflow_m3_s,
      unit: "m³/s",
    },
    {
      id: "outflow",
      label: "Reservoir outflow",
      value: telemetry?.reservoir_outflow_m3_s,
      unit: "m³/s",
    },
  ];

  return (
    <div className="space-y-1.5">
      {rows.map((row) => (
        <div
          key={row.id}
          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 px-2.5 py-1.5 text-[11px]"
        >
          <span className="text-muted-foreground">{row.label}</span>
          <span className="flex items-center gap-1.5">
            <span className="font-bold text-foreground">
              {row.value != null ? `${row.value} ${row.unit}` : "—"}
            </span>
            {row.id === "river" && level ? (
              <span className={`rounded border px-1 text-[9px] font-black ${RISK_BADGE[level]}`}>
                {localizeRiskLevel(level, t)}
              </span>
            ) : null}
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
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <span
        className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide ${PHASE_BADGE[phase]}`}
      >
        {localizePhaseLabel(phase, t)}
      </span>
      <p className="text-[10px] leading-relaxed text-muted-foreground">
        {t("sensor.provenance.source")}:{" "}
        <span className="font-bold text-foreground">
          {telemetry ? localizeSourceKind(sourceKindOf(telemetry), t) : t("common.noDataCaps")}
        </span>{" "}
        ·{" "}
        {t("sensor.provenance.lastUpdate", {
          age: formatLocalizedAge(telemetry?.created_at ?? null, t),
        })}
      </p>
      <p className="text-[9px] leading-relaxed text-muted-foreground/80">
        {t("sensor.provenance.simNote")}
      </p>
    </div>
  );
}
