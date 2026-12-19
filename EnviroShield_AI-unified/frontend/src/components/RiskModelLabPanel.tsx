import { useEffect, useRef, useState } from "react";
import { Database, ExternalLink, FlaskConical, Loader2, Play, ShieldCheck } from "lucide-react";

import { FactorList, ProbabilityBar } from "@/components/RiskOverviewPanel";
import {
  fetchRiskHistory,
  fetchRiskScenarios,
  predictRisk,
  type HistoricalEvent,
  type InputsResponse,
  type LocationsResponse,
  type MetadataResponse,
  type ModelValidationResult,
  type PredictionContext,
  type PredictionResponse,
  type RiskFeatureKey,
  type RiskFeatures,
  type RiskHistoryResponse,
  type ScenariosResponse,
  type ValidationResponse,
} from "@/lib/risk-prediction";
import {
  eventShortName,
  formatDateTime,
  formatNumber,
  pct,
  riskTone,
  thresholdLabels,
} from "@/lib/risk-ui";

export interface RiskModelLabPanelProps {
  metadata: MetadataResponse | null;
  inputsData: InputsResponse | null;
  validation: ValidationResponse | null;
  locationsData: LocationsResponse | null;
  selectedLocationId: string | null;
}

interface FieldConfig {
  key: RiskFeatureKey;
  group: "weather" | "soil" | "river";
  step: number;
  min: number;
  max: number;
}

const FIELD_CONFIG: FieldConfig[] = [
  { key: "precipitation_mm", group: "weather", step: 0.1, min: 0, max: 600 },
  { key: "rain_3d_mm", group: "weather", step: 0.1, min: 0, max: 1200 },
  { key: "rain_7d_mm", group: "weather", step: 0.1, min: 0, max: 2000 },
  { key: "temperature_mean_c", group: "weather", step: 0.1, min: 5, max: 50 },
  { key: "relative_humidity_mean_pct", group: "weather", step: 0.1, min: 0, max: 100 },
  { key: "soil_moisture_0_7", group: "soil", step: 0.001, min: 0, max: 1 },
  { key: "soil_moisture_7_28", group: "soil", step: 0.001, min: 0, max: 1 },
  { key: "river_discharge_m3s", group: "river", step: 10, min: 0, max: 200000 },
  { key: "river_discharge_change_3d_m3s", group: "river", step: 10, min: -100000, max: 100000 },
];

const GROUP_TITLES: Record<FieldConfig["group"], string> = {
  weather: "Rainfall and weather",
  soil: "Soil moisture",
  river: "Godavari river flow",
};

const GROUP_HINTS: Record<FieldConfig["group"], string> = {
  weather: "Trailing rainfall sums include the prediction day and the previous days.",
  soil: "Mean soil moisture in the surface and root-zone layers.",
  river: "GloFAS daily discharge near Dowlaiswaram and its 3-day change.",
};

type PresetId = "recent" | "flood" | "town" | "custom";

function StatusTag({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "real" | "validation" | "simulated" }) {
  const classes =
    tone === "real"
      ? "border-primary/40 bg-primary/10 text-primary"
      : tone === "validation"
        ? "border-safe/40 bg-safe/10 text-safe"
        : tone === "simulated"
          ? "border-warn/40 bg-warn/10 text-warn"
          : "border-border bg-secondary text-muted-foreground";
  return (
    <span className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-[9.5px] font-bold ${classes}`}>
      {children}
    </span>
  );
}

function EventCard({
  event,
  hit,
}: {
  event: HistoricalEvent;
  hit?: { hitDays: number; positiveDays: number; detected: boolean; falsePositiveRate: number | null } | undefined;
}) {
  return (
    <article className="space-y-2 rounded-2xl border border-border bg-background/50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-bold text-foreground">{event.event_id.replaceAll("_", " ")}</p>
          <p className="text-[11px] text-muted-foreground">
            {event.start_date} to {event.end_date} · {event.days} labelled days
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <span className="rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
            {event.event_type}
          </span>
          {hit && (
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                hit.detected ? "border-safe/40 bg-safe/10 text-safe" : "border-danger/40 bg-danger/10 text-danger"
              }`}
            >
              LOEO hits {hit.hitDays}/{hit.positiveDays} · {hit.detected ? "detected" : "missed"}
            </span>
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
        <div className="rounded-lg bg-secondary/60 p-2">
          <p className="text-muted-foreground">Event rain total</p>
          <p className="font-bold text-foreground">{formatNumber(event.rain_total_mm, 1)} mm</p>
        </div>
        <div className="rounded-lg bg-secondary/60 p-2">
          <p className="text-muted-foreground">Rain, previous 7 days</p>
          <p className="font-bold text-foreground">{formatNumber(event.rain_previous_7_days_mm, 1)} mm</p>
        </div>
        <div className="rounded-lg bg-secondary/60 p-2">
          <p className="text-muted-foreground">River peak</p>
          <p className="font-bold text-foreground">{formatNumber(event.river_discharge_peak_m3s, 0)} m³/s</p>
        </div>
        <div className="rounded-lg bg-secondary/60 p-2">
          <p className="text-muted-foreground">Peak date</p>
          <p className="font-bold text-foreground">{event.river_discharge_peak_date}</p>
        </div>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        <span className="font-semibold text-foreground">Source window: </span>
        {event.window_basis}
      </p>
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground/80">
        Official sources: {event.source_ids.replaceAll(";", " · ")}
      </p>
    </article>
  );
}

