import { en, type TranslationKey } from "./translations/en.ts";
import { hi } from "./translations/hi.ts";
import { te } from "./translations/te.ts";

export type SupportedLanguage = "en" | "te" | "hi";

export const DEFAULT_LANGUAGE: SupportedLanguage = "en";
export const LANGUAGE_STORAGE_KEY = "enviroshield_language";

export interface LanguageMetadata {
  code: SupportedLanguage;
  bcp47: string;
  nativeName: string;
  englishName: string;
  shortCode: string;
}

export const SUPPORTED_LANGUAGES: readonly LanguageMetadata[] = [
  {
    code: "en",
    bcp47: "en-IN",
    nativeName: "English",
    englishName: "English",
    shortCode: "EN",
  },
  {
    code: "te",
    bcp47: "te-IN",
    nativeName: "తెలుగు",
    englishName: "Telugu",
    shortCode: "తె",
  },
  {
    code: "hi",
    bcp47: "hi-IN",
    nativeName: "हिन्दी",
    englishName: "Hindi",
    shortCode: "हि",
  },
] as const;

export const TRANSLATIONS: Record<SupportedLanguage, Record<TranslationKey, string>> = {
  en,
  te,
  hi,
};

export type TranslationParams = Record<string, string | number>;

export function isSupportedLanguage(value: unknown): value is SupportedLanguage {
  return value === "en" || value === "te" || value === "hi";
}

export function getLanguageMetadata(language: SupportedLanguage): LanguageMetadata {
  switch (language) {
    case "te":
      return SUPPORTED_LANGUAGES[1]!;
    case "hi":
      return SUPPORTED_LANGUAGES[2]!;
    default:
      return SUPPORTED_LANGUAGES[0]!;
  }
}

export function readStoredLanguage(): SupportedLanguage {
  if (typeof window === "undefined") return DEFAULT_LANGUAGE;
  try {
    const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (isSupportedLanguage(stored)) return stored;
  } catch {
    // localStorage can be unavailable in private/embedded contexts.
  }
  return DEFAULT_LANGUAGE;
}

export function writeStoredLanguage(language: SupportedLanguage): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Persistence is best-effort; in-memory language still applies.
  }
}

export function applyDocumentLanguage(language: SupportedLanguage): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.lang = language;
  root.dataset["lang"] = language;
}

function formatTemplate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_match, token: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, token)) {
      return `{{${token}}}`;
    }
    const value = params[token];
    return value === undefined ? `{{${token}}}` : String(value);
  });
}

/**
 * Resolves a translation key for `language`, falling back to English if a
 * translation entry is missing or blank, and interpolating `{{param}}` tokens.
 */
export function translate(
  language: SupportedLanguage,
  key: TranslationKey,
  params?: TranslationParams,
): string {
  const dict = TRANSLATIONS[language];
  const candidate = dict[key];
  const template =
    typeof candidate === "string" && candidate.trim().length > 0 ? candidate : en[key];
  return formatTemplate(template, params);
}

/** Runs before first paint in the document head; dependency-free and tiny. */
export const LANGUAGE_INIT_SCRIPT = `(function(){try{var k=${JSON.stringify(LANGUAGE_STORAGE_KEY)};var l=localStorage.getItem(k);if(l!=="en"&&l!=="te"&&l!=="hi"){l="${DEFAULT_LANGUAGE}";}var e=document.documentElement;e.lang=l;e.dataset.lang=l;}catch(e){}})();`;

export type Translator = (key: TranslationKey, params?: TranslationParams) => string;

export function formatLocalizedAge(iso: string | null, t: Translator): string {
  if (!iso) return t("time.never");
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return t("time.unknown");
  const mins = Math.round(ms / 60000);
  if (mins < 1) return t("time.justNow");
  if (mins < 60) return t("time.minAgo", { count: mins });
  const hours = Math.round(mins / 60);
  if (hours < 24) return t("time.hoursAgo", { count: hours });
  return t("time.daysAgo", { count: Math.round(hours / 24) });
}

export function localizeRiskLevel(level: string | null | undefined, t: Translator): string {
  switch ((level ?? "").toUpperCase()) {
    case "NORMAL":
      return t("risk.NORMAL");
    case "SAFE":
      return t("risk.SAFE");
    case "LOW":
      return t("risk.LOW");
    case "MODERATE":
      return t("risk.MODERATE");
    case "MEDIUM":
      return t("risk.MEDIUM");
    case "HIGH":
      return t("risk.HIGH");
    case "CRITICAL":
      return t("risk.CRITICAL");
    default:
      return level ?? t("common.noData");
  }
}

