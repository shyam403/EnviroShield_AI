import type { AlertTier, CriticalPercentEvaluation } from "./critical-percent";
import { readStoredLanguage, translate } from "./i18n-core";
import { sendPhoneCentreNotification } from "./phone-notifications";

export interface AlertNotificationPreferences {
  enabled: boolean;
  /** Minimum disaster critical percent (30-95) required to trigger popup notifications. */
  thresholdPercent: number;
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  /** Deliver alerts directly to the phone's OS notification centre / system tray. */
  phoneCentreEnabled: boolean;
}

const ALERT_PREFS_KEY = "enviroshield_alert_notifications_v1";

export const DEFAULT_ALERT_PREFERENCES: AlertNotificationPreferences = {
  enabled: true,
  thresholdPercent: 50,
  soundEnabled: true,
  vibrationEnabled: true,
  phoneCentreEnabled: true,
};

export function clampThresholdPercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ALERT_PREFERENCES.thresholdPercent;
  return Math.min(95, Math.max(50, Math.round(value)));
}

export function readAlertPreferences(): AlertNotificationPreferences {
  try {
    const raw = localStorage.getItem(ALERT_PREFS_KEY);
    if (!raw) return { ...DEFAULT_ALERT_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<AlertNotificationPreferences>;
    return {
      enabled:
        typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_ALERT_PREFERENCES.enabled,
      thresholdPercent: clampThresholdPercent(
        typeof parsed.thresholdPercent === "number"
          ? parsed.thresholdPercent
          : DEFAULT_ALERT_PREFERENCES.thresholdPercent,
      ),
      soundEnabled:
        typeof parsed.soundEnabled === "boolean"
          ? parsed.soundEnabled
          : DEFAULT_ALERT_PREFERENCES.soundEnabled,
      vibrationEnabled:
        typeof parsed.vibrationEnabled === "boolean"
          ? parsed.vibrationEnabled
          : DEFAULT_ALERT_PREFERENCES.vibrationEnabled,
      phoneCentreEnabled:
        typeof parsed.phoneCentreEnabled === "boolean"
          ? parsed.phoneCentreEnabled
          : DEFAULT_ALERT_PREFERENCES.phoneCentreEnabled,
    };
  } catch {
    return { ...DEFAULT_ALERT_PREFERENCES };
  }
}

export function writeAlertPreferences(prefs: AlertNotificationPreferences): void {
  try {
    localStorage.setItem(
      ALERT_PREFS_KEY,
      JSON.stringify({
        ...prefs,
        thresholdPercent: clampThresholdPercent(prefs.thresholdPercent),
      }),
    );
  } catch {
    // Private mode / unavailable storage: keep runtime state only.
  }
}

export function playAlertTone(tier: AlertTier): void {
  if (typeof window === "undefined") return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const notes: { freq: number; start: number; duration: number; gain: number }[] =
      tier === "critical"
        ? [
            { freq: 988, start: 0, duration: 0.16, gain: 0.18 },
            { freq: 1175, start: 0.2, duration: 0.16, gain: 0.18 },
            { freq: 988, start: 0.4, duration: 0.22, gain: 0.2 },
          ]
        : tier === "high"
          ? [
              { freq: 880, start: 0, duration: 0.15, gain: 0.14 },
              { freq: 880, start: 0.2, duration: 0.18, gain: 0.14 },
            ]
          : [
              { freq: 587, start: 0, duration: 0.12, gain: 0.1 },
              { freq: 784, start: 0.15, duration: 0.15, gain: 0.1 },
            ];

    const baseTime = ctx.currentTime;
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = tier === "critical" ? "triangle" : "sine";
      osc.frequency.setValueAtTime(note.freq, baseTime + note.start);
      gain.gain.setValueAtTime(0.001, baseTime + note.start);
      gain.gain.exponentialRampToValueAtTime(note.gain, baseTime + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, baseTime + note.start + note.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(baseTime + note.start);
      osc.stop(baseTime + note.start + note.duration + 0.02);
    }

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 900);
  } catch {
    // Autoplay policy or audio device unavailable; silently ignore.
  }
}

