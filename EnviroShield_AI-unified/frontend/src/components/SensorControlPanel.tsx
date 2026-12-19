import { useEffect, useMemo, useState } from "react";

import {
  classifyFloodRisk,
  FLOOD_THRESHOLDS,
  type SensorRiskLevel,
} from "../lib/risk-thresholds.generated";
import { sourceKindOf, type TelemetrySourceKind } from "../lib/cloud-telemetry";
import { formatLocalizedAge, localizeRiskLevel, localizeSourceKind } from "../lib/i18n-core";
import { useI18n } from "../lib/i18n";
import type { SensorTelemetry } from "../lib/sync";

export interface SimulationValues {
  rainfallIntensityMmH: number;
  riverWaterLevelM: number;
  waterLevelRiseRateMh: number;
  soilMoisturePct: number;
  reservoirLevelM: number;
}

interface SensorControlPanelProps {
  telemetry: SensorTelemetry | null;
  onSave: (values: SimulationValues) => Promise<unknown>;
}

type DraftKey = "rain" | "level" | "rise" | "soil" | "reservoir";

interface FieldSpec {
  key: DraftKey;
  valueKey: keyof SimulationValues;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: string;
  hint: string;
}

const FIELDS: FieldSpec[] = [
  {
    key: "level",
    valueKey: "riverWaterLevelM",
    label: "River water level",
    unit: "m",
    min: 0,
    max: 30,
    step: "0.01",
    hint: `Configurable thresholds: ≥${FLOOD_THRESHOLDS.criticalMin} CRITICAL, ≥${FLOOD_THRESHOLDS.highMin} HIGH, ≥${FLOOD_THRESHOLDS.moderateMin} MODERATE, ≥${FLOOD_THRESHOLDS.lowMin} LOW`,
  },
  {
    key: "rain",
    valueKey: "rainfallIntensityMmH",
    label: "Rainfall intensity",
    unit: "mm/h",
    min: 0,
    max: 500,
    step: "0.1",
    hint: "Simulated direct reading",
  },
  {
    key: "rise",
    valueKey: "waterLevelRiseRateMh",
    label: "Water rise rate",
    unit: "m/h",
    min: -5,
    max: 10,
    step: "0.01",
    hint: "Derived rate of change",
  },
  {
    key: "soil",
    valueKey: "soilMoisturePct",
    label: "Soil moisture",
    unit: "%",
    min: 0,
    max: 100,
    step: "1",
    hint: "Simulated direct reading",
  },
  {
    key: "reservoir",
    valueKey: "reservoirLevelM",
    label: "Reservoir level",
    unit: "m",
    min: 0,
    max: 50,
    step: "0.01",
    hint: "Simulated direct reading",
  },
];

const EMPTY_DRAFT: Record<DraftKey, string> = {
  rain: "",
  level: "",
  rise: "",
  soil: "",
  reservoir: "",
};

const RISK_STYLE: Record<SensorRiskLevel, string> = {
  NORMAL: "text-safe",
  LOW: "text-safe",
  MODERATE: "text-warn",
  HIGH: "text-warn",
  CRITICAL: "text-danger",
};

const SOURCE_STYLE: Record<TelemetrySourceKind, string> = {
  "cloud-simulation": "bg-info/15 text-info border-info/30",
  "renode-simulation": "bg-info/10 text-info border-info/30",
  physical: "bg-safe/10 text-safe border-safe/30",
  unknown: "bg-secondary text-muted-foreground border-border",
};

function draftFromTelemetry(telemetry: SensorTelemetry | null): Record<DraftKey, string> {
  if (!telemetry) return EMPTY_DRAFT;
  return {
    rain: String(telemetry.rainfall_intensity_mm_h),
    level: String(telemetry.river_water_level_m),
    rise:
      telemetry.water_level_rise_rate_m_h != null
        ? String(telemetry.water_level_rise_rate_m_h)
        : "0",
    soil: String(telemetry.soil_moisture_pct),
    reservoir: String(telemetry.reservoir_level_m),
  };
}

