import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CalendarClock,
  CloudRain,
  Droplets,
  GitBranch,
  Map as MapIcon,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Thermometer,
  Waves,
  Wind,
} from "lucide-react";

import type {
  InputsResponse,
  LocationsResponse,
  MetadataResponse,
  RiskFactor,
  RiskFeatures,
  RiskLevel,
  RiskPeriod,
} from "@/lib/risk-prediction";
import {
  eventShortName,
  formatAgeSeconds,
  formatDateTime,
  formatNumber,
  riskTone,
  thresholdLabels,
} from "@/lib/risk-ui";

export interface RiskOverviewPanelProps {
  metadata: MetadataResponse | null;
  inputsData: InputsResponse | null;
  locationsData: LocationsResponse | null;
  selectedLocationId: string | null;
  onSelectLocation: (locationId: string) => void;
  onRefresh: () => void;
  refreshing: boolean;
  onOpenLocations: () => void;
  onOpenMap: () => void;
  onOpenAssistant: (question?: string) => void;
  onOpenModel: () => void;
}

export function ProbabilityBar({
  value,
  barClass = "bg-primary",
  className = "",
}: {
  value: number;
  barClass?: string;
  className?: string;
}) {
  const bounded = Math.min(1, Math.max(0, value));
  return (
    <div className={`relative h-2 w-full overflow-hidden rounded-full bg-secondary ${className}`}>
      <div className={`h-full rounded-full transition-all ${barClass}`} style={{ width: `${bounded * 100}%` }} />
      <span className="pointer-events-none absolute inset-y-0 left-[50%] w-px bg-background/70" />
      <span className="pointer-events-none absolute inset-y-0 left-[65%] w-px bg-background/70" />
      <span className="pointer-events-none absolute inset-y-0 left-[85%] w-px bg-background/70" />
    </div>
  );
}

