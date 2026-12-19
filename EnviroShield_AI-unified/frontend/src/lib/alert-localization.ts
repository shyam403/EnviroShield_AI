/**
 * Structured alert localization (R1.3): renders database-originated alerts,
 * earthquake alerts, legacy English rows, and live telemetry alerts completely
 * in the selected language (English, Telugu, Hindi) — title, body, hazard name,
 * and recommended action.
 */
import type { Translator } from "./i18n-core.ts";
import { localizeRiskLevel } from "./i18n-core.ts";

export interface LocalizableAlert {
  id?: string;
  title?: string | null;
  message?: string | null;
  severity?: string | null;
  risk?: string | null;
  risk_level?: string | null;
  sensor?: string | null;
  type?: string | null;
  station_id?: string | null;
  water_level_m?: number | null;
  alert_code?: string | null;
  alert_params?: Record<string, unknown> | null;
  hazard_type?: string | null;
}

export interface LocalizedAlertOutput {
  title: string;
  message: string;
  action: string;
  hazardLabel: string;
  riskLabel: string;
}

function asString(value: unknown, fallback = "—"): string {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value);
}

function inferAlertCode(alert: LocalizableAlert): string | null {
  if (alert.alert_code) return alert.alert_code;
  const hazard = (alert.hazard_type || "").toLowerCase();
  const risk = (alert.risk_level || alert.risk || "").toUpperCase();
  const text = `${alert.title || ""} ${alert.message || ""}`.toLowerCase();

  if (hazard === "earthquake" || text.includes("earthquake")) {
    if (risk === "CRITICAL" || text.includes("strong")) return "earthquake.strong";
    if (risk === "HIGH" || text.includes("moderate earthquake")) return "earthquake.moderate";
    return "earthquake.minor";
  }

  if (risk === "CRITICAL" || alert.severity === "severe" || text.includes("critical flood")) {
    return "flood.critical";
  }
  if (risk === "HIGH" || alert.severity === "warning" || text.includes("high flood")) {
    return "flood.high";
  }
  if (risk === "MODERATE" || alert.severity === "watch" || text.includes("moderate flood")) {
    return "flood.moderate";
  }
  return "flood.advisory";
}

function extractParamsFromLegacyText(alert: LocalizableAlert): Record<string, unknown> {
  const existing = alert.alert_params && typeof alert.alert_params === "object" ? alert.alert_params : {};
  const msg = alert.message || "";
  const stationMatch = /station\s+([A-Za-z0-9_-]+)/i.exec(msg);
  const levelMatch = /(\d+(?:\.\d+)?)\s*m\b/i.exec(msg);
  const rainMatch = /rainfall\s+(\d+(?:\.\d+)?)\s*mm\/h/i.exec(msg);
  const soilMatch = /soil moisture\s+(\d+(?:\.\d+)?)\s*%/i.exec(msg);
  const magMatch = /(?:magnitude|M)\s*(\d+(?:\.\d+)?)/i.exec(`${alert.title || ""} ${msg}`);
  const distMatch = /(\d+(?:\.\d+)?)\s*km/i.exec(msg);

  return {
    station_id: existing["station_id"] ?? alert.station_id ?? stationMatch?.[1] ?? "ENVIRO-001",
    river_water_level_m:
      existing["river_water_level_m"] ??
      (alert.water_level_m != null ? Number(alert.water_level_m).toFixed(2) : levelMatch?.[1] ?? "—"),
    rainfall_intensity_mm_h: existing["rainfall_intensity_mm_h"] ?? rainMatch?.[1] ?? "—",
    soil_moisture_pct: existing["soil_moisture_pct"] ?? soilMatch?.[1] ?? "—",
    magnitude: existing["magnitude"] ?? magMatch?.[1] ?? "—",
    distance_km: existing["distance_km"] ?? distMatch?.[1] ?? "—",
    place: existing["place"] ?? "East Godavari",
  };
}

export function localizeAlertRecord(alert: LocalizableAlert, t: Translator): LocalizedAlertOutput {
  const code = inferAlertCode(alert);
  const params = extractParamsFromLegacyText(alert);
  const station = asString(params["station_id"], "ENVIRO-001");
  const level = asString(params["river_water_level_m"]);
  const rain = asString(params["rainfall_intensity_mm_h"]);
  const soil = asString(params["soil_moisture_pct"]);
  const mag = asString(params["magnitude"]);
  const dist = asString(params["distance_km"]);
  const place = asString(params["place"], "East Godavari");
  const rawRisk = (alert.risk_level || alert.risk || "").toUpperCase();
  const riskLabel = localizeRiskLevel(rawRisk || (alert.severity === "severe" ? "CRITICAL" : alert.severity === "warning" ? "HIGH" : "MODERATE"), t);

  switch (code) {
    case "flood.critical":
      return {
        title: t("alertCode.flood.critical.title", { station }),
        message: t("alertCode.flood.critical.body", { station, level, rain, soil }),
        action: t("alertCode.flood.critical.action"),
        hazardLabel: t("alerts.hazardFlood"),
        riskLabel,
      };
    case "flood.high":
      return {
        title: t("alertCode.flood.high.title", { station }),
        message: t("alertCode.flood.high.body", { station, level, rain, soil }),
        action: t("alertCode.flood.high.action"),
        hazardLabel: t("alerts.hazardFlood"),
        riskLabel,
      };
    case "flood.moderate":
      return {
        title: t("alertCode.flood.moderate.title", { station }),
        message: t("alertCode.flood.moderate.body", { station, level, rain, soil }),
        action: t("alertCode.flood.moderate.action"),
        hazardLabel: t("alerts.hazardFlood"),
        riskLabel,
      };
    case "earthquake.strong":
      return {
        title: t("alertCode.eq.strong.title", { mag, place }),
        message: t("alertCode.eq.strong.body", { mag, dist, place }),
        action: t("alertCode.eq.strong.action"),
        hazardLabel: t("alerts.hazardEarthquake"),
        riskLabel,
      };
    case "earthquake.moderate":
      return {
        title: t("alertCode.eq.moderate.title", { mag, place }),
        message: t("alertCode.eq.moderate.body", { mag, dist, place }),
        action: t("alertCode.eq.moderate.action"),
        hazardLabel: t("alerts.hazardEarthquake"),
        riskLabel,
      };
    case "earthquake.minor":
      return {
        title: t("alertCode.eq.minor.title", { mag, place }),
        message: t("alertCode.eq.minor.body", { mag, dist, place }),
        action: t("alertCode.eq.minor.action"),
        hazardLabel: t("alerts.hazardEarthquake"),
        riskLabel,
      };
    default:
      return {
        title: t("alertCode.flood.advisory.title", { station }),
        message: t("alertCode.flood.advisory.body", { station, level, rain, soil }),
        action: t("alertCode.flood.advisory.action"),
        hazardLabel: t("alerts.hazardFlood"),
        riskLabel,
      };
  }
}