export default function SensorControlPanel({ telemetry, onSave }: SensorControlPanelProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<Record<DraftKey, string>>(() => draftFromTelemetry(telemetry));
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [tone, setTone] = useState<"idle" | "error" | "saved">("idle");

  const sourceKind = sourceKindOf(telemetry);

  useEffect(() => {
    if (dirty) return;
    setDraft(draftFromTelemetry(telemetry));
  }, [telemetry, dirty]);

  const values = useMemo<SimulationValues>(
    () => ({
      rainfallIntensityMmH: Number(draft.rain),
      riverWaterLevelM: Number(draft.level),
      waterLevelRiseRateMh: Number(draft.rise),
      soilMoisturePct: Number(draft.soil),
      reservoirLevelM: Number(draft.reservoir),
    }),
    [draft],
  );

  const validationError = useMemo(() => {
    for (const field of FIELDS) {
      const value = values[field.valueKey];
      if (draft[field.key].trim() === "" || !Number.isFinite(value)) {
        return `${field.label} is required.`;
      }
      if (value < field.min || value > field.max) {
        return `${field.label} must be between ${field.min} and ${field.max} ${field.unit}.`;
      }
    }
    return null;
  }, [draft, values]);

  const update = (key: DraftKey, next: string) => {
    setDraft((current) => ({ ...current, [key]: next }));
    setDirty(true);
    setTone("idle");
    setMessage(null);
  };

  const cancel = () => {
    setDraft(draftFromTelemetry(telemetry));
    setDirty(false);
    setTone("idle");
    setMessage(null);
  };

  const save = async () => {
    if (validationError) {
      setTone("error");
      setMessage(validationError);
      return;
    }
    setPending(true);
    setTone("idle");
    setMessage(null);
    try {
      await onSave(values);
      setDirty(false);
      setTone("saved");
      setMessage(
        "Saved as CLOUD SIMULATION. Both apps update over Realtime; Renode input is paused while this snapshot is current.",
      );
    } catch (error) {
      setTone("error");
      setMessage(
        error instanceof Error ? error.message : "Could not save the simulation snapshot.",
      );
    } finally {
      setPending(false);
    }
  };

  const levelPreview = draft.level.trim() === "" ? null : classifyFloodRisk(Number(draft.level));

  return (
    <div className="glass-card card-expand p-4 rounded-3xl space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-foreground">Flood Simulation Control</h3>
          <p className="text-xs text-muted-foreground">
            Owner-entered flood values stored in Supabase for both apps.
          </p>
        </div>
        <span
          className={`shrink-0 px-2 py-0.5 rounded-full border text-[10px] font-black uppercase tracking-wider ${SOURCE_STYLE[telemetry ? sourceKind : "unknown"]}`}
        >
          {telemetry ? localizeSourceKind(sourceKind, t) : t("common.noDataCaps")}
        </span>
      </div>

      <div className="rounded-xl bg-info/5 border border-info/20 p-2.5 space-y-1">
        <p className="text-[11px] leading-relaxed text-info/90">
          <span className="font-black uppercase tracking-wider">Cloud simulation.</span> These are
          simulated flood values, not readings from physical sensors. Accumulation, discharge and
          inflow/outflow are not invented here; they stay empty unless a telemetry source supplies
          them.
        </p>
        <p className="text-[11px] text-muted-foreground/90">
          {t("sensor.provenance.lastUpdate", {
            age: formatLocalizedAge(telemetry?.created_at ?? null, t),
          })}{" "}
          · {t("sensor.provenance.source")}:{" "}
          {telemetry ? localizeSourceKind(sourceKind, t) : t("common.noData")}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {FIELDS.map((field) => {
          const numeric = Number(draft[field.key]);
          const preview =
            field.key === "level" && draft.level.trim() !== "" && Number.isFinite(numeric)
              ? levelPreview
              : null;
          return (
            <label
              key={field.key}
              className="space-y-1 text-[11px] text-muted-foreground min-w-0"
              title={field.hint}
            >
              <span className="flex items-baseline justify-between gap-1">
                <span className="truncate">
                  {field.label} ({field.unit})
                </span>
                {preview && (
                  <span className={`text-[10px] font-bold ${RISK_STYLE[preview]}`}>
                    {localizeRiskLevel(preview, t)}
                  </span>
                )}
              </span>
              <input
                type="number"
                inputMode="decimal"
                min={field.min}
                max={field.max}
                step={field.step}
                aria-label={`${field.label} (${field.unit})`}
                disabled={pending}
                value={draft[field.key]}
                onChange={(event) => update(field.key, event.target.value)}
                className="w-full rounded-lg border border-border bg-background/60 px-2 py-2 text-sm text-foreground disabled:opacity-50"
              />
              <span className="block text-[10px] text-muted-foreground/75 leading-tight">
                {field.hint}
              </span>
            </label>
          );
        })}
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          disabled={pending || !dirty}
          onClick={() => void save()}
          className="btn-press glow-btn flex-1 rounded-xl bg-info px-3 py-2.5 text-xs font-black uppercase tracking-wider text-info-foreground disabled:opacity-40"
        >
          {pending ? t("common.saving") : t("common.save")}
        </button>
        <button
          type="button"
          disabled={pending || !dirty}
          onClick={cancel}
          className="btn-press flex-1 rounded-xl bg-secondary border border-border px-3 py-2.5 text-xs font-bold text-foreground/80 disabled:opacity-40"
        >
          {t("common.cancel")}
        </button>
      </div>

      {message && (
        <p
          role="status"
          className={`text-xs leading-relaxed ${tone === "error" ? "text-danger" : "text-safe"}`}
        >
          {message}
        </p>
      )}

      <p className="text-[10px] text-muted-foreground/70 leading-relaxed">
        Risk levels use the canonical shared flood thresholds in shared/risk_thresholds.json v2
        (configurable local operational thresholds, not official danger levels).
      </p>
    </div>
  );
}
