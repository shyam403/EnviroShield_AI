import { useEffect, useState } from "react";
import type { SyncedDataset } from "../lib/sync";
import type { AIMonitorResult, TelemetryRiskResult } from "../lib/ai-monitor";
import { formatAge } from "../lib/local-cache";
import type { TelemetryPhase } from "../lib/cloud-telemetry";
import SensorControlPanel from "./SensorControlPanel";
import type { SimulationValues } from "./SensorControlPanel";

interface HomeDashboardProps {
  dataset: SyncedDataset | null;
  aiMonitor: AIMonitorResult;
  risk: TelemetryRiskResult;
  online: boolean;
  onNavigate: (tab: string) => void;
  telemetryPhase: TelemetryPhase;
  profileName: string;
  onSaveSimulation: (values: SimulationValues) => Promise<unknown>;
  /** Owner enabled Sensor Control in Settings → Developer Options. */
  showSensorControl: boolean;
}

type SensorType = "air" | "flood" | "earthquake" | "water";

export default function HomeDashboard({
  dataset,
  aiMonitor,
  risk,
  online,
  onNavigate,
  telemetryPhase,
  profileName,
  onSaveSimulation,
  showSensorControl,
}: HomeDashboardProps) {
  const telemetry = dataset?.telemetry;
  const [selectedSensor, setSelectedSensor] = useState<SensorType | null>(null);
  const [timeRange, setTimeRange] = useState<"24h" | "7d" | "30d">("24h");
  const homeRisk = risk.overallRisk;
  const phaseShort =
    telemetryPhase === "simulation"
      ? telemetry?.source === "cloud-simulation"
        ? "Cloud sim"
        : telemetry?.source === "renode-simulation"
          ? "Renode sim"
          : "Sim"
      : telemetryPhase === "stale"
        ? "Stale"
        : telemetryPhase === "offline"
          ? "Offline"
          : telemetryPhase === "waiting"
            ? "No data"
            : "Live";
  const phaseLabel = {
    live: "Live Telemetry",
    simulation: "Simulation Live",
    stale: "Telemetry Stale",
    offline: "Offline",
    waiting: "Waiting for Data",
  }[telemetryPhase];
  const phaseColor =
    telemetryPhase === "live" || telemetryPhase === "simulation"
      ? "bg-primary animate-pulse shadow-[0_0_8px_#34d399]"
      : telemetryPhase === "stale" || telemetryPhase === "waiting"
        ? "bg-warn"
        : "bg-danger";
  // Flood can now classify as CRITICAL; it must read as severe here as well.
  const isHighRiskLabel = (label?: string | null) => label === "HIGH" || label === "CRITICAL";

  const getGreeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return "Good morning";
    if (hour < 18) return "Good afternoon";
    return "Good evening";
  };

  const getStatusBanner = () => {
    switch (homeRisk) {
      case "SAFE":
      case "LOW":
        return {
          bg: "bg-safe/10 border-safe/30 text-safe",
          icon: "🟢",
          badge: homeRisk === "SAFE" ? "Safe" : "Low Risk",
          title: homeRisk === "SAFE" ? "All conditions normal" : "Conditions improving",
          subtitle:
            homeRisk === "SAFE"
              ? "All monitored environmental conditions are within safe thresholds."
              : "Sensors are at low risk and remain under active monitoring.",
        };
      case "MEDIUM":
        return {
          bg: "bg-warn/10 border-warn/30 text-warn",
          icon: "🟠",
          badge: "Caution",
          title: "Conditions require attention",
          subtitle: "One or more monitored environmental conditions are elevated. Stay informed.",
        };
      case "HIGH":
        return {
          bg: "bg-warn/10 border-warn/40 text-warn",
          icon: "⚠️",
          badge: "High Risk",
          title: "High-risk conditions detected",
          subtitle:
            "At least one active telemetry condition is high risk. Follow monitoring guidance.",
        };
      case "CRITICAL":
      default:
        return {
          bg: "bg-danger/10 border-danger/40 text-danger",
          icon: "🔴",
          badge: "Critical Alert",
          title: "Immediate attention required",
          subtitle: "A critical hazard condition is active. Follow emergency guidance immediately.",
        };
    }
  };

  const banner = getStatusBanner();
  const firstName = profileName.trim().split(" ")[0] || "there";

  const renderSensorModal = () => {
    if (!selectedSensor) return null;

    const sensorDetails = {
      air: {
        title: "Air Quality Index",
        value: telemetry?.air_quality ?? "--",
        unit: "% Index",
        status: telemetry?.air_risk ?? "Good",
        normalRange: "60 - 100% (Clean)",
        explanation:
          "Monitors air purity, gas concentration, and particulate matter. Higher percentage indicates cleaner air.",
        trend:
          "Air quality parameters are being updated live from connected environmental sensors.",
        trendData: [70, 72, 74, 73, 75, 74, 76],
      },
      flood: {
        title: "Flood Water Clearance",
        value: telemetry?.water_distance_cm ? `${telemetry.water_distance_cm} cm` : "--",
        unit: "Clearance to sensor",
        status: telemetry?.flood_risk ?? "Low",
        normalRange: "> 20 cm clearance (Safe)",
        explanation:
          "Ultrasonic distance sensor above water level. Values below 12cm trigger CRITICAL flood evacuation.",
        trend: "Water clearance is monitored in real-time from the district flood sensor network.",
        trendData: [28, 27, 28, 28, 27, 28, 28],
      },
      earthquake: {
        title: "Seismic Activity Intensity",
        value: telemetry?.earthquake_level != null ? `${telemetry.earthquake_level}%` : "--",
        unit: "Vibration / Intensity",
        status: telemetry?.earthquake_risk ?? "Stable",
        normalRange: "< 18% (Stable)",
        explanation:
          "Measures ground vibrations and tectonic acceleration. Values >= 25% trigger HIGH seismic alarm.",
        trend: "Seismic telemetry streamed directly from Zephyr firmware.",
        trendData: [10, 12, 11, 12, 13, 12, 12],
      },
      water: {
        title: "Water Pollution & Quality",
        value: telemetry?.water_quality != null ? `${telemetry.water_quality}%` : "--",
        unit: "Purity Index",
        status: telemetry?.water_risk ?? "Safe",
        normalRange: "> 80% (Clean Potable)",
        explanation:
          "Evaluates water purity, conductivity, and contamination. Values < 65% represent hazardous contamination.",
        trend: "Water safety rating monitored across local reservoirs.",
        trendData: [88, 87, 88, 89, 88, 88, 89],
      },
    }[selectedSensor];

    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
        <div className="w-full max-w-md bg-card border border-border rounded-2xl p-5 text-foreground shadow-2xl space-y-4">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold text-safe uppercase tracking-wider">
                Sensor Detail
              </p>
              <h3 className="text-xl font-bold mt-1 text-foreground">{sensorDetails.title}</h3>
            </div>
            <button
              type="button"
              onClick={() => setSelectedSensor(null)}
              className="p-1 rounded-lg bg-secondary/60 hover:bg-secondary text-muted-foreground hover:text-foreground transition"
            >
              ✕
            </button>
          </div>

          <div className="flex items-baseline justify-between p-4 rounded-xl bg-secondary/60 border border-border">
            <div>
              <p className="text-xs text-muted-foreground">Current Reading</p>
              <p className="text-3xl font-black mt-1 text-foreground">{sensorDetails.value}</p>
              <p className="text-xs text-muted-foreground/80 mt-0.5">{sensorDetails.unit}</p>
            </div>
            <div className="text-right">
              <span className="px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider bg-safe/15 text-safe border border-safe/30">
                {sensorDetails.status}
              </span>
              <p className="text-xs text-muted-foreground/80 mt-2">
                Normal: {sensorDetails.normalRange}
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Historical Trend</span>
              <div className="flex gap-1 bg-background/60 p-1 rounded-lg border border-border">
                {(["24h", "7d", "30d"] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setTimeRange(r)}
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold transition ${
                      timeRange === r
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {r.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-20 bg-secondary/60 rounded-xl border border-border flex items-end justify-between px-4 py-3 gap-2">
              {sensorDetails.trendData.map((val, idx) => {
                const max = Math.max(...sensorDetails.trendData, 1);
                const heightPct = Math.max(15, Math.round((val / max) * 100));
                return (
                  <div
                    key={idx}
                    className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end"
                  >
                    <div
                      className="w-full rounded-t bg-primary/70 hover:bg-primary transition-all"
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                );
              })}
            </div>
          </div>

          <div className="text-xs leading-relaxed text-muted-foreground bg-secondary/60 p-3.5 rounded-xl border border-border">
            <p className="font-semibold text-foreground mb-1">About this metric</p>
            <p>{sensorDetails.explanation}</p>
            <p className="mt-2 text-safe font-medium">● {sensorDetails.trend}</p>
          </div>

          <button
            type="button"
            onClick={() => setSelectedSensor(null)}
            className="w-full py-3 rounded-xl bg-secondary hover:bg-secondary/80 text-foreground font-semibold text-sm transition"
          >
            Close
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full bg-background text-foreground overflow-y-auto pb-24">
      {renderSensorModal()}

      <div className="px-4 py-6 max-w-2xl mx-auto w-full space-y-6">
        {/* Header Greeting & Live Status */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-safe uppercase tracking-widest">
              EnviroShield AI
            </p>
            <h1 className="text-2xl font-bold text-foreground tracking-tight mt-0.5">
              {getGreeting()}, {firstName} 👋
            </h1>
          </div>
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-secondary/60 border border-border">
            <span className={`w-2 h-2 rounded-full ${phaseColor}`} />
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {phaseLabel}
            </span>
          </div>
        </div>

        {/* Primary Status Banner */}
        <div
          className={`p-5 rounded-2xl border ${banner.bg} shadow-lg backdrop-blur-md transition-all`}
        >
          <div className="flex items-start gap-3.5">
            <span className="text-2xl mt-0.5">{banner.icon}</span>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider opacity-80">
                  {banner.badge}
                </span>
                <span className="text-xs opacity-50">• {formatAge(dataset?.syncedAt ?? null)}</span>
              </div>
              <h2 className="text-lg font-bold text-foreground mt-1 leading-snug">
                {banner.title}
              </h2>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                {banner.subtitle}
              </p>
            </div>
          </div>

          {aiMonitor.severity !== "safe" && (
            <div className="mt-4 pt-3 border-t border-border flex gap-2">
              <button
                type="button"
                onClick={() => onNavigate("alerts")}
                className="flex-1 py-2 rounded-xl bg-secondary/80 hover:bg-secondary text-foreground text-xs font-bold transition"
              >
                View Active Alerts →
              </button>
              <button
                type="button"
                onClick={() => onNavigate("map")}
                className="flex-1 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold transition hover:bg-primary"
              >
                Find Safe Route
              </button>
            </div>
          )}
        </div>

        {/* Live Environmental Sensors */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-base font-bold text-foreground">Live Environmental Conditions</h3>
              <p className="text-xs text-muted-foreground">
                Tap any sensor for detailed insights and trends
              </p>
            </div>
            <span className="text-xs text-muted-foreground/80">
              Node: {telemetry?.device_id || "ENVIRO-001"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {/* Air Quality Sensor */}
            <button
              type="button"
              onClick={() => setSelectedSensor("air")}
              className="text-left p-4 rounded-2xl bg-secondary/60 hover:bg-secondary border border-border transition-all group relative overflow-hidden"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Air Quality
                </span>
                <span className="text-base">💨</span>
              </div>
              <div className="mt-3">
                <span className="text-2xl font-black text-foreground">
                  {telemetry?.air_quality ?? "--"}
                </span>
                <span className="text-xs text-muted-foreground/80 ml-1">%</span>
              </div>
              <div className="mt-2 flex items-center gap-1.5 text-xs">
                <span
                  className={
                    isHighRiskLabel(telemetry?.air_risk)
                      ? "text-danger font-bold"
                      : "text-safe font-medium"
                  }
                >
                  {telemetry?.air_risk ? `${telemetry.air_risk} Risk` : "No data"}
                </span>
                <span className="text-muted-foreground/70">• {phaseShort}</span>
              </div>
            </button>

            {/* Flood / Water Level Sensor */}
            <button
              type="button"
              onClick={() => setSelectedSensor("flood")}
              className="text-left p-4 rounded-2xl bg-secondary/60 hover:bg-secondary border border-border transition-all group relative overflow-hidden"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Flood Clearance
                </span>
                <span className="text-base">🌊</span>
              </div>
              <div className="mt-3">
                <span className="text-2xl font-black text-foreground">
                  {telemetry?.water_distance_cm ?? "--"}
                </span>
                <span className="text-xs text-muted-foreground/80 ml-1">cm</span>
              </div>
              <div className="mt-2 flex items-center gap-1.5 text-xs">
                <span
                  className={
                    isHighRiskLabel(telemetry?.flood_risk)
                      ? "text-danger font-bold"
                      : "text-safe font-medium"
                  }
                >
                  {telemetry?.flood_risk ? `${telemetry.flood_risk} Risk` : "No data"}
                </span>
                <span className="text-muted-foreground/70">• {phaseShort}</span>
              </div>
            </button>

            {/* Seismic Activity Sensor */}
            <button
              type="button"
              onClick={() => setSelectedSensor("earthquake")}
              className="text-left p-4 rounded-2xl bg-secondary/60 hover:bg-secondary border border-border transition-all group relative overflow-hidden"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Seismic Activity
                </span>
                <span className="text-base">〰️</span>
              </div>
              <div className="mt-3">
                <span className="text-2xl font-black text-foreground">
                  {telemetry?.earthquake_level != null ? `${telemetry.earthquake_level}%` : "--"}
                </span>
              </div>
              <div className="mt-2 flex items-center gap-1.5 text-xs">
                <span
                  className={
                    isHighRiskLabel(telemetry?.earthquake_risk)
                      ? "text-danger font-bold"
                      : "text-safe font-medium"
                  }
                >
                  {telemetry?.earthquake_risk ? `${telemetry.earthquake_risk} Risk` : "No data"}
                </span>
                <span className="text-muted-foreground/70">• {phaseShort}</span>
              </div>
            </button>

            {/* Water Quality Sensor */}
            <button
              type="button"
              onClick={() => setSelectedSensor("water")}
              className="text-left p-4 rounded-2xl bg-secondary/60 hover:bg-secondary border border-border transition-all group relative overflow-hidden"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Water Purity
                </span>
                <span className="text-base">💧</span>
              </div>
              <div className="mt-3">
                <span className="text-2xl font-black text-foreground">
                  {telemetry?.water_quality ?? "--"}
                </span>
                <span className="text-xs text-muted-foreground/80 ml-1">%</span>
              </div>
              <div className="mt-2 flex items-center gap-1.5 text-xs">
                <span
                  className={
                    isHighRiskLabel(telemetry?.water_risk)
                      ? "text-danger font-bold"
                      : "text-safe font-medium"
                  }
                >
                  {telemetry?.water_risk ? `${telemetry.water_risk} Pollution` : "No data"}
                </span>
                <span className="text-muted-foreground/70">• {phaseShort}</span>
              </div>
            </button>
          </div>
        </div>

        {/* Owner-only simulation panel. Hidden unless the owner enables it in
            Settings → Developer Options (off by default). */}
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
              className="flex items-center gap-3 p-4 rounded-2xl bg-secondary/60 hover:bg-secondary border border-border transition text-left"
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-safe/15 text-safe text-xl">
                🗺️
              </span>
              <div>
                <p className="font-bold text-sm text-foreground">Safe Route Map</p>
                <p className="text-xs text-muted-foreground">Offline navigation</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("alerts")}
              className="flex items-center gap-3 p-4 rounded-2xl bg-secondary/60 hover:bg-secondary border border-border transition text-left"
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-warn/15 text-warn text-xl">
                🔔
              </span>
              <div>
                <p className="font-bold text-sm text-foreground">Hazard Alerts</p>
                <p className="text-xs text-muted-foreground">Road closures & zones</p>
              </div>
            </button>
          </div>
        </div>

        {/* AI Intelligence Summary */}
        <div className="p-4 rounded-2xl bg-secondary/60 border border-border space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-lg">🧠</span>
              <span className="text-xs font-bold uppercase tracking-wider text-safe">
                EnviroShield AI Engine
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
        </div>
      </div>
    </div>
  );
}
