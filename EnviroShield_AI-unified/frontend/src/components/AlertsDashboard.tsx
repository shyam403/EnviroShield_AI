import { useState } from "react";
import type { TelemetryRiskResult } from "../lib/ai-monitor";
import { formatLocalizedAge } from "../lib/i18n-core";
import { localizeAlertRecord } from "../lib/alert-localization";
import VoiceReadoutButton from "./VoiceReadoutButton";
import { useAlertHistory30d } from "../lib/environment-fusion";
import { useI18n } from "../lib/i18n";
import type { SyncedDataset } from "../lib/sync";

interface AlertsDashboardProps {
  dataset: SyncedDataset | null;
  risk: TelemetryRiskResult;
  closures: Array<{
    id: string;
    road_name: string;
    reason: string | null;
    lat: number;
    lng: number;
    passable: boolean;
    source: string;
    reported_at: string;
  }>;
  onNavigateToMap?: () => void;
  alertThresholdPercent?: number;
  alertNotificationsEnabled?: boolean;
}

export default function AlertsDashboard({
  dataset,
  risk,
  closures,
  onNavigateToMap,
  alertThresholdPercent = 50,
  alertNotificationsEnabled = true,
}: AlertsDashboardProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<"all" | "critical" | "warning" | "closures">("all");
  const [hazardFilter, setHazardFilter] = useState<"all" | "flood" | "earthquake">("all");
  const [historyPage, setHistoryPage] = useState(1);
  const historyApi = useAlertHistory30d({
    enabled: true,
    page: historyPage,
    limit: 20,
    riskLevel: filter === "critical" ? "CRITICAL" : filter === "warning" ? "HIGH" : "ALL",
    hazardType: hazardFilter,
  });

  const apiAlerts = historyApi.data?.items ?? null;
  const alerts = apiAlerts
    ? apiAlerts
    : dataset?.telemetry && risk.alerts.length === 0
      ? []
      : risk.alerts.length > 0
        ? risk.alerts
        : dataset?.alerts || [];

  const sensorDisplayLabel = (
    key: "flood" | "rainfall" | "rise_rate" | "soil_moisture" | "reservoir",
  ) => {
    switch (key) {
      case "flood":
        return t("sensor.grid.riverLevel");
      case "rainfall":
        return t("sensor.grid.rainfall");
      case "rise_rate":
        return t("sensor.grid.riseRate");
      case "soil_moisture":
        return t("sensor.grid.soilMoisture");
      case "reservoir":
        return t("sensor.grid.reservoir");
    }
  };

  const getSeverityStyle = (severity: string) => {
    switch (severity.toLowerCase()) {
      case "severe":
      case "critical":
        return {
          badge: "bg-danger/15 text-danger border-danger/30",
          border: "border-danger/40",
          dot: "bg-danger",
          icon: "🔴",
          label: t("alerts.severity.critical"),
        };
      case "warning":
      case "high":
        return {
          badge: "bg-danger/15 text-danger border-danger/30",
          border: "border-danger/40",
          dot: "bg-danger",
          icon: "🔴",
          label: t("alerts.severity.warning"),
        };
      case "watch":
      case "caution":
        return {
          badge: "bg-warn/15 text-warn border-warn/30",
          border: "border-warn/30",
          dot: "bg-warn",
          icon: "🟠",
          label: t("alerts.severity.watch"),
        };
      default:
        return {
          badge: "bg-info/15 text-info border-info/30",
          border: "border-info/30",
          dot: "bg-info",
          icon: "ℹ️",
          label: t("alerts.severity.info"),
        };
    }
  };

  const filteredAlerts = alerts.filter((alert) => {
    if (filter === "all") return true;
    if (filter === "critical")
      return alert.severity === "severe" || (alert.severity as string) === "critical";
    if (filter === "warning") return alert.severity === "warning" || alert.severity === "watch";
    return false;
  });

  const criticalCount = alerts.filter(
    (a) => a.severity === "severe" || (a.severity as string) === "critical",
  ).length;
  const warningCount = alerts.filter(
    (a) => a.severity === "warning" || a.severity === "watch",
  ).length;

  return (
    <div className="flex flex-col h-full bg-transparent text-foreground overflow-y-auto pb-24">
      <div className="px-4 py-6 max-w-2xl mx-auto w-full space-y-6">
        {/* Header */}
        <div>
          <p className="text-xs font-semibold text-safe uppercase tracking-widest">
            {t("alerts.kicker")}
          </p>
          <div className="flex items-center justify-between mt-1">
            <h1 className="text-2xl font-bold text-foreground tracking-tight">
              {t("alerts.title")}
            </h1>
            <span className="text-xs text-muted-foreground">
              {t("alerts.synced", { age: formatLocalizedAge(dataset?.syncedAt ?? null, t) })}
            </span>
          </div>
        </div>

        {/* Disaster Critical Percentage Summary */}
        <div className="glass-card card-expand p-4 rounded-3xl space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t("criticalAlert.liveCriticality")}
              </p>
              <div className="flex items-baseline gap-2 mt-0.5">
                <span className="text-2xl font-black text-foreground">{risk.criticalPercent}%</span>
                <span
                  className={`text-xs font-bold uppercase ${
                    risk.criticalTier === "critical" || risk.criticalTier === "high"
                      ? "text-danger"
                      : risk.criticalTier === "warning"
                        ? "text-warn"
                        : "text-safe"
                  }`}
                >
                  {risk.criticalTier === "critical"
                    ? t("criticalAlert.short.critical")
                    : risk.criticalTier === "high"
                      ? t("criticalAlert.short.high")
                      : risk.criticalTier === "warning"
                        ? t("criticalAlert.short.warning")
                        : t("criticalAlert.short.normal")}
                </span>
              </div>
            </div>
            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                !alertNotificationsEnabled
                  ? "border-border bg-background/60 text-muted-foreground"
                  : risk.criticalPercent >= alertThresholdPercent
                    ? "border-danger/40 bg-danger/15 text-danger"
                    : "border-safe/30 bg-safe/10 text-safe"
              }`}
            >
              {!alertNotificationsEnabled
                ? t("criticalAlert.paused")
                : risk.criticalPercent >= alertThresholdPercent
                  ? t("criticalAlert.activeAt", { threshold: alertThresholdPercent })
                  : t("criticalAlert.notifyAt", { threshold: alertThresholdPercent })}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {(["flood", "rainfall", "rise_rate", "soil_moisture", "reservoir"] as const).map((key) => {
              const info = risk.criticalEvaluation.sensors[key];
              const barColor =
                info.percent >= 90
                  ? "bg-danger"
                  : info.percent >= 75
                    ? "bg-danger/80"
                    : info.percent >= 50
                      ? "bg-warn"
                      : "bg-safe";
              return (
                <div
                  key={key}
                  className="rounded-xl bg-background/60 border border-border px-2.5 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-foreground truncate">
                      {sensorDisplayLabel(key)}
                    </span>
                    <span className="font-black text-foreground">{info.percent}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-secondary overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${barColor}`}
                      style={{ width: `${info.percent}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Severity Count Filter Tabs */}
        <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
          <button
            type="button"
            onClick={() => setFilter("all")}
            className={`btn-press px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap ${
              filter === "all"
                ? "glow-btn bg-foreground text-background"
                : "glass-card text-muted-foreground"
            }`}
          >
            {t("alerts.filterAll", { count: alerts.length + closures.length })}
          </button>
          <button
            type="button"
            onClick={() => setFilter("critical")}
            className={`btn-press px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 ${
              filter === "critical"
                ? "glow-btn-danger bg-danger text-white"
                : "glass-card text-danger"
            }`}
          >
            <span>🔴 {t("alerts.filterCritical", { count: criticalCount })}</span>
          </button>
          <button
            type="button"
            onClick={() => setFilter("warning")}
            className={`btn-press px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 ${
              filter === "warning"
                ? "glow-btn-warn bg-warn text-background"
                : "glass-card text-warn"
            }`}
          >
            <span>🟠 {t("alerts.filterWarning", { count: warningCount })}</span>
          </button>
          <button
            type="button"
            onClick={() => setFilter("closures")}
            className={`btn-press px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 ${
              filter === "closures"
                ? "glow-btn bg-foreground text-background"
                : "glass-card text-muted-foreground"
            }`}
          >
            <span>🚧 {t("alerts.filterClosures", { count: closures.length })}</span>
          </button>
        </div>

        {/* Empty State */}
        {filteredAlerts.length === 0 && (filter !== "closures" || closures.length === 0) && (
          <div className="glass-card p-8 rounded-3xl text-center space-y-3">
            <div className="text-4xl">🛡️</div>
            <h3 className="text-base font-bold text-foreground">{t("alerts.emptyTitle")}</h3>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto leading-relaxed">
              {t("alerts.emptyBody")}
            </p>
          </div>
        )}

        {/* 30-Day History Hazard Filter & Pagination (R1.4) */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="px-2 py-0.5 rounded-full border border-info/30 bg-info/10 text-info font-bold text-[10px] uppercase">
              {t("alerts.history30d")}
            </span>
            {(["all", "flood", "earthquake"] as const).map((hz) => (
              <button
                key={hz}
                type="button"
                onClick={() => {
                  setHazardFilter(hz);
                  setHistoryPage(1);
                }}
                className={`btn-press px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${
                  hazardFilter === hz
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-border bg-background/50 text-muted-foreground"
                }`}
              >
                {hz === "all"
                  ? t("alerts.hazardAll")
                  : hz === "flood"
                    ? t("alerts.hazardFlood")
                    : t("alerts.hazardEarthquake")}
              </button>
            ))}
          </div>
          {historyApi.data?.pagination && (
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <span>
                {t("alerts.pageOf", {
                  page: historyApi.data.pagination.page,
                  totalPages: historyApi.data.pagination.totalPages,
                  total: historyApi.data.pagination.total,
                })}
              </span>
              <button
                type="button"
                disabled={historyPage <= 1}
                onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                className="btn-press px-2 py-0.5 rounded border border-border disabled:opacity-40"
              >
                {t("alerts.prevPage")}
              </button>
              <button
                type="button"
                disabled={!historyApi.data.pagination.hasMore}
                onClick={() => setHistoryPage((p) => p + 1)}
                className="btn-press px-2 py-0.5 rounded border border-border disabled:opacity-40"
              >
                {t("alerts.nextPage")}
              </button>
            </div>
          )}
        </div>

        {/* Alerts List */}
        {filter !== "closures" && (
          <div className="space-y-4">
            {filteredAlerts.map((alert) => {
              const isLegacyAlert = "area" in alert && "title" in alert && "issued_at" in alert;
              const area = isLegacyAlert ? (alert as { area?: string | null }).area ?? null : null;
              const localized = localizeAlertRecord(alert as Parameters<typeof localizeAlertRecord>[0], t);
              const title = localized.title;
              const message = localized.message;
              const issuedAt =
                "issued_at" in alert && alert.issued_at
                  ? alert.issued_at
                  : "timestamp" in alert && alert.timestamp
                    ? alert.timestamp
                    : new Date().toISOString();
              const waterLevelM =
                "water_level_m" in alert ? (alert as { water_level_m?: number | null }).water_level_m ?? null : null;
              const criticalPercent =
                !isLegacyAlert && "criticalPercent" in alert ? alert.criticalPercent : undefined;
              const style = getSeverityStyle(alert.severity);

              return (
                <article
                  key={alert.id}
                  className={`glass-card card-expand p-4 rounded-2xl border ${style.border} space-y-3 relative overflow-hidden`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider border ${style.badge}`}
                      >
                        {style.label}
                      </span>
                      {typeof criticalPercent === "number" && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-background/80 border border-border text-foreground">
                          {t("criticalAlert.percentLabel", { percent: criticalPercent })}
                        </span>
                      )}
                      {area && (
                        <span className="text-xs text-muted-foreground font-medium truncate">
                          📍 {area}
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-muted-foreground/80 shrink-0">
                      {formatLocalizedAge(issuedAt, t)}
                    </span>
                  </div>

                  <div>
                    <h3 className="text-base font-bold text-foreground leading-snug">{title}</h3>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{message}</p>
                    <p className="text-[11px] text-safe font-medium mt-1.5">
                      {t("alerts.recommendedAction")}: {localized.action}
                    </p>
                    <div className="mt-2">
                      <VoiceReadoutButton text={`${title}. ${message}. ${localized.action}`} />
                    </div>
                  </div>

                  {waterLevelM && (
                    <div className="p-2.5 rounded-xl bg-background/60 border border-border flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">{t("alerts.estimatedDepth")}</span>
                      <span className="font-bold text-danger">
                        {t("alerts.meters", { value: waterLevelM })}
                      </span>
                    </div>
                  )}

                  <div className="pt-2 border-t border-border flex items-center justify-between text-[11px] text-muted-foreground/80">
                    <span>
                      {t("alerts.sourceLine", {
                        source: alert.source || t("alerts.defaultSource"),
                      })}
                    </span>
                    {onNavigateToMap && (
                      <button
                        type="button"
                        onClick={onNavigateToMap}
                        className="text-safe hover:text-safe font-semibold"
                      >
                        {t("alerts.viewOnMap")}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Road Closures Section */}
        {(filter === "all" || filter === "closures") && closures.length > 0 && (
          <div className="space-y-3">
            <h3 className="text-sm font-bold text-foreground uppercase tracking-wider flex items-center gap-2">
              <span>🚧</span> {t("alerts.closuresHeading", { count: closures.length })}
            </h3>
            <div className="space-y-2.5">
              {closures.map((closure) => (
                <div
                  key={closure.id}
                  className="glass-card card-expand p-3.5 rounded-2xl flex items-start gap-3"
                >
                  <span className="text-xl mt-0.5">⚠️</span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <p className="font-bold text-sm text-foreground truncate">
                        {closure.road_name}
                      </p>
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                          closure.passable
                            ? "bg-warn/15 text-warn border border-warn/30"
                            : "bg-danger/15 text-danger border border-danger/30"
                        }`}
                      >
                        {closure.passable ? t("alerts.passable") : t("alerts.blocked")}
                      </span>
                    </div>
                    {closure.reason && (
                      <p className="text-xs text-muted-foreground mt-1">{closure.reason}</p>
                    )}
                    <p className="text-[10px] text-muted-foreground/80 mt-1.5">
                      {t("alerts.reportedLine", {
                        age: formatLocalizedAge(closure.reported_at, t),
                        source: closure.source,
                      })}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