export function localizePlaceKind(kind: string, t: Translator): string {
  switch (kind) {
    case "shelter":
      return t("place.shelter");
    case "hospital":
      return t("place.hospital");
    case "police":
      return t("place.police");
    case "relief":
      return t("place.relief");
    case "safe_zone":
      return t("place.safe_zone");
    case "school":
      return t("place.school");
    case "government":
      return t("place.government");
    case "landmark":
      return t("place.landmark");
    default:
      return kind.replace("_", " ");
  }
}

export function localizePhaseLabel(phase: string, t: Translator): string {
  switch (phase) {
    case "live":
      return t("phase.live");
    case "simulation":
      return t("phase.simulation");
    case "stale":
      return t("phase.stale");
    case "offline":
      return t("phase.offline");
    default:
      return t("phase.waiting");
  }
}

export function localizePhaseShort(
  phase: string,
  source: string | null | undefined,
  t: Translator,
): string {
  if (phase === "simulation") {
    if (source === "cloud-simulation") return t("phase.short.cloudSim");
    if (source === "renode-simulation" || source === "renode") return t("phase.short.renodeSim");
    return t("phase.short.sim");
  }
  switch (phase) {
    case "live":
      return t("phase.short.live");
    case "stale":
      return t("phase.short.stale");
    case "offline":
      return t("phase.short.offline");
    default:
      return t("phase.short.waiting");
  }
}

export function localizeSourceKind(source: string | null | undefined, t: Translator): string {
  switch (source) {
    case "cloud-simulation":
      return t("source.cloudSimulation");
    case "renode-simulation":
    case "renode":
      return t("source.renodeSimulation");
    case "physical":
    case "device":
      return t("source.physical");
    default:
      return t("source.unknown");
  }
}

export function localizeTelemetryAlert(
  alert: { sensor: string; risk: string; type: string; message: string },
  t: Translator,
): { title: string; message: string } {
  const risk = alert.risk.toUpperCase();
  switch (alert.sensor) {
    case "river_water_level_m":
    case "water_distance_cm":
      return {
        title: t("ai.alert.flood"),
        message:
          risk === "CRITICAL"
            ? t("ai.alert.floodCritical")
            : risk === "HIGH"
              ? t("ai.alert.floodHigh")
              : t("ai.alert.floodMedium"),
      };
    case "rainfall_intensity_mm_h":
    case "air_quality":
      return {
        title: t("ai.alert.air"),
        message:
          risk === "HIGH" || risk === "CRITICAL" ? t("ai.alert.airHigh") : t("ai.alert.airMedium"),
      };
    case "water_level_rise_rate_m_h":
      return { title: t("ai.alert.riseRate"), message: alert.message };
    case "soil_moisture_pct":
      return { title: t("ai.alert.soilMoisture"), message: alert.message };
    case "reservoir_level_m":
      return { title: t("ai.alert.reservoir"), message: alert.message };
    case "water_quality":
      return {
        title: t("ai.alert.water"),
        message:
          risk === "HIGH" || risk === "CRITICAL"
            ? t("ai.alert.waterHigh")
            : t("ai.alert.waterMedium"),
      };
    case "earthquake_level":
      return {
        title: t("ai.alert.earthquake"),
        message:
          risk === "HIGH" || risk === "CRITICAL"
            ? t("ai.alert.quakeHigh")
            : t("ai.alert.quakeMedium"),
      };
    default:
      return { title: alert.type, message: alert.message };
  }
}

export function localizeAiAction(action: string, t: Translator): string {
  switch (action) {
    case "Set your position manually on the stored map":
      return t("ai.action.setPosition");
    case "Do not use long-distance offline routing from this GPS position":
      return t("ai.action.noLongDistance");
    case "Select a valid position on the stored map before routing":
      return t("ai.action.selectValidPosition");
    case "Move away from the high-risk zone toward safer or elevated ground":
      return t("ai.action.moveAwayRed");
    case "Prefer a safer route and avoid low-lying or blocked sections":
      return t("ai.action.preferSaferRoute");
    case "Use the safer alternative route if one is available":
      return t("ai.action.useAlternateRoute");
    default: {
      const match = /^Consider (.+) as the next safe destination$/.exec(action);
      if (match && match[1]) {
        return t("ai.action.considerSafeZone", { name: match[1] });
      }
      return action;
    }
  }
}
