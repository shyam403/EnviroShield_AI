import { useMemo, useState } from "react";
import type { SensorTelemetry, SyncedDataset } from "../lib/sync";
import type { AIMonitorResult, TelemetryRiskResult } from "../lib/ai-monitor";
import {
  formatLocalizedAge,
  localizePhaseLabel,
  localizePhaseShort,
  localizeRiskLevel,
  localizeSourceKind,
} from "../lib/i18n-core";
import { useI18n } from "../lib/i18n";
import type { TelemetryPhase } from "../lib/cloud-telemetry";
import { TELEMETRY_STATION_ID } from "../lib/cloud-telemetry";
import {
  useFloodHistory,
} from "../lib/flood-intelligence";
import {
  useLiveFloodPrediction,
  useRegionalFusion,
  type DataStatus,
} from "../lib/environment-fusion";
import { evaluateFloodParameters } from "../lib/flood-parameters";
import { RISK_BADGE } from "./SensorReadings";
import SensorControlPanel from "./SensorControlPanel";
import type { SimulationValues } from "./SensorControlPanel";
import type { SensorRiskLevel } from "../lib/risk-thresholds.generated";
import { classifyFloodRisk } from "../lib/risk-thresholds.generated";
import VoiceReadoutButton from "./VoiceReadoutButton";

interface HomeDashboardProps {
  dataset: SyncedDataset | null;
  previousTelemetry?: SensorTelemetry | null;
  aiMonitor: AIMonitorResult;
  risk: TelemetryRiskResult;
  online: boolean;
  onNavigate: (tab: string) => void;
  telemetryPhase: TelemetryPhase;
  profileName: string;
  onSaveSimulation: (values: SimulationValues) => Promise<unknown>;
  /** Owner enabled Sensor Control in Settings → Developer Options. */
  showSensorControl: boolean;
  alertThresholdPercent?: number;
}

function formatValue(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return Number(value).toFixed(digits);
}

function riskBadgeStyle(level: SensorRiskLevel | null): string {
  return level ? RISK_BADGE[level] : "border-border bg-secondary/60 text-muted-foreground";
}

function provenanceLabel(value: string | undefined | null): string {
  switch (value) {
    case "simulated_direct_sensor":
      return "Simulated direct";
    case "derived":
      return "Derived";
    case "external_weather":
      return "External weather";
    default:
      return "No provenance";
  }
}

