import type { RiskLevel, RiskThresholds } from "@/lib/risk-prediction";

export interface RiskTone {
  label: string;
  card: string;
  badge: string;
  bar: string;
  text: string;
  dot: string;
  border: string;
  hex: string;
  softHex: string;
}

export function riskTone(level: RiskLevel | null | undefined): RiskTone {
  switch (level) {
    case "Critical":
      return {
        label: "Critical",
        card: "border-danger/60 bg-danger/15",
        badge: "border-danger/50 bg-danger/20 text-danger",
        bar: "bg-danger",
        text: "text-danger",
        dot: "bg-danger",
        border: "border-danger/50",
        hex: "#d6453d",
        softHex: "#f7d9d6",
      };
    case "High":
      return {
        label: "High",
        card: "border-orange-500/50 bg-orange-500/10",
        badge: "border-orange-500/45 bg-orange-500/15 text-orange-500",
        bar: "bg-orange-500",
        text: "text-orange-500",
        dot: "bg-orange-500",
        border: "border-orange-500/45",
        hex: "#ea7a2b",
        softHex: "#fbe3d1",
      };
    case "Moderate":
      return {
        label: "Moderate",
        card: "border-warn/50 bg-warn/10",
        badge: "border-warn/40 bg-warn/15 text-warn",
        bar: "bg-warn",
        text: "text-warn",
        dot: "bg-warn",
        border: "border-warn/40",
        hex: "#c7921e",
        softHex: "#f6ebca",
      };
    default:
      return {
        label: "Low",
        card: "border-safe/40 bg-safe/10",
        badge: "border-safe/35 bg-safe/15 text-safe",
        bar: "bg-safe",
        text: "text-safe",
        dot: "bg-safe",
        border: "border-safe/35",
        hex: "#2f9d75",
        softHex: "#d9f0e8",
      };
  }
}

export function pct(value: number | null | undefined, digits = 1): string {
  if (value == null || Number.isNaN(value)) return "Not available";
  return `${(value * 100).toFixed(digits)}%`;
}

export function formatNumber(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "0";
  return value.toLocaleString("en-IN", { maximumFractionDigits: digits });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "Not available";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatAgeSeconds(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "freshness unknown";
  if (seconds < 60) return `${Math.round(seconds)} s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} d ago`;
}

export function thresholdLabels(thresholds: RiskThresholds | undefined): {
  low: string;
  moderate: string;
  high: string;
  critical: string;
} {
  const lowBelow = thresholds?.low_below ?? 0.5;
  const highFrom = thresholds?.high_from ?? 0.65;
  const criticalFrom = thresholds?.critical_from ?? 0.85;
  return {
    low: `Low (<${Math.round(lowBelow * 100)}%)`,
    moderate: `Moderate (${Math.round(lowBelow * 100)}–${Math.round(highFrom * 100)}%)`,
    high: `High (${Math.round(highFrom * 100)}–${Math.round(criticalFrom * 100)}%)`,
    critical: `Critical (≥${Math.round(criticalFrom * 100)}%)`,
  };
}

export function eventShortName(eventId: string): string {
  const parts = eventId.replace("EAST_GODAVARI_", "").split("_");
  if (parts.length < 2) return eventId;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[Number(parts[1]) - 1] ?? parts[1];
  return `${month} ${parts[0]}`;
}

export function facilityGlyph(kind: string): string {
  switch (kind) {
    case "hospital":
    case "clinic":
      return "H";
    case "school":
      return "S";
    case "community_centre":
      return "C";
    case "shelter":
      return "⛨";
    case "police":
      return "P";
    case "fire_station":
      return "F";
    default:
      return "•";
  }
}

export function facilityLabel(kind: string): string {
  return kind.replaceAll("_", " ").replace(/\b\w/g, (char) => char.toUpperCase());
}
