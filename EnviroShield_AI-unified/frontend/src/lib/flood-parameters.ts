import {
  FLOOD_THRESHOLDS,
  classifyFloodRisk,
  type SensorRiskLevel,
} from "./risk-thresholds.generated.ts";
import {
  computeSensorCriticalPercent,
  type TelemetryCriticalInput,
} from "./critical-percent.ts";

export interface FloodTelemetrySample extends TelemetryCriticalInput {
  created_at?: string | null;
  sensor_timestamp?: string | null;
  rainfall_72h_mm?: number | null;
  river_discharge_m3_s?: number | null;
  reservoir_inflow_m3_s?: number | null;
  reservoir_outflow_m3_s?: number | null;
}

export type FloodParameterKey =
  | "rainfall_intensity"
  | "river_water_level"
  | "river_rise_rate"
  | "river_discharge"
  | "soil_saturation"
  | "rainfall_accumulation";

export interface FloodParameterReading {
  key: FloodParameterKey;
  name: string;
  shortName: string;
  icon: string;
  valueDisplay: string;
  unit: string;
  level: SensorRiskLevel | "NO DATA";
  criticalPercent: number;
  method: string;
  normalRange: string;
  thresholdsText: string;
  explanation: string;
}

export interface FloodParametersSummary {
  rainfallMmHr: number | null;
  rainfallAccumulationMm: number | null;
  riverWaterLevelM: number | null;
  riverRiseRateMHr: number | null;
  riverDischargeM3s: number | null;
  soilSaturationPct: number | null;
  reservoirLevelM: number | null;
  parameters: Record<FloodParameterKey, FloodParameterReading>;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseFinite(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function mapLinear(
  value: number,
  inStart: number,
  inEnd: number,
  outStart: number,
  outEnd: number,
): number {
  if (inStart === inEnd) return outEnd;
  const ratio = clamp((value - inStart) / (inEnd - inStart), 0, 1);
  return outStart + ratio * (outEnd - outStart);
}

export function classifyRainfallIntensity(mmHr: number | null): SensorRiskLevel | null {
  if (mmHr === null) return null;
  if (mmHr >= 65) return "CRITICAL";
  if (mmHr >= 30) return "HIGH";
  if (mmHr >= 15) return "MODERATE";
  if (mmHr >= 8) return "LOW";
  return "NORMAL";
}

export function classifyRiverRiseRate(mPerHr: number | null): SensorRiskLevel | null {
  if (mPerHr === null) return null;
  if (mPerHr >= 1.0) return "CRITICAL";
  if (mPerHr >= 0.5) return "HIGH";
  if (mPerHr >= 0.25) return "MODERATE";
  if (mPerHr >= 0.1) return "LOW";
  return "NORMAL";
}

export function classifySoilSaturation(pct: number | null): SensorRiskLevel | null {
  if (pct === null) return null;
  if (pct >= 90) return "CRITICAL";
  if (pct >= 75) return "HIGH";
  if (pct >= 60) return "MODERATE";
  if (pct >= 40) return "LOW";
  return "NORMAL";
}

export function classifyRiverDischarge(m3s: number | null): SensorRiskLevel | null {
  if (m3s === null) return null;
  if (m3s >= 3500) return "CRITICAL";
  if (m3s >= 2200) return "HIGH";
  if (m3s >= 1200) return "MODERATE";
  if (m3s >= 600) return "LOW";
  return "NORMAL";
}

export function classifyRainfallAccumulation(mm24h: number | null): SensorRiskLevel | null {
  if (mm24h === null) return null;
  if (mm24h >= 180) return "CRITICAL";
  if (mm24h >= 100) return "HIGH";
  if (mm24h >= 50) return "MODERATE";
  if (mm24h >= 20) return "LOW";
  return "NORMAL";
}

function percentFromBand(
  value: number | null,
  thresholds: { low: number; moderate: number; high: number; critical: number; max: number },
): number {
  if (value === null) return 0;
  if (value >= thresholds.critical) {
    return Math.round(mapLinear(value, thresholds.critical, thresholds.max, 90, 100));
  }
  if (value >= thresholds.high) {
    return Math.round(mapLinear(value, thresholds.high, thresholds.critical, 75, 89));
  }
  if (value >= thresholds.moderate) {
    return Math.round(mapLinear(value, thresholds.moderate, thresholds.high, 50, 74));
  }
  if (value >= thresholds.low) {
    return Math.round(mapLinear(value, thresholds.low, thresholds.moderate, 30, 49));
  }
  return Math.round(mapLinear(value, 0, thresholds.low, 0, 29));
}

export function evaluateFloodParameters(
  current: FloodTelemetrySample | null | undefined,
  previous?: FloodTelemetrySample | null,
): FloodParametersSummary {
  const riverWaterLevelM = parseFinite(current?.river_water_level_m);
  const rainfallMmHr = parseFinite(current?.rainfall_intensity_mm_h);
  const soilSaturationPct = parseFinite(current?.soil_moisture_pct);
  const reservoirLevelM = parseFinite(current?.reservoir_level_m);
  const riverDischargeM3s = parseFinite(current?.river_discharge_m3_s);
  const rainfallAccumulationMm = parseFinite(current?.rainfall_24h_mm);

  // Prefer the contract's rise-rate field; otherwise compute from consecutive rows.
  let riverRiseRateMHr = parseFinite(current?.water_level_rise_rate_m_h);
  if (riverRiseRateMHr === null && riverWaterLevelM !== null) {
    const prevLevel = parseFinite(previous?.river_water_level_m);
    const currTs = current?.sensor_timestamp ?? current?.created_at;
    const prevTs = previous?.sensor_timestamp ?? previous?.created_at;
    const currMs = currTs ? Date.parse(currTs) : NaN;
    const prevMs = prevTs ? Date.parse(prevTs) : NaN;
    if (prevLevel !== null && Number.isFinite(currMs) && Number.isFinite(prevMs) && currMs > prevMs) {
      const elapsedHours = Math.max(1 / 60, (currMs - prevMs) / 3_600_000);
      riverRiseRateMHr = Math.round(clamp((riverWaterLevelM - prevLevel) / elapsedHours, -5, 10) * 100) / 100;
    }
  }

  const rainfallLevel = classifyRainfallIntensity(rainfallMmHr) ?? "NO DATA";
  const levelRisk = classifyFloodRisk(riverWaterLevelM) ?? "NO DATA";
  const riseLevel =
    classifyRiverRiseRate(riverRiseRateMHr !== null ? Math.max(0, riverRiseRateMHr) : null) ??
    "NO DATA";
  const dischargeLevel = classifyRiverDischarge(riverDischargeM3s) ?? "NO DATA";
  const soilLevel = classifySoilSaturation(soilSaturationPct) ?? "NO DATA";
  const accumLevel = classifyRainfallAccumulation(rainfallAccumulationMm) ?? "NO DATA";

  const parameters: Record<FloodParameterKey, FloodParameterReading> = {
    rainfall_intensity: {
      key: "rainfall_intensity",
      name: "Rainfall Intensity",
      shortName: "Rainfall",
      icon: "🌧️",
      valueDisplay: rainfallMmHr !== null ? `${rainfallMmHr.toFixed(1)}` : "--",
      unit: "mm/h",
      level: rainfallLevel,
      criticalPercent:
        rainfallMmHr !== null ? computeSensorCriticalPercent("rainfall", rainfallMmHr) : 0,
      method: "Direct station gauge (simulated)",
      normalRange: "< 15 mm/h (Light)",
      thresholdsText: "Low 8 · Mod 15 · High 30 · Crit ≥65 mm/h",
      explanation:
        "Hourly precipitation rate driving flash runoff and drainage overflow. Rates ≥30 mm/h indicate heavy flood-producing rainfall.",
    },
    river_water_level: {
      key: "river_water_level",
      name: "River Water Level",
      shortName: "River Level",
      icon: "🌊",
      valueDisplay: riverWaterLevelM !== null ? `${riverWaterLevelM.toFixed(2)}` : "--",
      unit: "m",
      level: levelRisk,
      criticalPercent:
        riverWaterLevelM !== null
          ? computeSensorCriticalPercent("flood", riverWaterLevelM, current?.flood_risk ?? current?.risk_level)
          : 0,
      method: "Configurable river gauge thresholds",
      normalRange: `< ${FLOOD_THRESHOLDS.lowMin} m (Normal)`,
      thresholdsText: `Low ≥${FLOOD_THRESHOLDS.lowMin} · Mod ≥${FLOOD_THRESHOLDS.moderateMin} · High ≥${FLOOD_THRESHOLDS.highMin} · Crit ≥${FLOOD_THRESHOLDS.criticalMin} m`,
      explanation:
        "Primary flood gauge reading from the shared risk specification. Higher values indicate greater flood severity.",
    },
    river_rise_rate: {
      key: "river_rise_rate",
      name: "Water Rise Rate",
      shortName: "Rise Rate",
      icon: "📈",
      valueDisplay:
        riverRiseRateMHr !== null
          ? `${riverRiseRateMHr > 0 ? "+" : ""}${riverRiseRateMHr.toFixed(2)}`
          : "--",
      unit: "m/h",
      level: riseLevel,
      criticalPercent:
        riverRiseRateMHr !== null ? computeSensorCriticalPercent("rise_rate", riverRiseRateMHr) : 0,
      method: "(Current level − Previous level) ÷ Time",
      normalRange: "< 0.25 m/h (Steady)",
      thresholdsText: "Low 0.1 · Mod 0.25 · High 0.5 · Crit ≥1.0 m/h",
      explanation:
        "Rate at which river level is rising between consecutive readings. Rapid rise warns of incoming surge before cresting.",
    },
    river_discharge: {
      key: "river_discharge",
      name: "River Discharge",
      shortName: "Discharge",
      icon: "💧",
      valueDisplay: riverDischargeM3s !== null ? `${Math.round(riverDischargeM3s)}` : "--",
      unit: "m³/s",
      level: dischargeLevel,
      criticalPercent: percentFromBand(riverDischargeM3s, {
        low: 600,
        moderate: 1200,
        high: 2200,
        critical: 3500,
        max: 5000,
      }),
      method: "Derived from channel flow model",
      normalRange: "< 1200 m³/s",
      thresholdsText: "Low 600 · Mod 1200 · High 2200 · Crit ≥3500 m³/s",
      explanation:
        "Estimated volumetric river flow rate used to assess downstream inundation pressure.",
    },
    soil_saturation: {
      key: "soil_saturation",
      name: "Soil Moisture",
      shortName: "Soil Moisture",
      icon: "🌱",
      valueDisplay: soilSaturationPct !== null ? `${Math.round(soilSaturationPct)}` : "--",
      unit: "%",
      level: soilLevel,
      criticalPercent:
        soilSaturationPct !== null
          ? computeSensorCriticalPercent("soil_moisture", soilSaturationPct)
          : 0,
      method: "Direct station moisture probe (simulated)",
      normalRange: "< 60% (Absorptive)",
      thresholdsText: "Low 40% · Mod 60% · High 75% · Crit ≥90%",
      explanation:
        "Indicates ground saturation. Saturated soil (≥75%) cannot absorb rainfall, accelerating surface flooding.",
    },
    rainfall_accumulation: {
      key: "rainfall_accumulation",
      name: "24h Rainfall Total",
      shortName: "24h Rain",
      icon: "☔",
      valueDisplay: rainfallAccumulationMm !== null ? `${rainfallAccumulationMm.toFixed(1)}` : "--",
      unit: "mm",
      level: accumLevel,
      criticalPercent: percentFromBand(rainfallAccumulationMm, {
        low: 20,
        moderate: 50,
        high: 100,
        critical: 180,
        max: 260,
      }),
      method: "Derived 24-hour cumulative rainfall",
      normalRange: "< 50 mm (Normal)",
      thresholdsText: "Low 20 · Mod 50 · High 100 · Crit ≥180 mm",
      explanation:
        "Cumulative 24-hour rainfall load contributing to river basin swell and sustained flood risk.",
    },
  };

  return {
    rainfallMmHr,
    rainfallAccumulationMm,
    riverWaterLevelM,
    riverRiseRateMHr,
    riverDischargeM3s,
    soilSaturationPct,
    reservoirLevelM,
    parameters,
  };
}