export function triggerAlertVibration(tier: AlertTier): void {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  try {
    if (tier === "critical") {
      navigator.vibrate([320, 110, 320, 110, 420]);
    } else if (tier === "high") {
      navigator.vibrate([220, 120, 220]);
    } else if (tier === "warning") {
      navigator.vibrate([160]);
    }
  } catch {
    // Ignore vibration permission or unsupported hardware errors.
  }
}

export function getTierMeta(tier: AlertTier) {
  switch (tier) {
    case "critical":
      return {
        label: "CRITICAL ALERT",
        shortLabel: "Critical",
        icon: "🚨",
        guidance: "Immediate evacuation & safety action recommended.",
      };
    case "high":
      return {
        label: "HIGH ALERT",
        shortLabel: "High",
        icon: "🔴",
        guidance: "High hazard level detected. Prepare to move to a safe zone.",
      };
    case "warning":
      return {
        label: "MEDIUM ALERT",
        shortLabel: "Medium",
        icon: "🟠",
        guidance: "Moderate hazard detected. Monitor conditions closely.",
      };
    default:
      return {
        label: "LOW / SAFE",
        shortLabel: "Low",
        icon: "🟢",
        guidance: "Conditions are normal and below alert thresholds.",
      };
  }
}

export function dispatchCriticalNotification(
  evaluation: CriticalPercentEvaluation,
  prefs: AlertNotificationPreferences,
  actions?: {
    onOpenAlerts?: () => void;
    onOpenMap?: () => void;
    isTest?: boolean;
  },
): void {
  if (evaluation.tier === "normal") {
    return;
  }

  const effectiveTier: Exclude<AlertTier, "normal"> = evaluation.tier;
  const lang = readStoredLanguage();
  const meta = getTierMeta(effectiveTier);
  const localizedLabel = translate(lang, `criticalAlert.tier.${effectiveTier}`);
  const localizedGuidance = translate(lang, `criticalAlert.guidance.${effectiveTier}`);
  const dominant = evaluation.dominantSensor ? evaluation.sensors[evaluation.dominantSensor] : null;
  const localizedDominantLabel = dominant
    ? translate(
        lang,
        dominant.sensor === "flood"
          ? "ai.alert.flood"
          : dominant.sensor === "rainfall"
            ? "ai.alert.air"
            : dominant.sensor === "rise_rate"
              ? "ai.alert.riseRate"
              : dominant.sensor === "soil_moisture"
                ? "ai.alert.soilMoisture"
                : "ai.alert.reservoir",
      )
    : null;

  const titlePrefix = actions?.isTest ? "[TEST] " : "";
  const title =
    dominant && localizedDominantLabel
      ? `${titlePrefix}${meta.icon} ${localizedLabel} (${evaluation.overallPercent}%) — ${localizedDominantLabel}`
      : `${titlePrefix}${meta.icon} ${localizedLabel} (${evaluation.overallPercent}%)`;

  const readingDetail =
    dominant && localizedDominantLabel
      ? `${localizedDominantLabel}: ${dominant.valueText}. ${localizedGuidance}`
      : localizedGuidance;

  if (prefs.soundEnabled) {
    playAlertTone(effectiveTier);
  }
  if (prefs.vibrationEnabled) {
    triggerAlertVibration(effectiveTier);
  }
  // Test notifications stay in-app and never create a real OS notification.
  if (prefs.phoneCentreEnabled && actions?.isTest !== true) {
    void sendPhoneCentreNotification(
      {
        title,
        body: readingDetail,
        largeBody: `${readingDetail} ${translate(lang, "notif.thresholdLabel")}: ${prefs.thresholdPercent}%.`,
        summaryText: translate(lang, "criticalAlert.percentLabel", {
          percent: evaluation.overallPercent,
        }),
        tier: effectiveTier,
        targetTab: effectiveTier === "critical" ? "map" : "alerts",
        tag: `enviroshield-${effectiveTier}-${dominant?.sensor ?? "overall"}`,
      },
      { requestIfPrompt: false },
    );
  }
}