function ModelComparison({ models }: { models: Record<string, ModelValidationResult> }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {Object.entries(models).map(([name, result]) => (
        <div key={name} className="rounded-2xl border border-border bg-background/50 p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-foreground">
            {name === "logistic_regression" ? "Logistic regression" : "Random forest"}
          </p>
          <dl className="mt-3 space-y-1.5 text-[11px]">
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Leave-one-event-out hit rate</dt>
              <dd className="font-bold text-foreground">{pct(result.leave_one_event_out.pooled.hit_rate)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Leave-one-event-out false-positive rate</dt>
              <dd className="font-bold text-foreground">{pct(result.leave_one_event_out.pooled.false_positive_rate)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Chronological 2023–2024 hit rate</dt>
              <dd className="font-bold text-foreground">{pct(result.chronological_2023_2024.pooled.hit_rate)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Chronological ROC AUC</dt>
              <dd className="font-bold text-foreground">
                {result.chronological_2023_2024.pooled.roc_auc?.toFixed(3) ?? "Not available"}
              </dd>
            </div>
          </dl>
        </div>
      ))}
    </div>
  );
}

export default function RiskModelLabPanel({
  metadata,
  inputsData,
  validation,
  locationsData,
  selectedLocationId,
}: RiskModelLabPanelProps) {
  const [features, setFeatures] = useState<RiskFeatures | null>(null);
  const [prediction, setPrediction] = useState<PredictionResponse | null>(null);
  const [scenarios, setScenarios] = useState<ScenariosResponse | null>(null);
  const [preset, setPreset] = useState<PresetId>("recent");
  const [predicting, setPredicting] = useState(false);
  const [scenarioBusy, setScenarioBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<RiskHistoryResponse | null>(null);
  const initialized = useRef(false);

  const selectedLocation = locationsData?.locations.find((item) => item.id === selectedLocationId) ?? null;
  const selectedForecast = selectedLocation?.data_status === "ok" ? selectedLocation.today : null;

  const refreshHistory = async () => {
    try {
      setHistory(await fetchRiskHistory(6));
    } catch {
      // The audit panel is optional; model results still work without it.
    }
  };

  const runPrediction = async (
    nextFeatures: RiskFeatures,
    context: PredictionContext,
    locationId?: string | null,
  ) => {
    setPredicting(true);
    setScenarioBusy(true);
    setError(null);
    try {
      const [nextPrediction, nextScenarios] = await Promise.all([
        predictRisk(nextFeatures, context, locationId),
        fetchRiskScenarios(nextFeatures),
      ]);
      setPrediction(nextPrediction);
      setScenarios(nextScenarios);
      void refreshHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Prediction failed.");
    } finally {
      setPredicting(false);
      setScenarioBusy(false);
    }
  };

  useEffect(() => {
    if (!inputsData || initialized.current) return;
    initialized.current = true;
    setFeatures({ ...inputsData.features });
    setPreset("recent");
    void runPrediction(inputsData.features, "user_input");
    void refreshHistory();
    // Run once when the frozen inputs first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputsData]);

  if (!metadata || !inputsData) {
    return (
      <div className="rounded-2xl border border-border bg-card p-5 text-sm text-muted-foreground">
        The model metadata and frozen inputs are not loaded yet. Check the risk API and retry.
      </div>
    );
  }

  const applyPreset = async (id: PresetId) => {
    if (id === "recent") {
      setPreset("recent");
      setFeatures({ ...inputsData.features });
      await runPrediction(inputsData.features, "user_input");
      return;
    }
    if (id === "flood" && inputsData.example_flood_features) {
      setPreset("flood");
      setFeatures({ ...inputsData.example_flood_features });
      await runPrediction(inputsData.example_flood_features, "historical_example");
      return;
    }
    if (id === "town" && selectedForecast && selectedLocation) {
      setPreset("town");
      setFeatures({ ...selectedForecast.inputs });
      await runPrediction(selectedForecast.inputs, "forecast_input", selectedLocation.id);
    }
  };

  const updateField = (key: RiskFeatureKey, raw: string) => {
    const value = Number.parseFloat(raw);
    setPreset("custom");
    setFeatures((current) => {
      if (!current) return current;
      return { ...current, [key]: Number.isFinite(value) ? value : 0 };
    });
  };

  const runCurrent = async () => {
    if (!features) return;
    if (preset === "flood") {
      await runPrediction(features, "historical_example");
    } else if (preset === "town" && selectedLocation) {
      await runPrediction(features, "forecast_input", selectedLocation.id);
    } else {
      await runPrediction(features, preset === "recent" ? "user_input" : "user_input");
    }
  };

  const predictionTone = riskTone(prediction?.risk_level ?? null);
  const labels = thresholdLabels(metadata.risk_thresholds);
  const selectedValidation = validation?.selected_validation;
  const validationHits = new Map<
    string,
    { hitDays: number; positiveDays: number; detected: boolean; falsePositiveRate: number | null }
  >();
  const selectedResult = validation?.models[validation.selected_model];
  if (selectedResult) {
    for (const item of selectedResult.leave_one_event_out.per_event) {
      validationHits.set(item.event_id, {
        hitDays: item.hit_days,
        positiveDays: item.positive_days,
        detected: item.event_detected,
        falsePositiveRate: item.same_year_false_positive_rate,
      });
    }
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-safe">Model lab</p>
            <h2 className="mt-0.5 text-lg font-black tracking-tight text-foreground">
              Test the model, scenarios and measured validation
            </h2>
            <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-muted-foreground">
              This section keeps the original single-district model tools. A result here is a model output for the
              inputs shown. It is not a live forecast unless you use the selected town forecast preset.
            </p>
          </div>
          <StatusTag tone="real">Real model output</StatusTag>
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
          <div className={`rounded-2xl border p-4 shadow-sm ${prediction ? predictionTone.card : "border-border bg-card"}`}>
            {prediction ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Prediction · {metadata.district}
                      </p>
                      <StatusTag tone="real">Model</StatusTag>
                    </div>
                    <h3 className="mt-1 text-xl font-black text-foreground">
                      {prediction.location_name
                        ? `${prediction.location_name} · ${prediction.risk_level}`
                        : prediction.risk_level}
                    </h3>
                    <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                      {prediction.forecast_date ? `Forecast day ${prediction.forecast_date} · ` : ""}
                      Flood-risk estimate from {prediction.model_name}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className={`text-2xl font-black leading-none ${predictionTone.text}`}>
                      {prediction.probability_percent.toFixed(1)}%
                    </p>
                    <p className="mt-1 text-[10.5px] text-muted-foreground">
                      Confidence {prediction.confidence_percent.toFixed(1)}%
                    </p>
                  </div>
                </div>

                <div className="mt-3">
                  <ProbabilityBar value={prediction.flood_probability} barClass={predictionTone.bar} />
                  <div className="mt-1.5 flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-[9.5px] text-muted-foreground">
                    <span>{labels.low}</span>
                    <span>{labels.moderate}</span>
                    <span>{labels.high}</span>
                    <span>{labels.critical}</span>
                  </div>
                </div>

                <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">
                  {prediction.confidence_definition}
                </p>

                <div className="mt-3 rounded-xl border border-border bg-background/60 p-3">
                  <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">Input set</p>
                  <p className="mt-0.5 text-xs font-semibold text-foreground">
                    {preset === "recent" && `Frozen latest dataset day · ${inputsData.latest_date}`}
                    {preset === "flood" &&
                      `Historical flood-day example · ${inputsData.example_flood_date ?? "September 2024"}`}
                    {preset === "town" &&
                      `Selected town forecast · ${selectedLocation?.name ?? prediction.location_name ?? "Town"} · ${prediction.forecast_date ?? ""}`}
                    {preset === "custom" && "Custom user inputs"}
                  </p>
                  <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
                    {preset === "recent" &&
                      "Frozen 2019-2024 reanalysis values. Not a live forecast or an official warning."}
                    {preset === "flood" &&
                      "A real historical flood day from the verified dataset, replayed through the current model."}
                    {preset === "town" &&
                      "Live Open-Meteo town weather and GloFAS river values, passed through the district model. This is the same estimate shown in Overview."}
                    {preset === "custom" &&
                      "You edited the inputs. Press Run model to refresh the result and scenarios."}
                  </p>
                  {prediction.scope_note && (
                    <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground/85">{prediction.scope_note}</p>
                  )}
                </div>

                <p className="mb-2 mt-3 text-xs font-bold text-foreground">Top 3 contributing factors</p>
                <FactorList factors={prediction.top_factors} />
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                {predicting ? "Calculating prediction…" : "Press Run model to calculate the risk."}
              </p>
            )}
            {error && (
              <p className="mt-3 rounded-xl border border-danger/40 bg-danger/10 p-3 text-[11px] text-danger" role="alert">
                {error}
              </p>
            )}
          </div>

          <div className="space-y-4 rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-foreground">Model inputs</h3>
                <p className="text-[10.5px] text-muted-foreground">
                  Adjust weather, soil and river values, then run the model.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void runCurrent()}
                disabled={predicting || scenarioBusy || !features}
                className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-xs font-bold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {predicting || scenarioBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {predicting || scenarioBusy ? "Running…" : "Run model"}
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => void applyPreset("recent")}
                disabled={predicting || scenarioBusy}
                className={`rounded-xl border px-2.5 py-1.5 text-[10px] font-bold transition disabled:opacity-60 ${
                  preset === "recent"
                    ? "border-safe/50 bg-safe/15 text-safe"
                    : "border-border bg-background/60 text-muted-foreground hover:bg-secondary"
                }`}
              >
                Latest dataset day ({inputsData.latest_date})
              </button>
              {inputsData.example_flood_features && (
                <button
                  type="button"
                  onClick={() => void applyPreset("flood")}
                  disabled={predicting || scenarioBusy}
                  className={`rounded-xl border px-2.5 py-1.5 text-[10px] font-bold transition disabled:opacity-60 ${
                    preset === "flood"
                      ? "border-danger/50 bg-danger/15 text-danger"
                      : "border-border bg-background/60 text-muted-foreground hover:bg-secondary"
                  }`}
                >
                  Flood-day example ({inputsData.example_flood_date})
                </button>
              )}
              {selectedForecast && selectedLocation && (
                <button
                  type="button"
                  onClick={() => void applyPreset("town")}
                  disabled={predicting || scenarioBusy}
                  className={`rounded-xl border px-2.5 py-1.5 text-[10px] font-bold transition disabled:opacity-60 ${
                    preset === "town"
                      ? "border-primary/50 bg-primary/15 text-primary"
                      : "border-border bg-background/60 text-muted-foreground hover:bg-secondary"
                  }`}
                >
                  Town forecast ({selectedLocation.name} · {selectedForecast.forecast_date})
                </button>
              )}
              {preset === "custom" && (
                <span className="rounded-xl border border-warn/40 bg-warn/10 px-2.5 py-1.5 text-[10px] font-bold text-warn">
                  Custom
                </span>
              )}
            </div>

            {features &&
              (["weather", "soil", "river"] as const).map((group) => (
                <div key={group} className="space-y-2">
                  <div>
                    <p className="text-[10.5px] font-bold uppercase tracking-wider text-foreground">{GROUP_TITLES[group]}</p>
                    <p className="text-[10px] text-muted-foreground">{GROUP_HINTS[group]}</p>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {FIELD_CONFIG.filter((field) => field.group === group).map((field) => {
                      const range = metadata.feature_ranges[field.key];
                      return (
                        <label key={field.key} className="block">
                          <span className="flex items-baseline justify-between gap-2 text-[10.5px] text-muted-foreground">
                            <span className="font-semibold text-foreground">{inputsData.feature_labels[field.key]}</span>
                            <span>{inputsData.feature_units[field.key]}</span>
                          </span>
                          <input
                            type="number"
                            inputMode="decimal"
                            aria-label={inputsData.feature_labels[field.key]}
                            min={field.min}
                            max={field.max}
                            step={field.step}
                            value={features[field.key]}
                            onChange={(event) => updateField(field.key, event.target.value)}
                            className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm font-semibold text-foreground outline-none transition focus:border-primary"
                          />
                          <span className="mt-1 block text-[10px] text-muted-foreground/80">
                            Training range {formatNumber(range.min, 2)} to {formatNumber(range.max, 2)} · p50{" "}
                            {formatNumber(range.p50, 2)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-foreground">Simulated rainfall scenarios</h2>
            <p className="text-[10.5px] text-muted-foreground">
              Only rainfall changes; river flow and soil moisture stay at the current inputs.
            </p>
          </div>
          <StatusTag tone="simulated">Simulated · not a forecast</StatusTag>
        </div>
        <div className="rounded-2xl border border-border bg-secondary/40 p-4">
          {scenarios ? (
            <>
              <div className="rounded-2xl border border-border bg-background/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">Baseline</p>
                    <p className="text-xs font-bold text-foreground">Supplied input set</p>
                  </div>
                  <span className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold ${riskTone(scenarios.baseline.risk_level).badge}`}>
                    {scenarios.baseline.risk_level} · {scenarios.baseline.probability_percent.toFixed(1)}%
                  </span>
                </div>
              </div>
              <div className="mt-3 space-y-2.5">
                {scenarios.scenarios.map((scenario) => {
                  const tone = riskTone(scenario.risk_level);
                  return (
                    <div key={scenario.id} className={`rounded-2xl border p-3.5 ${tone.card}`}>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-xs font-bold text-foreground">{scenario.name}</p>
                          <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                            {scenario.percentile}th percentile · 7-day rain {formatNumber(scenario.rain_7d_mm, 1)} mm
                          </p>
                        </div>
                        <span className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold ${tone.badge}`}>
                          {scenario.risk_level} · {scenario.probability_percent.toFixed(1)}%
                        </span>
                      </div>
                      <div className="mt-2.5">
                        <ProbabilityBar value={scenario.flood_probability} barClass={tone.bar} />
                      </div>
                      <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">{scenario.description}</p>
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground/80">
                {scenarios.warning} {scenarios.rainfall_source} The 7-day rainfall values are{" "}
                {formatNumber(scenarios.rainfall_percentiles_mm.p50, 1)} mm (p50),{" "}
                {formatNumber(scenarios.rainfall_percentiles_mm.p90, 1)} mm (p90) and{" "}
                {formatNumber(scenarios.rainfall_percentiles_mm.p99, 1)} mm (p99).
              </p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              {scenarioBusy ? "Running simulated scenarios…" : "Run a model prediction to compare scenarios."}
            </p>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-foreground">Historical validation</h2>
          <StatusTag tone="validation">Measured on official events</StatusTag>
        </div>
        {validation && selectedValidation ? (
          <div className="space-y-4 rounded-2xl border border-border bg-secondary/40 p-4">
            <div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {validation.events_total} verified East Godavari flood events · {validation.event_days} event days ·{" "}
                {validation.training_rows} training rows · {validation.buffer_days_excluded} buffer days excluded.
              </p>
              <p className="mt-2 rounded-xl border border-border bg-background/60 p-3 text-[10.5px] leading-relaxed text-muted-foreground">
                <span className="font-bold text-foreground">Target note: </span>
                {validation.target_note} The project target is {pct(validation.target_hit_rate, 0)}.
              </p>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-2xl border border-safe/35 bg-safe/10 p-3">
                <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">
                  Leave-one-event-out hit rate
                </p>
                <p className="mt-1 text-2xl font-black text-safe">{pct(selectedValidation.loeo_hit_rate)}</p>
                <p className="mt-0.5 text-[10px] text-muted-foreground">Events detected {selectedValidation.loeo_events_detected}</p>
              </div>
              <div className="rounded-2xl border border-border bg-background/60 p-3">
                <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">Same-year false-positive rate</p>
                <p className="mt-1 text-2xl font-black text-foreground">{pct(selectedValidation.loeo_false_positive_rate)}</p>
                <p className="mt-0.5 text-[10px] text-muted-foreground">Non-event days flagged as flood</p>
              </div>
              <div className="rounded-2xl border border-warn/35 bg-warn/10 p-3">
                <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">
                  Chronological 2023–2024 hit rate
                </p>
                <p className="mt-1 text-2xl font-black text-warn">{pct(selectedValidation.chronological_hit_rate)}</p>
                <p className="mt-0.5 text-[10px] text-muted-foreground">Build goals are not guarantees</p>
              </div>
              <div className="rounded-2xl border border-border bg-background/60 p-3">
                <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">Chronological ROC AUC</p>
                <p className="mt-1 text-2xl font-black text-foreground">
                  {selectedValidation.chronological_roc_auc?.toFixed(3) ?? "n/a"}
                </p>
                <p className="mt-0.5 text-[10px] text-muted-foreground">
                  False-positive rate {pct(selectedValidation.chronological_false_positive_rate)}
                </p>
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-bold text-foreground">Model comparison</p>
              <ModelComparison models={validation.models} />
            </div>

            <div className="space-y-2.5">
              <p className="text-xs font-bold text-foreground">Verified event windows</p>
              {validation.events.map((event) => (
                <EventCard key={event.event_id} event={event} hit={validationHits.get(event.event_id)} />
              ))}
            </div>

            <details className="rounded-2xl border border-border bg-background/60 p-3 text-[10.5px] text-muted-foreground">
              <summary className="cursor-pointer text-xs font-bold text-foreground">
                Validation method, caveats and official sources
              </summary>
              <div className="mt-3 space-y-3">
                <div>
                  <p className="font-bold text-foreground">Protocol</p>
                  <ul className="mt-1 space-y-1">
                    {Object.entries(validation.protocol).map(([key, value]) => (
                      <li key={key}>
                        <span className="font-semibold text-foreground">{key.replaceAll("_", " ")}: </span>
                        {value}
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="font-bold text-foreground">Caveats</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4">
                    {validation.caveats.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="font-bold text-foreground">Official sources</p>
                  <ul className="mt-1 space-y-1.5">
                    {validation.sources.map((source) => (
                      <li key={source.id}>
                        <a
                          href={source.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-start gap-1 font-semibold text-primary hover:underline"
                        >
                          {source.title}
                          <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                        </a>
                        <span className="block text-[9.5px] text-muted-foreground">{source.publisher}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <p className="rounded-xl border border-border bg-secondary/60 p-2.5 text-[10px] leading-relaxed">
                  The model is a research estimate. Verified event windows cover East Godavari district as a
                  whole. Town-level flood labels were not available. Follow APSDMA, CWC and district advisories.
                </p>
              </div>
            </details>
          </div>
        ) : (
          <p className="rounded-2xl border border-border bg-card p-4 text-xs text-muted-foreground">
            Validation data is not loaded.
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-primary" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-bold text-foreground">Audit store</h3>
              <p className="text-[10px] text-muted-foreground">
                Prediction runs and forecast snapshots saved to the local SQLite audit database.
              </p>
            </div>
          </div>
          <StatusTag tone="neutral">{history?.database ?? "SQLite"}</StatusTag>
        </div>
        {history && (history.predictions.length > 0 || history.forecast_runs.length > 0) ? (
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Recent prediction runs</p>
              <div className="mt-1.5 space-y-1.5">
                {history.predictions.slice(0, 5).map((item) => (
                  <div key={item.id} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background/60 px-2.5 py-2 text-[10.5px]">
                    <span className="min-w-0 truncate">
                      <span className="font-bold text-foreground">{item.location_id ?? "district"}</span> · {item.source}
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-bold ${riskTone(item.risk_level).badge}`}>
                        {item.risk_level} {item.probability_percent.toFixed(1)}%
                      </span>
                      <span className="text-[9px] text-muted-foreground">
                        {formatDateTime(item.created_at_utc)}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Recent forecast snapshots</p>
              <div className="mt-1.5 space-y-1.5">
                {history.forecast_runs.slice(0, 4).map((run) => (
                  <div key={run.id} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background/60 px-2.5 py-2 text-[10.5px]">
                    <span className="font-bold text-foreground">Forecast status: {run.data_status}</span>
                    <span className="text-[9px] text-muted-foreground">{formatDateTime(run.forecast_generated_at_utc)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-[11px] text-muted-foreground">
            No audit rows yet. Run a prediction or refresh the forecast.
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-safe" aria-hidden="true" />
          <span>
            <FlaskConical className="mr-1 inline h-3 w-3" aria-hidden="true" />
            Dataset SHA-256: {metadata.dataset_sha256.slice(0, 16)}…
          </span>
          <span>· fixed random seed 42</span>
          <span>· trained {metadata.training_period}</span>
        </div>
      </section>
    </div>
  );
}