export function FactorList({ factors }: { factors: RiskFactor[] }) {
  if (factors.length === 0) {
    return <p className="text-xs text-muted-foreground">No factor data is available.</p>;
  }
  return (
    <div className="grid gap-2.5">
      {factors.map((factor, index) => {
        const raises = factor.contribution >= 0;
        const width = Math.min(100, Math.max(5, Math.abs(factor.contribution) * 320));
        return (
          <div key={factor.feature} className="rounded-2xl border border-border bg-background/60 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-bold text-foreground">
                  <span className="mr-1.5 text-muted-foreground">#{index + 1}</span>
                  {factor.label}
                </p>
                <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                  Value {formatNumber(factor.value, 3)} {factor.unit}
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                  raises ? "border-danger/35 bg-danger/10 text-danger" : "border-safe/35 bg-safe/10 text-safe"
                }`}
              >
                {raises ? "Raises risk" : "Lowers risk"}
              </span>
            </div>
            <div className="mt-2 flex items-center gap-2">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                <div
                  className={`h-full rounded-full ${raises ? "bg-danger" : "bg-safe"}`}
                  style={{ width: `${width}%` }}
                />
              </div>
              <span className="w-20 text-right text-[11px] font-bold text-foreground">
                {factor.contribution >= 0 ? "+" : ""}
                {(factor.contribution * 100).toFixed(1)} pp
              </span>
            </div>
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted-foreground">{factor.description}</p>
          </div>
        );
      })}
    </div>
  );
}

export function TimelineCard({ period, first = false }: { period: RiskPeriod; first?: boolean }) {
  const tone = riskTone(period.risk_level);
  const date = new Date(`${period.date}T12:00:00`);
  const dayLabel = Number.isNaN(date.getTime())
    ? period.date
    : date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
  return (
    <div className={`rounded-2xl border p-2.5 ${tone.card}`}>
      <div className="flex items-center justify-between gap-1">
        <p className="text-[10px] font-bold text-foreground">{first ? "Today" : dayLabel}</p>
        {first && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
      </div>
      {!first && <p className="text-[9px] text-muted-foreground">{dayLabel}</p>}
      <p className={`mt-1 text-sm font-black ${tone.text}`}>{period.risk_level}</p>
      <p className="text-[10.5px] font-semibold text-foreground">{period.probability_percent.toFixed(1)}%</p>
      <ProbabilityBar value={period.flood_probability} barClass={tone.bar} className="mt-1.5 h-1.5" />
    </div>
  );
}

function MetricCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="rounded-2xl border border-border bg-background/60 p-3">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        {icon}
        <p className="text-[10px] font-bold uppercase tracking-wide">{label}</p>
      </div>
      <p className="mt-1.5 text-sm font-black text-foreground">{value}</p>
      {sub && <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{sub}</p>}
    </div>
  );
}

function inputMetrics(features: RiskFeatures) {
  return [
    {
      icon: <CloudRain className="h-3.5 w-3.5" aria-hidden="true" />,
      label: "Rain today",
      value: `${formatNumber(features.precipitation_mm, 1)} mm`,
      sub: "Forecast daily total",
    },
    {
      icon: <CloudRain className="h-3.5 w-3.5" aria-hidden="true" />,
      label: "Rain, last 7 days",
      value: `${formatNumber(features.rain_7d_mm, 1)} mm`,
      sub: `3-day rain ${formatNumber(features.rain_3d_mm, 1)} mm`,
    },
    {
      icon: <Waves className="h-3.5 w-3.5" aria-hidden="true" />,
      label: "River discharge",
      value: `${formatNumber(features.river_discharge_m3s, 0)} m³/s`,
      sub: `3-day change ${features.river_discharge_change_3d_m3s >= 0 ? "+" : ""}${formatNumber(features.river_discharge_change_3d_m3s, 0)} m³/s`,
    },
    {
      icon: <Droplets className="h-3.5 w-3.5" aria-hidden="true" />,
      label: "Soil moisture 7–28 cm",
      value: `${formatNumber(features.soil_moisture_7_28, 3)} m³/m³`,
      sub: `Surface 0–7 cm ${formatNumber(features.soil_moisture_0_7, 3)}`,
    },
    {
      icon: <Thermometer className="h-3.5 w-3.5" aria-hidden="true" />,
      label: "Mean temperature",
      value: `${formatNumber(features.temperature_mean_c, 1)} °C`,
      sub: "Forecast daily mean",
    },
    {
      icon: <Wind className="h-3.5 w-3.5" aria-hidden="true" />,
      label: "Mean humidity",
      value: `${formatNumber(features.relative_humidity_mean_pct, 0)}%`,
      sub: "Forecast daily mean",
    },
  ];
}

export default function RiskOverviewPanel({
  metadata,
  inputsData,
  locationsData,
  selectedLocationId,
  onSelectLocation,
  onRefresh,
  refreshing,
  onOpenLocations,
  onOpenMap,
  onOpenAssistant,
  onOpenModel,
}: RiskOverviewPanelProps) {
  const locations = locationsData?.locations ?? [];
  const selectedLocation = locations.find((item) => item.id === selectedLocationId) ?? locations[0] ?? null;
  const today = selectedLocation?.data_status === "ok" ? selectedLocation.today : null;
  const tone = riskTone(today?.risk_level ?? null);
  const thresholds = metadata?.risk_thresholds ?? inputsData?.risk_thresholds;
  const labels = thresholdLabels(thresholds);
  const counts = locationsData?.risk_level_counts ?? { Low: 0, Moderate: 0, High: 0, Critical: 0 };
  const okLocations = locations
    .filter((item) => item.data_status === "ok" && item.today)
    .sort((a, b) => (b.today?.flood_probability ?? 0) - (a.today?.flood_probability ?? 0));
  const replayPeak = selectedLocation?.historical_replay_peak ?? null;

  return (
    <div className="space-y-5">
      {/* Town selector + data freshness */}
      <section className="flex flex-wrap items-end justify-between gap-3 rounded-3xl border border-border bg-card p-4 shadow-sm">
        <div className="min-w-[220px] flex-1">
          <label className="block">
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">
              Location-wise flood intelligence
            </span>
            <select
              value={selectedLocation?.id ?? ""}
              onChange={(event) => onSelectLocation(event.target.value)}
              className="mt-1.5 w-full max-w-md rounded-xl border border-border bg-background px-3 py-2.5 text-sm font-bold text-foreground outline-none focus:border-primary"
            >
              {locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.name} · {location.current_district}
                </option>
              ))}
            </select>
          </label>
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted-foreground">
            {locationsData?.study_area ?? metadata?.study_area ?? "East Godavari study area"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="rounded-xl border border-border bg-background/60 px-3 py-2 text-right">
            <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">Forecast freshness</p>
            <p className="text-[11px] font-bold text-foreground">
              {locationsData?.generated_at_utc
                ? `${formatDateTime(locationsData.generated_at_utc)} · ${formatAgeSeconds(locationsData.age_seconds)}`
                : "Not loaded"}
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2.5 text-[11px] font-bold text-foreground transition hover:bg-secondary disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            {refreshing ? "Refreshing…" : "Refresh forecast"}
          </button>
        </div>
      </section>

      {locationsData && locationsData.data_status !== "live" && (
        <div className="rounded-2xl border border-warn/45 bg-warn/10 p-3 text-[11px] leading-relaxed text-foreground" role="status">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
            <div>
              <p className="font-bold">
                {locationsData.data_status === "unavailable"
                  ? "Live forecast data is unavailable"
                  : "Only part of the live forecast is available"}
              </p>
              <p className="mt-0.5 text-muted-foreground">
                {locationsData.data_status === "unavailable"
                  ? "The app will not show old values as a current forecast. Use the manual model below with clearly labelled historical inputs, or retry later."
                  : `${locations.length - okLocations.length} of ${locations.length} towns could not be refreshed. Those towns show a data-unavailable message.`}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Main risk hero + forecast timeline */}
      <section className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <div className={`rounded-3xl border p-5 shadow-sm ${today ? tone.card : "border-border bg-card"}`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
                  AI flood-risk assessment
                </p>
                {today ? (
                  <span className="rounded-full border border-primary/30 bg-background/70 px-2 py-0.5 text-[9.5px] font-bold text-primary">
                    Live forecast + model
                  </span>
                ) : (
                  <span className="rounded-full border border-border bg-background/70 px-2 py-0.5 text-[9.5px] font-bold text-muted-foreground">
                    Forecast unavailable
                  </span>
                )}
              </div>
              <h2 className="mt-1 text-2xl font-black tracking-tight text-foreground">
                {selectedLocation?.name ?? "Select a town"}
              </h2>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {selectedLocation?.current_district ?? "East Godavari study area"}
                {today?.forecast_date ? ` · forecast for ${today.forecast_date}` : ""}
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background/70 px-2.5 py-1 text-[10px] font-bold text-foreground">
              <MapPin className="h-3 w-3 text-primary" aria-hidden="true" />
              {selectedLocation?.lat.toFixed(3)}°N, {selectedLocation?.lng.toFixed(3)}°E
            </span>
          </div>

          {today ? (
            <>
              <div className="mt-5 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className={`text-4xl font-black leading-none tracking-tight ${tone.text}`}>{today.risk_level}</p>
                  <p className="mt-1.5 text-[11px] font-semibold text-muted-foreground">
                    Estimated flood risk level
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3 text-right">
                  <div>
                    <p className="text-2xl font-black leading-none text-foreground">{today.probability_percent.toFixed(1)}%</p>
                    <p className="mt-1 text-[10px] text-muted-foreground">Flood probability</p>
                  </div>
                  <div>
                    <p className="text-2xl font-black leading-none text-foreground">{today.confidence_percent.toFixed(1)}%</p>
                    <p className="mt-1 text-[10px] text-muted-foreground">Class confidence</p>
                  </div>
                </div>
              </div>

              <div className="mt-5">
                <ProbabilityBar value={today.flood_probability} barClass={tone.bar} className="h-2.5" />
                <div className="mt-1.5 flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-[9.5px] text-muted-foreground">
                  <span>{labels.low}</span>
                  <span>{labels.moderate}</span>
                  <span>{labels.high}</span>
                  <span>{labels.critical}</span>
                </div>
              </div>

              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                <div className="rounded-xl border border-border bg-background/60 p-2.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">Model</p>
                  <p className="mt-0.5 text-[11px] font-semibold text-foreground">{today.model_name}</p>
                </div>
                <div className="rounded-xl border border-border bg-background/60 p-2.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">
                    Peak in forecast window
                  </p>
                  <p className="mt-0.5 text-[11px] font-semibold text-foreground">
                    {selectedLocation?.peak
                      ? `${selectedLocation.peak.risk_level} · ${selectedLocation.peak.probability_percent.toFixed(1)}% on ${selectedLocation.peak.date}`
                      : "Not available"}
                  </p>
                </div>
              </div>

              <p className="mt-3 text-[10.5px] leading-relaxed text-muted-foreground">
                {today.confidence_definition} A probability of 50% or more crosses the fixed flood-alert
                threshold. Balanced training weights make this a triage score, not a long-run flood frequency.
              </p>
            </>
          ) : (
            <div className="mt-4 rounded-2xl border border-warn/40 bg-background/70 p-4">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warn" aria-hidden="true" />
                <div>
                  <p className="text-sm font-bold text-foreground">Live forecast unavailable for this town</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {selectedLocation?.data_unavailable_reason ??
                      "The forecast service did not return complete weather and river values. No current prediction is shown."}
                  </p>
                  <button
                    type="button"
                    onClick={onOpenModel}
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-[11px] font-bold text-primary-foreground hover:bg-primary/90"
                  >
                    Run a manual model estimate <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {selectedLocation?.scope_note && (
            <p className="mt-3 rounded-xl border border-border bg-background/55 p-2.5 text-[10px] leading-relaxed text-muted-foreground">
              <span className="font-bold text-foreground">Location scope: </span>
              {selectedLocation.scope_note}
            </p>
          )}
        </div>

        <div className="space-y-4">
          <div className="rounded-3xl border border-border bg-card p-4 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Estimated risk periods</p>
                <h3 className="mt-0.5 text-sm font-bold text-foreground">Next {selectedLocation?.risk_periods.length ?? 0} forecast days</h3>
              </div>
              <CalendarClock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </div>
            {selectedLocation?.risk_periods.length ? (
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2">
                {selectedLocation.risk_periods.map((period, index) => (
                  <TimelineCard key={period.date} period={period} first={index === 0} />
                ))}
              </div>
            ) : (
              <p className="mt-3 rounded-xl border border-border bg-background/60 p-3 text-[11px] text-muted-foreground">
                Forecast periods are unavailable. The app does not fill missing days with old data.
              </p>
            )}
            <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground/80">
              Daily model estimates from forecast weather, soil moisture and shared GloFAS river discharge. These
              are not exact flood dates or times.
            </p>
          </div>

          <div className="rounded-3xl border border-border bg-card p-4 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Town risk distribution</p>
                <h3 className="mt-0.5 text-sm font-bold text-foreground">
                  {okLocations.length} of {locations.length} towns with live inputs
                </h3>
              </div>
              <button
                type="button"
                onClick={onOpenLocations}
                className="inline-flex items-center gap-1 text-[10.5px] font-bold text-primary hover:underline"
              >
                All locations <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
            <div className="mt-3 grid grid-cols-4 gap-2">
              {(["Low", "Moderate", "High", "Critical"] as RiskLevel[]).map((level) => {
                const levelTone = riskTone(level);
                return (
                  <div key={level} className={`rounded-xl border p-2 text-center ${levelTone.card}`}>
                    <p className={`text-lg font-black ${levelTone.text}`}>{counts[level]}</p>
                    <p className="text-[9.5px] font-bold text-foreground">{level}</p>
                  </div>
                );
              })}
            </div>
            {okLocations.length > 0 && (
              <div className="mt-3 space-y-1.5">
                {okLocations.slice(0, 3).map((item, index) => {
                  const itemTone = riskTone(item.today?.risk_level ?? null);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectLocation(item.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition hover:brightness-105 ${
                        item.id === selectedLocation?.id ? "border-primary/60 bg-primary/10" : "border-border bg-background/60"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="text-[10px] font-bold text-muted-foreground">#{index + 1}</span>
                        <span className="truncate text-[11px] font-bold text-foreground">{item.name}</span>
                      </span>
                      <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${itemTone.badge}`}>
                        {item.today?.risk_level} · {item.today?.probability_percent.toFixed(1)}%
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            <p className="mt-2.5 text-[10px] leading-relaxed text-muted-foreground/80">
              All towns share the validated district model and one river-discharge forecast. Rainfall and soil
              inputs differ by town. Town flood labels are not available, so this is not an official ranking.
            </p>
          </div>
        </div>
      </section>

      {/* Quick actions */}
      <section className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            label: "Risk map & evacuation",
            detail: "Map facilities and plan an offline route",
            icon: <MapIcon className="h-4 w-4" aria-hidden="true" />,
            onClick: onOpenMap,
          },
          {
            label: "Ask the assistant",
            detail: "Explain this risk, factors and precautions",
            icon: <Bot className="h-4 w-4" aria-hidden="true" />,
            onClick: () => onOpenAssistant(`Why is ${selectedLocation?.name ?? "this location"} at this risk level?`),
          },
          {
            label: "Find candidate shelters",
            detail: "Nearest mapped sites and caveats",
            icon: <GitBranch className="h-4 w-4" aria-hidden="true" />,
            onClick: () => onOpenAssistant(`Where are the nearest candidate shelters in ${selectedLocation?.name ?? "my location"}?`),
          },
          {
            label: "Manual model & validation",
            detail: "Try inputs, scenarios and measured scores",
            icon: <ShieldAlert className="h-4 w-4" aria-hidden="true" />,
            onClick: onOpenModel,
          },
        ].map((action) => (
          <button
            key={action.label}
            type="button"
            onClick={action.onClick}
            className="group flex items-start gap-3 rounded-2xl border border-border bg-card p-3 text-left transition hover:border-primary/45 hover:bg-primary/5"
          >
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
              {action.icon}
            </span>
            <span className="min-w-0">
              <span className="block text-[11.5px] font-bold text-foreground">{action.label}</span>
              <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">{action.detail}</span>
            </span>
          </button>
        ))}
      </section>

      {/* Inputs and river status */}
      <section className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
        <div className="rounded-3xl border border-border bg-card p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Current available conditions</p>
              <h3 className="mt-0.5 text-sm font-bold text-foreground">
                Forecast weather, soil and river inputs{today?.forecast_date ? ` · ${today.forecast_date}` : ""}
              </h3>
            </div>
            <span className="rounded-full border border-border bg-secondary px-2.5 py-0.5 text-[9.5px] font-bold text-muted-foreground">
              Forecast data · not gauge readings
            </span>
          </div>
          {today ? (
            <>
              <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {inputMetrics(today.inputs).map((metric) => (
                  <MetricCard key={metric.label} {...metric} />
                ))}
              </div>
              <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground/85">
                {locationsData?.forecast_source.weather.note} River discharge is the shared GloFAS forecast at
                Dowlaiswaram. Forecast grid for this town:{" "}
                {selectedLocation?.forecast_grid?.latitude?.toFixed(3) ?? "n/a"}°N,{" "}
                {selectedLocation?.forecast_grid?.longitude?.toFixed(3) ?? "n/a"}°E.{" "}
                {locationsData?.forecast_source.forecast_horizon_note}
              </p>
            </>
          ) : (
            <p className="mt-3 rounded-xl border border-border bg-background/60 p-3 text-[11px] text-muted-foreground">
              Current weather and river inputs are unavailable for this town. No old value is shown as a current
              reading.
            </p>
          )}
        </div>

        <div className="space-y-4">
          <div className="rounded-3xl border border-border bg-card p-4 shadow-sm">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">River water level</p>
            <h3 className="mt-0.5 text-sm font-bold text-foreground">Gauge level feed unavailable</h3>
            <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">
              {locationsData?.river_water_level.message ??
                "Live gauge water level is not available. The connected river feed gives discharge only."}
            </p>
            {locationsData?.river_water_level.verified_historical_readings.length ? (
              <details className="mt-2.5 rounded-xl border border-border bg-background/60 p-2.5 text-[10.5px] text-muted-foreground">
                <summary className="cursor-pointer font-bold text-foreground">
                  Verified historical gauge readings (not live)
                </summary>
                <ul className="mt-2 space-y-1.5">
                  {locationsData.river_water_level.verified_historical_readings.map((reading) => (
                    <li key={reading.event_id}>
                      <span className="font-bold text-foreground">{eventShortName(reading.event_id)}: </span>
                      {reading.reading} <span className="text-[9.5px]">({reading.source_id})</span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>

          <div className="rounded-3xl border border-border bg-card p-4 shadow-sm">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Confidence and limitations</p>
            <h3 className="mt-0.5 text-sm font-bold text-foreground">How to read this estimate</h3>
            <ul className="mt-2 space-y-1.5">
              {(locationsData?.limitations ?? []).slice(0, 3).map((item) => (
                <li key={item} className="flex items-start gap-1.5 text-[10.5px] leading-relaxed text-muted-foreground">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-warn" />
                  {item}
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={onOpenModel}
              className="mt-2.5 inline-flex items-center gap-1 text-[10.5px] font-bold text-primary hover:underline"
            >
              See all limits and measured validation <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      {/* Top factors + historical context */}
      <section className="grid gap-4 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        <div className="rounded-3xl border border-border bg-card p-4 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Explainable AI</p>
              <h3 className="mt-0.5 text-sm font-bold text-foreground">Top 3 factors behind this estimate</h3>
            </div>
            {today && (
              <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${tone.badge}`}>
                {today.risk_level} · {today.probability_percent.toFixed(1)}%
              </span>
            )}
          </div>
          {today ? (
            <>
              <div className="mt-3">
                <FactorList factors={today.top_factors} />
              </div>
              <p className="mt-2.5 text-[10px] leading-relaxed text-muted-foreground/80">
                Each bar shows the change in flood probability when that input is replaced with the training
                median. “pp” means percentage points. Factors show model sensitivity, not proof of causation.
              </p>
            </>
          ) : (
            <p className="mt-3 rounded-xl border border-border bg-background/60 p-3 text-[11px] text-muted-foreground">
              Factor explanations need a current model prediction. They are not available while live forecast
              data is missing.
            </p>
          )}
        </div>

        <div className="rounded-3xl border border-border bg-card p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Verified historical context</p>
              <h3 className="mt-0.5 text-sm font-bold text-foreground">
                {selectedLocation?.name ?? "Town"} in official records
              </h3>
            </div>
            <button
              type="button"
              onClick={onOpenLocations}
              className="inline-flex items-center gap-1 text-[10.5px] font-bold text-primary hover:underline"
            >
              More history <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            {selectedLocation?.local_context ?? "No local context is available."}
          </p>
          <div className="mt-3 space-y-2">
            {(selectedLocation?.historical_evidence ?? []).slice(0, 2).map((item, index) => (
              <div key={`${item.event_id}-${index}`} className="rounded-xl border border-border bg-background/60 p-2.5">
                <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">
                  {eventShortName(item.event_id)} · {item.source_id}
                </p>
                <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">{item.fact}</p>
              </div>
            ))}
          </div>
          {replayPeak && (
            <div className="mt-3 rounded-xl border border-border bg-background/60 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">
                  Historical event-day replay · not a current forecast
                </p>
                <span className={`rounded-full border px-2 py-0.5 text-[9.5px] font-bold ${riskTone(replayPeak.peak_risk_level).badge}`}>
                  {replayPeak.peak_risk_level} · {replayPeak.peak_probability_percent.toFixed(1)}%
                </span>
              </div>
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                Highest replay for {eventShortName(replayPeak.event_id)} on {replayPeak.peak_date}, using local
                ERA5 weather and shared Dowlaiswaram discharge. The event window is a district-wide verified
                label, not a town-specific accuracy score.
              </p>
            </div>
          )}
          {today && (
            <button
              type="button"
              onClick={() => onOpenAssistant(`Why is ${selectedLocation?.name ?? "this location"} at this risk level?`)}
              className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3 py-1.5 text-[10.5px] font-bold text-primary hover:bg-primary/15"
            >
              <Bot className="h-3.5 w-3.5" aria-hidden="true" /> Ask why this town has this risk
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
