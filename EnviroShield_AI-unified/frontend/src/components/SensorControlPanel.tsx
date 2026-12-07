import { useEffect, useMemo, useState } from "react";

import {
  classifySensorRisk,
  SENSOR_THRESHOLDS,
  type SensorKey,
  type SensorRiskLevel,
} from "../lib/risk-thresholds.generated";
import { SOURCE_KIND_LABEL, sourceKindOf, type TelemetrySourceKind } from "../lib/cloud-telemetry";
import { formatAge } from "../lib/local-cache";
import type { SensorTelemetry } from "../lib/sync";

export interface SimulationValues {
  waterDistanceCm: number;
  earthquakeLevel: number;
  airQuality: number;
  waterQuality: number;
}

interface SensorControlPanelProps {
  telemetry: SensorTelemetry | null;
  onSave: (values: SimulationValues) => Promise<unknown>;
}

type DraftKey = "water" | "quake" | "air" | "waterQuality";

interface FieldSpec {
  key: DraftKey;
  label: string;
  unit: string;
  sensor: SensorKey;
  min: number;
  max: number;
  hint: string;
}

const FIELDS: FieldSpec[] = [
  {
    key: "water",
    label: "Water distance",
    unit: "cm",
    sensor: "flood",
    min: SENSOR_THRESHOLDS.flood.range[0],
    max: SENSOR_THRESHOLDS.flood.range[1],
    hint: "Lower is worse: ≤8 CRITICAL, ≤12 HIGH, ≤20 MEDIUM",
  },
  {
    key: "quake",
    label: "Seismic index",
    unit: "0–100",
    sensor: "earthquake",
    min: SENSOR_THRESHOLDS.earthquake.range[0],
    max: SENSOR_THRESHOLDS.earthquake.range[1],
    hint: "Higher is worse: ≥25 HIGH, ≥18 MEDIUM",
  },
  {
    key: "air",
    label: "Air quality",
    unit: "%",
    sensor: "air",
    min: SENSOR_THRESHOLDS.air.range[0],
    max: SENSOR_THRESHOLDS.air.range[1],
    hint: "Lower is worse: ≤54 HIGH, ≤69 MEDIUM",
  },
  {
    key: "waterQuality",
    label: "Water quality",
    unit: "%",
    sensor: "water",
    min: SENSOR_THRESHOLDS.water.range[0],
    max: SENSOR_THRESHOLDS.water.range[1],
    hint: "Lower is worse: ≤64 HIGH, ≤79 MEDIUM",
  },
];

const WATER_RANGE = SENSOR_THRESHOLDS.flood.range;

const EMPTY_DRAFT: Record<DraftKey, string> = {
  water: "",
  quake: "",
  air: "",
  waterQuality: "",
};

const RISK_STYLE: Record<SensorRiskLevel, string> = {
  LOW: "text-safe",
  MEDIUM: "text-warn",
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
    water: String(telemetry.water_distance_cm),
    quake: String(telemetry.earthquake_level),
    air: String(telemetry.air_quality),
    waterQuality: String(telemetry.water_quality),
  };
}

// Rendered only for an owner account (Home Dashboard gates it), so every field
// is editable; a viewer never reaches this component.
export default function SensorControlPanel({ telemetry, onSave }: SensorControlPanelProps) {
  const [draft, setDraft] = useState<Record<DraftKey, string>>(() => draftFromTelemetry(telemetry));
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [tone, setTone] = useState<"idle" | "error" | "saved">("idle");

  const sourceKind = sourceKindOf(telemetry);

  // Follow the newest cloud row while the owner is not editing.
  useEffect(() => {
    if (dirty) return;
    setDraft(draftFromTelemetry(telemetry));
  }, [telemetry, dirty]);

  const values = useMemo(
    () => ({
      waterDistanceCm: Number(draft.water),
      earthquakeLevel: Number(draft.quake),
      airQuality: Number(draft.air),
      waterQuality: Number(draft.waterQuality),
    }),
    [draft],
  );

  const validationError = useMemo(() => {
    for (const field of FIELDS) {
      const value =
        values[
          field.key === "water"
            ? "waterDistanceCm"
            : field.key === "quake"
              ? "earthquakeLevel"
              : field.key === "air"
                ? "airQuality"
                : "waterQuality"
        ];
      if (draft[field.key].trim() === "" || !Number.isFinite(value)) {
        return `${field.label} is required.`;
      }
      if (value < field.min || value > field.max) {
        return `${field.label} must be between ${field.min} and ${field.max}${field.unit === "%" ? "%" : ""}.`;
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

  return (
    <div className="p-4 rounded-2xl bg-secondary/60 border border-border space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-foreground">Sensor Control</h3>
          <p className="text-xs text-muted-foreground">
            Owner-entered values stored in Supabase for both apps.
          </p>
        </div>
        <span
          className={`shrink-0 px-2 py-0.5 rounded-full border text-[10px] font-black uppercase tracking-wider ${SOURCE_STYLE[telemetry ? sourceKind : "unknown"]}`}
        >
          {telemetry ? SOURCE_KIND_LABEL[sourceKind] : "NO DATA"}
        </span>
      </div>

      <div className="rounded-xl bg-info/5 border border-info/20 p-2.5 space-y-1">
        <p className="text-[11px] leading-relaxed text-info/90">
          <span className="font-black uppercase tracking-wider">Cloud simulation.</span> These are
          simulated values, not readings from physical sensors.
        </p>
        <p className="text-[11px] text-muted-foreground/90">
          Last cloud update {formatAge(telemetry?.created_at ?? null)} · Source:{" "}
          {telemetry ? SOURCE_KIND_LABEL[sourceKind] : "no telemetry received"}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {FIELDS.map((field) => {
          const numeric = Number(draft[field.key]);
          const preview =
            draft[field.key].trim() === "" || !Number.isFinite(numeric)
              ? null
              : classifySensorRisk(field.sensor, numeric);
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
                  <span className={`text-[10px] font-bold ${RISK_STYLE[preview]}`}>{preview}</span>
                )}
              </span>
              <input
                type="number"
                inputMode="decimal"
                min={field.min}
                max={field.max}
                step="1"
                aria-label={`${field.label} (${field.unit})`}
                disabled={pending}
                value={draft[field.key]}
                onChange={(event) => update(field.key, event.target.value)}
                className="w-full rounded-lg border border-border bg-secondary/40 px-2 py-2 text-sm text-foreground disabled:opacity-50"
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
          className="flex-1 rounded-xl bg-info px-3 py-2.5 text-xs font-black uppercase tracking-wider text-info-foreground disabled:opacity-40"
        >
          {pending ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          disabled={pending || !dirty}
          onClick={cancel}
          className="flex-1 rounded-xl bg-secondary border border-border px-3 py-2.5 text-xs font-bold text-foreground/80 disabled:opacity-40"
        >
          Cancel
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
        Ranges: water distance {WATER_RANGE[0]}–{WATER_RANGE[1]} cm; seismic index, air quality and
        water quality 0–100. Risk levels are derived from the canonical shared thresholds, both in
        the app and in the database.
      </p>
    </div>
  );
}