export default function HomeDashboard({
  dataset,
  previousTelemetry = null,
  aiMonitor,
  risk,
  online,
  onNavigate,
  telemetryPhase,
  profileName,
  onSaveSimulation,
  showSensorControl,
  alertThresholdPercent = 50,
}: HomeDashboardProps) {
  const { t } = useI18n();
  const telemetry = dataset?.telemetry ?? null;
  const stationId = telemetry?.station_id || TELEMETRY_STATION_ID;
  const [selectedMetric, setSelectedMetric] = useState<string | null>(null);
  const [historyHours, setHistoryHours] = useState<24 | 72>(24);
  const homeRisk = risk.overallRisk;
  const level = useMemo<SensorRiskLevel | null>(
    () => classifyFloodRisk(telemetry?.river_water_level_m ?? null),
    [telemetry?.river_water_level_m],
  );
  const floodParams = useMemo(
    () => evaluateFloodParameters(telemetry, previousTelemetry),
    [telemetry, previousTelemetry],
  );

  const history = useFloodHistory(stationId, online, historyHours, telemetry?.created_at ?? null);
  const fusion = useRegionalFusion(online);
  const livePred = useLiveFloodPrediction(online, true);

  const statusTone = (status: DataStatus | undefined) => {
    switch (status) {
      case "LIVE":
        return "border-safe/40 bg-safe/10 text-safe";
      case "SIMULATED":
      case "DERIVED":
        return "border-info/40 bg-info/10 text-info";
      case "STALE":
      case "PARTIAL":
        return "border-warn/40 bg-warn/10 text-warn";
      default:
        return "border-border bg-secondary/60 text-muted-foreground";
    }
  };

  const phaseShort = localizePhaseShort(telemetryPhase, telemetry?.source, t);
  const phaseLabel = localizePhaseLabel(telemetryPhase, t);

  const phaseColor =
    telemetryPhase === "live" || telemetryPhase === "simulation"
      ? "bg-primary animate-pulse shadow-[0_0_8px_#34d399]"
      : telemetryPhase === "stale" || telemetryPhase === "waiting"
        ? "bg-warn"
        : "bg-danger";

  const getGreeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return t("home.greeting.morning");
    if (hour < 18) return t("home.greeting.afternoon");
    return t("home.greeting.evening");
  };

  const getStatusBanner = () => {
    switch (homeRisk) {
      case "NORMAL":
      case "LOW":
        return {
          bg: "bg-safe/10 border-safe/30 text-safe",
          icon: "🟢",
          badge: localizeRiskLevel(homeRisk, t),
          title:
            homeRisk === "NORMAL" ? t("home.status.normal.title") : t("home.status.low.title"),
          subtitle:
            homeRisk === "NORMAL"
              ? t("home.status.normal.subtitle")
              : t("home.status.low.subtitle"),
        };
      case "MODERATE":
        return {
          bg: "bg-warn/10 border-warn/30 text-warn",
          icon: "🟠",
          badge: localizeRiskLevel("MODERATE", t),
          title: t("home.status.moderate.title"),
          subtitle: t("home.status.moderate.subtitle"),
        };
      case "HIGH":
        return {
          bg: "bg-warn/10 border-warn/40 text-warn",
          icon: "⚠️",
          badge: localizeRiskLevel("HIGH", t),
          title: t("home.status.high.title"),
          subtitle: t("home.status.high.subtitle"),
        };
      case "CRITICAL":
      default:
        return {
          bg: "bg-danger/10 border-danger/40 text-danger",
          icon: "🔴",
          badge: localizeRiskLevel("CRITICAL", t),
          title: t("home.status.critical.title"),
          subtitle: t("home.status.critical.subtitle"),
        };
    }
  };

  const banner = getStatusBanner();
  const firstName = profileName.trim().split(" ")[0] || "there";
  const riseRateValue =
    telemetry?.water_level_rise_rate_m_h ?? floodParams.riverRiseRateMHr ?? null;
  const riseRateSub =
    telemetry?.water_level_rise_rate_m_h != null
      ? provenanceLabel(telemetry?.provenance?.water_level_rise_rate_m_h)
      : floodParams.riverRiseRateMHr != null
        ? "Derived (Δ level / Δ time)"
        : provenanceLabel(null);

  const metricCards = [
    {
      key: "level",
      label: t("sensor.grid.riverLevel"),
      value: formatValue(telemetry?.river_water_level_m),
      unit: "m",
      icon: "🌊",
      badge: level,
      sub: provenanceLabel(telemetry?.provenance?.river_water_level_m),
      className: "col-span-2",
    },
    {
      key: "rain",
      label: t("sensor.grid.rainfall"),
      value: formatValue(telemetry?.rainfall_intensity_mm_h, 1),
      unit: "mm/h",
      icon: "🌧️",
      badge: null,
      sub: provenanceLabel(telemetry?.provenance?.rainfall_intensity_mm_h),
      className: "",
    },
    {
      key: "rise",
      label: t("sensor.grid.riseRate"),
      value:
        riseRateValue != null
          ? `${riseRateValue > 0 ? "+" : ""}${formatValue(riseRateValue)}`
          : "—",
      unit: "m/h",
      icon: "📈",
      badge: null,
      sub: riseRateSub,
      className: "",
    },
    {
      key: "rain24",
      label: t("sensor.grid.rain24h"),
      value: formatValue(telemetry?.rainfall_24h_mm, 1),
      unit: "mm",
      icon: "⏱️",
      badge: null,
      sub: provenanceLabel(telemetry?.provenance?.rainfall_24h_mm),
      className: "",
    },
    {
      key: "rain72",
      label: "Rainfall 72 h",
      value: formatValue(telemetry?.rainfall_72h_mm, 1),
      unit: "mm",
      icon: "🗓️",
      badge: null,
      sub: provenanceLabel(telemetry?.provenance?.rainfall_72h_mm),
      className: "",
    },
    {
      key: "discharge",
      label: t("sensor.grid.discharge"),
      value: formatValue(telemetry?.river_discharge_m3_s, 0),
      unit: "m³/s",
      icon: "🏞️",
      badge: null,
      sub: provenanceLabel(telemetry?.provenance?.river_discharge_m3_s),
      className: "",
    },
    {
      key: "soil",
      label: t("sensor.grid.soilMoisture"),
      value: formatValue(telemetry?.soil_moisture_pct, 0),
      unit: "%",
      icon: "🪴",
      badge: null,
      sub: provenanceLabel(telemetry?.provenance?.soil_moisture_pct),
      className: "",
    },
    {
      key: "reservoir",
      label: t("sensor.grid.reservoir"),
      value: formatValue(telemetry?.reservoir_level_m),
      unit: "m",
      icon: "🏔️",
      badge: null,
      sub: provenanceLabel(telemetry?.provenance?.reservoir_level_m),
      className: "",
    },
    {
      key: "inflow",
      label: "Reservoir Inflow",
      value: formatValue(telemetry?.reservoir_inflow_m3_s, 0),
      unit: "m³/s",
      icon: "➡️",
      badge: null,
      sub: provenanceLabel(telemetry?.provenance?.reservoir_inflow_m3_s),
      className: "",
    },
    {
      key: "outflow",
      label: "Reservoir Outflow",
      value: formatValue(telemetry?.reservoir_outflow_m3_s, 0),
      unit: "m³/s",
      icon: "⬅️",
      badge: null,
      sub: provenanceLabel(telemetry?.provenance?.reservoir_outflow_m3_s),
      className: "",
    },
  ];

  const selected = selectedMetric
    ? (metricCards.find((card) => card.key === selectedMetric) ?? null)
    : null;

  const predData = livePred.data;
  const pred = predData?.prediction ?? null;
  const predStatus = livePred.loading
    ? "loading"
    : livePred.error
      ? "offline"
      : predData?.status === "OK"
        ? "ok"
        : predData?.status === "STALE_INPUTS"
          ? "stale"
          : predData?.status === "MISSING_INPUTS"
            ? "missing"
            : "offline";

  const predBadge = () => {
    switch (predStatus) {
      case "ok":
        return { label: t("livePred.badgeTrained"), cls: "border-safe/40 bg-safe/10 text-safe" };
      case "stale":
        return { label: t("livePred.badgeStale"), cls: "border-warn/40 bg-warn/10 text-warn" };
      case "missing":
        return { label: t("livePred.badgeMissing"), cls: "border-warn/40 bg-warn/10 text-warn" };
      case "loading":
        return { label: t("livePred.badgeLoading"), cls: "border-border bg-secondary/60 text-muted-foreground" };
      default:
        return { label: t("livePred.badgeOffline"), cls: "border-danger/40 bg-danger/10 text-danger" };
    }
  };
  const activeBadge = predBadge();

  const riskTone = (lvl: string | undefined) => {
    const u = (lvl || "").toUpperCase();
    if (u === "CRITICAL") return "border-danger/40 bg-danger/10 text-danger";
    if (u === "HIGH") return "border-warn/40 bg-warn/10 text-warn";
    if (u === "MODERATE") return "border-info/40 bg-info/10 text-info";
    if (u === "LOW") return "border-safe/40 bg-safe/10 text-safe";
    return "border-border bg-secondary/60 text-muted-foreground";
  };

  const liveWeather = predData?.weather_summary ?? null;
  const liveRiver = predData?.river_summary ?? null;
  const wxStatus: DataStatus =
    liveWeather?.fetch_status ??
    liveWeather?.data_status ??
    fusion.data?.weather.fetch_status ??
    fusion.data?.weather.data_status ??
    "UNAVAILABLE";
  const rvStatus: DataStatus =
    liveRiver?.fetch_status ??
    liveRiver?.data_status ??
    fusion.data?.river.forecast.fetch_status ??
    fusion.data?.river.forecast.data_status ??
    "UNAVAILABLE";
  const eqStatus: DataStatus =
    fusion.data?.earthquakes.fetch_status ??
    fusion.data?.earthquakes.data_status ??
    "UNAVAILABLE";
  const wxTemp = liveWeather?.temperature_c ?? fusion.data?.weather.temperature_c ?? null;
  const wxRainNow = liveWeather?.rainfall_current_mm_h ?? fusion.data?.weather.rainfall_intensity_mm_h ?? null;
  const wxRainDay = liveWeather?.rainfall_today_mm ?? fusion.data?.weather.rainfall_24h_mm ?? null;
  const wxUpdated = liveWeather?.observed_at ?? liveWeather?.retrieved_at ?? fusion.data?.weather.observed_at ?? fusion.data?.weather.retrieved_at ?? null;
  const wxPersistence = liveWeather?.persistence_status ?? fusion.data?.weather.persistence_status ?? null;
  const rvDischarge = liveRiver?.river_discharge_m3_s ?? fusion.data?.river.forecast.river_discharge_m3_s ?? null;
  const rvChange3d = liveRiver?.river_discharge_change_3d_m3s ?? fusion.data?.river.forecast.river_discharge_change_3d_m3s ?? null;
  const rvUpdated = liveRiver?.measurement_timestamp ?? liveRiver?.retrieved_at ?? fusion.data?.river.forecast.measurement_timestamp ?? fusion.data?.river.forecast.retrieved_at ?? null;
  const eqUpdated = fusion.data?.earthquakes.retrieved_at ?? null;

  const maxRain = Math.max(
    1,
    ...history.rows.map((row) => Number(row.rainfall_intensity_mm_h) || 0),
  );
  const maxLevel = Math.max(1, ...history.rows.map((row) => Number(row.river_water_level_m) || 0));
  const historyPoints = history.rows.slice(-48);

  const criticalBarColor =
    risk.criticalPercent >= 90
      ? "bg-danger"
      : risk.criticalPercent >= 75
        ? "bg-danger/80"
        : risk.criticalPercent >= 50
          ? "bg-warn"
          : "bg-safe";

  return (
    <div className="flex flex-col h-full bg-transparent text-foreground overflow-y-auto pb-24">
      <div className="px-4 py-6 max-w-2xl mx-auto w-full space-y-6">
        {/* Header Greeting & Live Status */}
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-safe uppercase tracking-widest">
              EnviroShield AI · Flood Intelligence
            </p>
            <h1 className="text-2xl font-bold text-foreground tracking-tight mt-0.5 truncate">
              {getGreeting()}, {firstName} 👋
            </h1>
          </div>
          <div className="glass-card flex items-center gap-2 px-3 py-1.5 rounded-full shrink-0">
            <span className={`w-2 h-2 rounded-full ${phaseColor}`} />
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {phaseLabel}
            </span>
          </div>
        </div>

        {/* Primary Status Banner with R2 Critical Percentage Gauge */}
        <div className={`glass-card card-expand p-5 rounded-3xl border ${banner.bg}`}>
          <div className="flex items-start gap-3.5">
            <span className="text-2xl mt-0.5">{banner.icon}</span>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider opacity-80">
                    {banner.badge}
                  </span>
                  <span className="text-xs opacity-50">
                    • {formatLocalizedAge(dataset?.syncedAt ?? null, t)}
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-background/70 border border-border text-[11px] font-black text-foreground">
                  {t("criticalAlert.percentLabel", { percent: risk.criticalPercent })}
                </span>
              </div>
              <h2 className="text-lg font-bold text-foreground mt-1 leading-snug">
                {banner.title}
              </h2>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                {banner.subtitle}
              </p>
              <div className="mt-2">
                <VoiceReadoutButton text={`${banner.title}. ${banner.subtitle}`} />
              </div>
              <div className="mt-2.5 space-y-1">
                <div className="h-1.5 w-full rounded-full bg-background/60 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${criticalBarColor}`}
                    style={{ width: `${risk.criticalPercent}%` }}
                  />
                </div>
                <p className="text-[11px] text-muted-foreground flex items-center justify-between gap-2 flex-wrap">
                  <span>
                    Station: <span className="font-semibold text-foreground">{stationId}</span> ·{" "}
                    Risk: <span className="font-bold">{localizeRiskLevel(homeRisk, t)}</span> ·{" "}
                    Mode: <span className="font-semibold">{telemetry?.mode ?? "—"}</span>
                  </span>
                  <span>
                    {risk.criticalPercent >= alertThresholdPercent
                      ? t("criticalAlert.activeAt", { threshold: alertThresholdPercent })
                      : t("criticalAlert.notifyAt", { threshold: alertThresholdPercent })}
                  </span>
                </p>
              </div>
            </div>
          </div>

          {aiMonitor.severity !== "safe" && (
            <div className="mt-4 pt-3 border-t border-border flex gap-2">
              <button
                type="button"
                onClick={() => onNavigate("alerts")}
                className="btn-press flex-1 py-2 rounded-xl bg-secondary/80 hover:bg-secondary text-foreground text-xs font-bold"
              >
                View Active Alerts →
              </button>
              <button
                type="button"
                onClick={() => onNavigate("map")}
                className="btn-press glow-btn flex-1 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold"
              >
                Find Safe Route
              </button>
            </div>
          )}
        </div>

        {/* Regional Environmental Data Fusion (R1.1: Weather + River + USGS Earthquakes) */}
        <section className="glass-card card-expand p-4 rounded-3xl space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-foreground">{t("fusion.title")}</h3>
              <p className="text-xs text-muted-foreground">{t("fusion.subtitle")}</p>
            </div>
            <span
              className={`shrink-0 px-2 py-0.5 rounded-full border text-[10px] font-black uppercase ${statusTone(
                fusion.data?.overall_status ?? (online ? "UNAVAILABLE" : "STALE"),
              )}`}
            >
              {fusion.data?.overall_status ?? (fusion.loading ? "…" : t("fusion.unavailable"))}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
            <div className="rounded-xl bg-background/60 border border-border p-3 space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className="font-bold text-foreground truncate">{t("fusion.weather")}</span>
                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-black ${statusTone(wxStatus)}`}>
                  {wxStatus}
                </span>
              </div>
              <p className="text-sm font-black text-foreground">
                {wxTemp != null
                  ? `${wxTemp}°C · ${wxRainNow ?? 0} mm/h`
                  : "—"}
              </p>
              <p className="text-[10px] text-muted-foreground truncate">
                {fusion.data?.weather.condition_label ??
                  liveWeather?.condition_label ??
                  fusion.data?.weather.error ??
                  t("fusion.unavailable")}
              </p>
              <p className="text-[9px] text-muted-foreground/80 truncate">
                {wxUpdated ? formatLocalizedAge(wxUpdated, t) : "—"}
                {wxPersistence === "FAILED" ? " · cloud save skipped" : ""}
              </p>
            </div>

            <div className="rounded-xl bg-background/60 border border-border p-3 space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className="font-bold text-foreground truncate">{t("fusion.river")}</span>
                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-black ${statusTone(rvStatus)}`}>
                  {rvStatus}
                </span>
              </div>
              <p className="text-sm font-black text-foreground">
                {rvDischarge != null
                  ? `${Math.round(rvDischarge)} m³/s`
                  : "—"}
              </p>
              <p className="text-[10px] text-muted-foreground truncate">
                {telemetry?.river_water_level_m != null
                  ? `Sim gauge: ${telemetry.river_water_level_m.toFixed(2)} m`
                  : "GloFAS modelled discharge"}
              </p>
              <p className="text-[9px] text-muted-foreground/80 truncate">
                {rvUpdated ? formatLocalizedAge(rvUpdated, t) : "—"}
              </p>
            </div>

            <div className="rounded-xl bg-background/60 border border-border p-3 space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className="font-bold text-foreground truncate">{t("fusion.earthquakes")}</span>
                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-black ${statusTone(eqStatus)}`}>
                  {eqStatus}
                </span>
              </div>
              <p className="text-sm font-black text-foreground">
                {fusion.data?.earthquakes
                  ? fusion.data.earthquakes.count > 0
                    ? `M${fusion.data.earthquakes.events[0]?.magnitude.toFixed(1)}`
                    : "0"
                  : "—"}
              </p>
              <p className="text-[10px] text-muted-foreground truncate">
                {fusion.data?.earthquakes
                  ? fusion.data.earthquakes.count === 0
                    ? t("fusion.noQuakes")
                    : t("fusion.quakesCount", { count: fusion.data.earthquakes.count })
                  : fusion.error ?? t("fusion.unavailable")}
              </p>
              <p className="text-[9px] text-muted-foreground/80 truncate">
                {eqUpdated ? formatLocalizedAge(eqUpdated, t) : "—"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate("risk")}
            className="btn-press w-full flex items-center justify-between gap-2 rounded-xl border border-safe/35 bg-safe/10 px-3 py-2.5 text-left"
          >
            <div className="min-w-0">
              <p className="text-xs font-bold text-safe">{t("fusion.openRiskTab")}</p>
              <p className="text-[10px] text-muted-foreground truncate">{t("fusion.openRiskHint")}</p>
            </div>
            <span className="text-base shrink-0">🌊</span>
          </button>
        </section>

        {/* East Godavari AI Flood Prediction (R2.1–R2.4 live fusion) */}
        <section className="glass-card card-expand p-4 rounded-3xl space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-base font-bold text-foreground">{t("livePred.title")}</h3>
              <p className="text-xs text-muted-foreground">{t("livePred.subtitle")}</p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${activeBadge.cls}`}
              >
                {activeBadge.label}
              </span>
              <button
                type="button"
                onClick={() => {
                  void fusion.refresh();
                  void livePred.refresh();
                }}
                className="btn-press text-[10px] font-semibold px-2 py-0.5 rounded-full border border-border bg-background/60 text-muted-foreground hover:text-foreground"
              >
                {t("livePred.refresh")}
              </button>
            </div>
          </div>

          {predStatus === "loading" ? (
            <div className="p-3 rounded-xl bg-secondary/40 border border-border text-xs text-muted-foreground">
              Loading East Godavari Risk Engine prediction…
            </div>
          ) : predStatus === "offline" ? (
            <div className="p-3 rounded-xl bg-danger/10 border border-danger/30 text-xs text-danger space-y-1">
              <p className="font-bold">{t("livePred.offlineMsg")}</p>
              {livePred.error ? (
                <p className="text-[11px] text-foreground/80">{livePred.error}</p>
              ) : null}
            </div>
          ) : predStatus === "missing" ? (
            <div className="p-3 rounded-xl bg-warn/10 border border-warn/30 text-xs text-warn space-y-1">
              <p className="font-bold">
                {t("livePred.missingMsg", {
                  fields: (predData?.missing_fields ?? []).join(", ") || "unknown",
                })}
              </p>
              <p className="text-[11px] text-foreground/80">{t("livePred.noGaugeNote")}</p>
            </div>
          ) : pred ? (
            <>
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-2xl bg-background/60 border border-border p-3 space-y-0.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    {t("livePred.probLabel")}
                  </p>
                  <p className="text-xl font-black text-foreground">
                    {pred.probability_percent.toFixed(1)}%
                  </p>
                  <span className={`inline-block px-1.5 py-0.5 rounded border text-[9px] font-black uppercase ${riskTone(pred.risk_level)}`}>
                    {pred.risk_level}
                  </span>
                </div>
                <div className="rounded-2xl bg-background/60 border border-border p-3 space-y-0.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    {t("livePred.confLabel")}
                  </p>
                  <p className="text-xl font-black text-foreground">
                    {pred.confidence_percent.toFixed(1)}%
                  </p>
                  <p className="text-[10px] text-muted-foreground truncate">
                    {predData?.forecast_date ?? "—"}
                  </p>
                </div>
                <div className="rounded-2xl bg-background/60 border border-border p-3 space-y-0.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Model
                  </p>
                  <p className="text-xs font-black text-foreground leading-tight">
                    {predData?.model?.display_name ?? pred.model_name ?? "Logistic regression"}
                  </p>
                  <p className="text-[10px] text-muted-foreground truncate">
                    {predData?.model?.training_period ?? "2019–2024"}
                  </p>
                </div>
              </div>

              {pred.top_factors?.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold text-foreground">
                    {t("livePred.topFactors")}
                  </p>
                  <div className="space-y-1.5">
                    {pred.top_factors.slice(0, 3).map((factor) => (
                      <div
                        key={factor.feature}
                        className="rounded-xl bg-background/60 border border-border px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-foreground truncate">{factor.label}</p>
                          <p className="text-[10px] text-muted-foreground truncate">
                            {factor.description}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="font-black text-foreground">
                            {factor.value} {factor.unit}
                          </p>
                          <p
                            className={`text-[9px] font-bold uppercase ${
                              factor.direction === "raises" ? "text-warn" : "text-safe"
                            }`}
                          >
                            {factor.direction === "raises" ? "▲ raises" : "▼ lowers"}{" "}
                            ({factor.contribution >= 0 ? "+" : ""}
                            {(factor.contribution * 100).toFixed(1)}%)
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {predData?.scenarios?.scenarios?.length ? (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold text-foreground">
                    {t("livePred.scenariosTitle")}
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {predData.scenarios.scenarios.map((sc) => (
                      <div
                        key={sc.id}
                        className="rounded-xl bg-background/60 border border-border p-2.5 space-y-0.5 text-[10px]"
                      >
                        <p className="font-bold text-foreground truncate">
                          {sc.name.replace(" rainfall", "")} (p{sc.percentile})
                        </p>
                        <p className="text-sm font-black text-foreground">
                          {sc.probability_percent.toFixed(1)}%
                        </p>
                        <p className="text-muted-foreground">
                          {sc.rain_7d_mm.toFixed(1)} mm/7d · {sc.risk_level}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="rounded-xl bg-secondary/40 border border-border p-2.5 text-[10px] leading-relaxed text-muted-foreground space-y-1">
                {predData?.validation && (
                  <p className="font-semibold text-foreground/90">
                    {t("livePred.validationNote", {
                      loeo:
                        predData.validation.loeo_hit_rate != null
                          ? `${(predData.validation.loeo_hit_rate * 100).toFixed(1)}%`
                          : "—",
                      events: String(predData.validation.loeo_events_detected ?? "4/4"),
                      chrono:
                        predData.validation.chronological_hit_rate != null
                          ? `${(predData.validation.chronological_hit_rate * 100).toFixed(1)}%`
                          : "—",
                    })}
                  </p>
                )}
                <p>{t("livePred.noGaugeNote")}</p>
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="truncate">
                    {predData?.disclaimer || "Research estimate, not an official warning."}
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate("risk")}
                    className="shrink-0 font-bold text-safe hover:underline"
                  >
                    {t("livePred.openRisk")}
                  </button>
                </div>
              </div>
            </>
          ) : null}
        </section>

        {/* Live Flood Conditions: real Open-Meteo weather + GloFAS discharge + separate simulated station */}
        <div>
          <div className="flex items-center justify-between mb-3 gap-2">
            <div>
              <h3 className="text-base font-bold text-foreground">{t("liveCond.title")}</h3>
              <p className="text-xs text-muted-foreground">{t("liveCond.subtitle")}</p>
            </div>
            <span className="text-xs text-muted-foreground/80 shrink-0">Node: {stationId}</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mb-3">
            <div className="glass-card p-3 rounded-2xl space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold uppercase text-muted-foreground truncate">
                  {t("liveCond.temp")}
                </span>
                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-black ${statusTone(wxStatus)}`}>
                  {wxStatus}
                </span>
              </div>
              <p className="text-xl font-black text-foreground">
                {wxTemp != null ? `${wxTemp.toFixed(1)}°C` : "—"}
              </p>
              <p className="text-[10px] text-muted-foreground truncate">
                Open-Meteo · {formatLocalizedAge(wxUpdated, t)}
              </p>
            </div>

            <div className="glass-card p-3 rounded-2xl space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold uppercase text-muted-foreground truncate">
                  {t("liveCond.rainNow")}
                </span>
                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-black ${statusTone(wxStatus)}`}>
                  {wxStatus}
                </span>
              </div>
              <p className="text-xl font-black text-foreground">
                {wxRainNow != null ? `${wxRainNow.toFixed(1)} mm/h` : "—"}
              </p>
              <p className="text-[10px] text-muted-foreground truncate">
                {wxRainDay != null ? `Daily: ${wxRainDay.toFixed(1)} mm/day` : "Open-Meteo"}
              </p>
            </div>

            <div className="glass-card p-3 rounded-2xl space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold uppercase text-muted-foreground truncate">
                  {t("liveCond.discharge")}
                </span>
                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-black ${statusTone(rvStatus)}`}>
                  {rvStatus}
                </span>
              </div>
              <p className="text-xl font-black text-foreground">
                {rvDischarge != null ? `${Math.round(rvDischarge)} m³/s` : "—"}
              </p>
              <p className="text-[10px] text-muted-foreground truncate">
                GloFAS v4{rvChange3d != null ? ` · Δ3d ${rvChange3d >= 0 ? "+" : ""}${Math.round(rvChange3d)}` : ""} · {formatLocalizedAge(rvUpdated, t)}
              </p>
            </div>

            <div className="glass-card p-3 rounded-2xl space-y-1 col-span-2 sm:col-span-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase text-muted-foreground">
                  {t("liveCond.waterLevel")}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded border text-[9px] font-black ${
                    telemetry?.river_water_level_m != null
                      ? statusTone("SIMULATED")
                      : statusTone("UNAVAILABLE")
                  }`}
                >
                  {telemetry?.river_water_level_m != null ? "SIMULATED" : "UNAVAILABLE"}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2 flex-wrap">
                <p className="text-xl font-black text-foreground">
                  {telemetry?.river_water_level_m != null
                    ? `${telemetry.river_water_level_m.toFixed(2)} m`
                    : "—"}
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {telemetry?.river_water_level_m != null
                    ? t("liveCond.simGauge")
                    : t("liveCond.noLiveGauge")}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {metricCards.map((card) => (
              <button
                key={card.key}
                type="button"
                onClick={() => setSelectedMetric(card.key)}
                className={`btn-press glass-card card-expand text-left p-4 rounded-2xl relative overflow-hidden ${card.className}`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    {card.label}
                  </span>
                  <span className="text-base">{card.icon}</span>
                </div>
                <div className="mt-3 flex items-baseline gap-1">
                  <span className="text-2xl font-black text-foreground">{card.value}</span>
                  <span className="text-xs text-muted-foreground/80">{card.unit}</span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                  {card.badge && (
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[9px] font-black ${riskBadgeStyle(card.badge)}`}
                    >
                      {localizeRiskLevel(card.badge, t)}
                    </span>
                  )}
                  <span className="text-muted-foreground/80">{card.sub}</span>
                  <span className="text-muted-foreground/60">• {phaseShort}</span>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Historical charts (R1) */}
        <div className="glass-card card-expand p-4 rounded-3xl space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-foreground">Flood History</h3>
              <p className="text-xs text-muted-foreground">
                Stored flood_telemetry rows · {historyPoints.length} point
                {historyPoints.length === 1 ? "" : "s"}
              </p>
            </div>
            <div className="flex gap-1 bg-background/60 p-1 rounded-lg border border-border">
              {([24, 72] as const).map((hours) => (
                <button
                  key={hours}
                  type="button"
                  onClick={() => setHistoryHours(hours)}
                  className={`btn-press px-2 py-0.5 rounded text-[11px] font-semibold ${
                    historyHours === hours
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {hours}H
                </button>
              ))}
            </div>
          </div>

          {history.error ? (
            <p className="text-[11px] text-warn">History unavailable: {history.error}</p>
          ) : historyPoints.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              No stored telemetry in this window yet. Charts appear when flood readings are stored.
            </p>
          ) : (
            <>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">
                  River water level (m)
                </p>
                <div className="h-20 flex items-end gap-0.5">
                  {historyPoints.map((row, idx) => (
                    <div
                      key={`level-${row.id ?? idx}`}
                      title={`${formatValue(row.river_water_level_m)} m at ${row.sensor_timestamp}`}
                      className="flex-1 rounded-t bg-primary/70"
                      style={{
                        height: `${Math.max(8, Math.round(((Number(row.river_water_level_m) || 0) / maxLevel) * 100))}%`,
                      }}
                    />
                  ))}
                </div>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">
                  Rainfall intensity (mm/h)
                </p>
                <div className="h-16 flex items-end gap-0.5">
                  {historyPoints.map((row, idx) => (
                    <div
                      key={`rain-${row.id ?? idx}`}
                      title={`${formatValue(row.rainfall_intensity_mm_h, 1)} mm/h at ${row.sensor_timestamp}`}
                      className="flex-1 rounded-t bg-info/70"
                      style={{
                        height: `${Math.max(8, Math.round(((Number(row.rainfall_intensity_mm_h) || 0) / maxRain) * 100))}%`,
                      }}
                    />
                  ))}
                </div>
              </div>
              <p className="text-[10px] text-muted-foreground/70">
                Last stored reading{" "}
                {formatLocalizedAge(historyPoints[historyPoints.length - 1]?.created_at ?? null, t)}
              </p>
            </>
          )}
        </div>

        {/* Station monitoring summary (R1) */}
        <div className="glass-card card-expand p-4 rounded-3xl space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-foreground">Station Monitoring</h3>
            <button
              type="button"
              onClick={() => onNavigate("map")}
              className="text-[11px] font-bold text-safe hover:underline"
            >
              Open map →
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-xl bg-background/60 border border-border px-3 py-2">
              <p className="text-muted-foreground">Station</p>
              <p className="font-bold text-foreground">{stationId}</p>
            </div>
            <div className="rounded-xl bg-background/60 border border-border px-3 py-2">
              <p className="text-muted-foreground">Risk level</p>
              <p className="font-bold text-foreground">{localizeRiskLevel(homeRisk, t)}</p>
            </div>
            <div className="rounded-xl bg-background/60 border border-border px-3 py-2">
              <p className="text-muted-foreground">{t("sensor.provenance.source")}</p>
              <p className="font-bold text-foreground">
                {telemetry ? localizeSourceKind(telemetry.source, t) : t("common.noData")}
              </p>
            </div>
            <div className="rounded-xl bg-background/60 border border-border px-3 py-2">
              <p className="text-muted-foreground">Sensor timestamp</p>
              <p className="font-bold text-foreground">
                {formatLocalizedAge(telemetry?.sensor_timestamp ?? telemetry?.created_at ?? null, t)}
              </p>
            </div>
          </div>
          <p className="text-[10px] text-muted-foreground/80">
            Simulated / derived readings only. No physical flood sensor is installed at this
            station.
          </p>
        </div>

        {showSensorControl && (
          <SensorControlPanel telemetry={telemetry ?? null} onSave={onSaveSimulation} />
        )}

        {/* Quick Action Shortcuts */}
        <div>
          <h3 className="text-base font-bold text-foreground mb-3">Quick Navigation</h3>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onNavigate("map")}
              className="btn-press glass-card flex items-center gap-3 p-4 rounded-2xl text-left"
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-safe/15 text-safe text-xl">
                🗺️
              </span>
              <div>
                <p className="font-bold text-sm text-foreground">{t("nav.map")}</p>
                <p className="text-xs text-muted-foreground">Stations & safe routes</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("alerts")}
              className="btn-press glass-card flex items-center gap-3 p-4 rounded-2xl text-left"
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-warn/15 text-warn text-xl">
                🔔
              </span>
              <div>
                <p className="font-bold text-sm text-foreground">{t("nav.alerts")}</p>
                <p className="text-xs text-muted-foreground">Warnings & closures</p>
              </div>
            </button>
          </div>
        </div>

        {/* AI Intelligence Summary */}
        <div className="glass-card card-expand p-4 rounded-3xl space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-lg">🧠</span>
              <span className="text-xs font-bold uppercase tracking-wider text-safe">
                EnviroShield Flood Monitor
              </span>
            </div>
            <span className="text-xs font-bold px-2 py-0.5 rounded bg-secondary text-foreground">
              {aiMonitor.score}/100 Score
            </span>
          </div>
          <p className="text-xs text-foreground/80 leading-relaxed">{aiMonitor.summary}</p>
          {aiMonitor.actions.length > 0 && (
            <div className="pt-2 border-t border-border space-y-1">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                Recommended Action:
              </p>
              <p className="text-xs text-safe font-medium">→ {aiMonitor.actions[0]}</p>
            </div>
          )}
          <p className="text-[10px] text-muted-foreground/70">
            Rule-based on-device assessment. Not the trained AI flood prediction model.
          </p>
        </div>
      </div>

      {selected && (
        <div className="glass-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="glass-sheet sheet-spring w-full max-w-md rounded-3xl p-5 text-foreground shadow-2xl space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-semibold text-safe uppercase tracking-wider">
                  Flood metric detail
                </p>
                <h3 className="text-xl font-bold mt-1 text-foreground">{selected.label}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedMetric(null)}
                className="btn-press p-1 rounded-lg bg-secondary/60 hover:bg-secondary text-muted-foreground hover:text-foreground"
              >
                ✕
              </button>
            </div>
            <div className="p-4 rounded-xl bg-secondary/60 border border-border">
              <p className="text-xs text-muted-foreground">Current reading</p>
              <p className="text-3xl font-black mt-1 text-foreground">
                {selected.value} <span className="text-sm font-semibold">{selected.unit}</span>
              </p>
              <p className="text-xs text-muted-foreground/80 mt-1">Provenance: {selected.sub}</p>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground bg-secondary/60 p-3.5 rounded-xl border border-border">
              Flood thresholds are configurable local operational thresholds from
              shared/risk_thresholds.json v2. They are not official river danger levels. Values come
              from the Renode simulation or owner cloud simulation and are never presented as a
              physical sensor reading.
            </p>
            <button
              type="button"
              onClick={() => setSelectedMetric(null)}
              className="btn-press w-full py-3 rounded-xl bg-secondary hover:bg-secondary/80 text-foreground font-semibold text-sm"
            >
              {t("common.close")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
