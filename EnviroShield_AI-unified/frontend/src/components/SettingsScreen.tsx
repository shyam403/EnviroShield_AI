import { useState } from "react";
import { sourceKindOf, type RealtimeStatus, type TelemetryPhase } from "../lib/cloud-telemetry";
import { formatLocalizedAge, localizePhaseLabel, localizeSourceKind } from "../lib/i18n-core";
import { useI18n } from "../lib/i18n";
import type { SensorTelemetry } from "../lib/sync";
import { roleLabel } from "../lib/roles";
import type { SensorRegistry } from "../lib/sensor-devices";
import SensorLocationManager from "./SensorLocationManager";
import {
  clampThresholdPercent,
  type AlertNotificationPreferences,
} from "../lib/alert-notifications";
import type { PhoneNotificationPermission } from "../lib/phone-notifications";
import {
  isSpeechSupported,
  readTtsEnabled,
  speakText,
  stopSpeech,
  writeTtsEnabled,
} from "../lib/tts";

interface SettingsScreenProps {
  role: "owner" | "viewer" | null;
  sensorRegistry: SensorRegistry;
  account: { name: string; email: string };
  sensorControlEnabled: boolean;
  onToggleSensorControl: (enabled: boolean) => void;
  onOpenSensorControl: () => void;
  telemetry: SensorTelemetry | null;
  telemetryPhase: TelemetryPhase;
  realtimeStatus: RealtimeStatus;
  alertPrefs: AlertNotificationPreferences;
  onUpdateAlertPrefs: (next: AlertNotificationPreferences) => void;
  onTestAlertNotification: () => void;
  phoneNotifPermission: PhoneNotificationPermission;
  onRequestPhonePermission: () => void;
  onReplayOnboarding: () => void;
}

const PHASE_TONE: Record<TelemetryPhase, string> = {
  live: "text-safe",
  simulation: "text-info",
  stale: "text-warn",
  offline: "text-danger",
  waiting: "text-muted-foreground",
};

export default function SettingsScreen({
  role,
  sensorRegistry,
  account,
  sensorControlEnabled,
  onToggleSensorControl,
  onOpenSensorControl,
  telemetry,
  telemetryPhase,
  realtimeStatus,
  alertPrefs,
  onUpdateAlertPrefs,
  onTestAlertNotification,
  phoneNotifPermission,
  onRequestPhonePermission,
  onReplayOnboarding,
}: SettingsScreenProps) {
  // Developer Options are owner-only. `role` comes from the authenticated
  // profile row, so a viewer cannot enable them by editing local state alone;
  // the RPC behind every write re-checks the role in the database.
  const { language, languageMeta, supportedLanguages, setLanguage, t } = useI18n();
  const isOwner = role === "owner";
  const sourceKind = sourceKindOf(telemetry);
  const [ttsEnabled, setTtsEnabled] = useState(readTtsEnabled);
  const [ttsStatus, setTtsStatus] = useState<string | null>(null);
  const speechSupported = isSpeechSupported();

  const handleToggleTts = () => {
    const next = !ttsEnabled;
    writeTtsEnabled(next);
    setTtsEnabled(next);
    setTtsStatus(null);
  };

  const handleTestVoice = () => {
    if (!speechSupported) {
      setTtsStatus(t("tts.unsupported"));
      return;
    }
    const result = speakText(t("tts.sampleText"), language);
    setTtsStatus(
      result === "no_voice"
        ? t("tts.noVoiceForLang", { language: languageMeta.nativeName })
        : result === "unsupported"
          ? t("tts.unsupported")
          : null,
    );
  };

  return (
    <div className="flex flex-col h-full bg-transparent text-foreground overflow-y-auto pb-28">
      <div className="px-4 py-6 max-w-2xl mx-auto w-full space-y-6">
        <div>
          <p className="text-xs font-semibold text-safe uppercase tracking-widest">
            {t("settings.kicker")}
          </p>
          <h1 className="text-2xl font-bold text-foreground tracking-tight mt-1">
            {t("settings.title")}
          </h1>
          <p className="text-xs text-muted-foreground mt-1">{t("settings.subtitle")}</p>
        </div>

        {/* Account */}
        <div className="glass-card card-expand p-5 rounded-3xl flex items-center gap-4">
          <div className="w-12 h-12 shrink-0 rounded-2xl bg-gradient-to-br from-primary/25 to-primary/10 border border-safe/30 flex items-center justify-center text-xl">
            ⚙️
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-bold text-foreground truncate">
              {account.name.trim() || t("app.fullName")}
            </h2>
            <p className="text-xs text-muted-foreground truncate">
              {account.email || t("profile.noEmail")}
            </p>
          </div>
          <span className="shrink-0 px-2 py-0.5 rounded text-[10px] font-bold bg-safe/15 text-safe uppercase">
            {roleLabel(role)}
          </span>
        </div>

        {/* Language Selection (English, Telugu, Hindi) */}
        <section
          aria-labelledby="settings-language-heading"
          className="glass-card card-expand p-5 rounded-3xl space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="settings-language-heading"
              className="text-sm font-bold text-foreground uppercase tracking-wider"
            >
              🌐 {t("lang.label")}
            </h2>
            <span className="text-[11px] font-semibold text-safe">{languageMeta.nativeName}</span>
          </div>
          <div className="grid grid-cols-1 min-[360px]:grid-cols-3 gap-2">
            {supportedLanguages.map((item) => {
              const active = language === item.code;
              const hint =
                item.code === "en"
                  ? t("lang.en.english")
                  : item.code === "te"
                    ? t("lang.te.english")
                    : t("lang.hi.english");
              return (
                <button
                  key={item.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLanguage(item.code)}
                  className={`btn-press min-h-[50px] rounded-xl border px-3 py-2 text-left ${
                    active
                      ? "glow-btn border-primary bg-primary/15 text-foreground"
                      : "glass-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <span className="block text-sm font-bold">{item.nativeName}</span>
                  <span className="block text-[10px] opacity-80">{hint}</span>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-muted-foreground">{t("lang.savedNote")}</p>
        </section>

        {/* Text-to-Speech (English, Telugu, Hindi) */}
        <section
          aria-labelledby="tts-heading"
          className="glass-card card-expand p-5 rounded-3xl space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id="tts-heading" className="text-sm font-bold text-foreground">
                🔊 {t("tts.title")}
              </h2>
              <p className="mt-1 text-[11px] text-muted-foreground">{t("tts.subtitle")}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={ttsEnabled}
              aria-label={t("tts.enabledLabel")}
              onClick={handleToggleTts}
              className={`btn-press flex h-9 w-12 shrink-0 items-center rounded-full border px-1 ${
                ttsEnabled ? "border-safe/50 bg-safe/25" : "border-border bg-background/60"
              }`}
            >
              <span
                className={`h-6 w-6 rounded-full bg-background shadow-sm transition-transform ${
                  ttsEnabled ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground">{t("tts.enabledDesc")}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!ttsEnabled || !speechSupported}
              onClick={handleTestVoice}
              className="btn-press rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-bold text-primary disabled:opacity-50"
            >
              {t("tts.testVoice")}
            </button>
            <button
              type="button"
              disabled={!speechSupported}
              onClick={() => stopSpeech()}
              className="btn-press rounded-xl border border-border px-3 py-2 text-xs font-bold text-muted-foreground disabled:opacity-50"
            >
              {t("tts.stop")}
            </button>
          </div>
          {ttsStatus && (
            <p role="status" className="text-[11px] text-warn">
              {ttsStatus}
            </p>
          )}
        </section>

        {/* Onboarding replay */}
        <section className="glass-card card-expand p-5 rounded-3xl space-y-2">
          <h2 className="text-sm font-bold text-foreground">{t("onboarding.replayTitle")}</h2>
          <p className="text-[11px] text-muted-foreground">{t("onboarding.replayDesc")}</p>
          <button
            type="button"
            onClick={onReplayOnboarding}
            className="btn-press rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-bold text-primary"
          >
            {t("onboarding.replayButton")}
          </button>
        </section>

        {/* Simulation disclosure: visible to owner and viewer alike. */}
        <div className="glass-card rounded-2xl border-info/25 bg-info/5 p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-info">
            {t("settings.simEnvTitle")}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t("settings.simEnvBody")}
          </p>
        </div>

        {/* Critical Percent Alert Notifications: available to all users. */}
        <section
          aria-labelledby="alert-notifications-heading"
          className="glass-card card-expand rounded-3xl overflow-hidden"
        >
          <div className="flex items-center justify-between gap-2 px-5 pt-5 pb-4 border-b border-border">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-danger/15 text-danger text-base">
                🔔
              </span>
              <div>
                <h2 id="alert-notifications-heading" className="text-sm font-bold text-foreground">
                  {t("notif.title")}
                </h2>
                <p className="text-[11px] text-muted-foreground/90">{t("notif.subtitle")}</p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={alertPrefs.enabled}
              aria-label={t("notif.enableLabel")}
              onClick={() => onUpdateAlertPrefs({ ...alertPrefs, enabled: !alertPrefs.enabled })}
              className={`btn-press flex h-9 w-12 shrink-0 items-center rounded-full border px-1 ${
                alertPrefs.enabled ? "border-safe/50 bg-safe/25" : "border-border bg-background/60"
              }`}
            >
              <span
                className={`flex h-6 w-6 items-center justify-center rounded-full bg-background text-[9px] font-black text-foreground shadow-sm transition-transform ${
                  alertPrefs.enabled ? "translate-x-4" : "translate-x-0"
                }`}
              >
                {alertPrefs.enabled ? t("common.on") : t("common.off")}
              </span>
            </button>
          </div>

          <div className="px-5 py-4 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label
                  htmlFor="critical-threshold-slider"
                  className="font-semibold text-foreground"
                >
                  {t("notif.thresholdLabel")}
                </label>
                <span className="px-2 py-0.5 rounded-full bg-danger/15 text-danger font-black text-xs">
                  ≥ {alertPrefs.thresholdPercent}%
                </span>
              </div>
              <input
                id="critical-threshold-slider"
                type="range"
                min={50}
                max={95}
                step={5}
                disabled={!alertPrefs.enabled}
                value={alertPrefs.thresholdPercent}
                onChange={(e) =>
                  onUpdateAlertPrefs({
                    ...alertPrefs,
                    thresholdPercent: clampThresholdPercent(Number(e.target.value)),
                  })
                }
                className="w-full accent-red-500 cursor-pointer disabled:opacity-50"
              />
              <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                <span>{t("notif.scaleMedium")}</span>
                <span>{t("notif.scaleHigh")}</span>
                <span>{t("notif.scaleCritical")}</span>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {[
                  { label: t("notif.presetMedium"), value: 50 },
                  { label: t("notif.presetHigh"), value: 75 },
                  { label: t("notif.presetCritical"), value: 90 },
                ].map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    disabled={!alertPrefs.enabled}
                    onClick={() =>
                      onUpdateAlertPrefs({ ...alertPrefs, thresholdPercent: preset.value })
                    }
                    className={`btn-press px-2.5 py-1 rounded-lg text-[11px] font-bold border disabled:opacity-50 ${
                      alertPrefs.thresholdPercent === preset.value
                        ? "border-danger bg-danger/15 text-danger"
                        : "border-border bg-background/60 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                disabled={!alertPrefs.enabled}
                onClick={() =>
                  onUpdateAlertPrefs({ ...alertPrefs, soundEnabled: !alertPrefs.soundEnabled })
                }
                className={`btn-press flex items-center justify-between p-3 rounded-xl border text-left disabled:opacity-50 ${
                  alertPrefs.soundEnabled
                    ? "border-safe/40 bg-safe/10"
                    : "border-border bg-background/50"
                }`}
              >
                <div>
                  <p className="text-xs font-bold text-foreground">🔊 {t("notif.sound")}</p>
                  <p className="text-[10px] text-muted-foreground">
                    {alertPrefs.soundEnabled ? t("notif.soundActive") : t("notif.soundMuted")}
                  </p>
                </div>
                <span className="text-[10px] font-black uppercase">
                  {alertPrefs.soundEnabled ? t("common.on") : t("common.off")}
                </span>
              </button>

              <button
                type="button"
                disabled={!alertPrefs.enabled}
                onClick={() =>
                  onUpdateAlertPrefs({
                    ...alertPrefs,
                    vibrationEnabled: !alertPrefs.vibrationEnabled,
                  })
                }
                className={`btn-press flex items-center justify-between p-3 rounded-xl border text-left disabled:opacity-50 ${
                  alertPrefs.vibrationEnabled
                    ? "border-safe/40 bg-safe/10"
                    : "border-border bg-background/50"
                }`}
              >
                <div>
                  <p className="text-xs font-bold text-foreground">📳 {t("notif.vibration")}</p>
                  <p className="text-[10px] text-muted-foreground">
                    {alertPrefs.vibrationEnabled
                      ? t("notif.vibrationActive")
                      : t("notif.vibrationOff")}
                  </p>
                </div>
                <span className="text-[10px] font-black uppercase">
                  {alertPrefs.vibrationEnabled ? t("common.on") : t("common.off")}
                </span>
              </button>
            </div>

            <div className="rounded-xl border border-border bg-background/50 p-3 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-foreground">
                    📲 {t("notif.phoneCentreTitle")}
                  </p>
                  <p className="text-[10px] text-muted-foreground leading-relaxed">
                    {t("notif.phoneCentreDesc")}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={alertPrefs.phoneCentreEnabled}
                  aria-label={t("notif.phoneCentreTitle")}
                  disabled={!alertPrefs.enabled}
                  onClick={() =>
                    onUpdateAlertPrefs({
                      ...alertPrefs,
                      phoneCentreEnabled: !alertPrefs.phoneCentreEnabled,
                    })
                  }
                  className={`btn-press flex h-8 w-11 shrink-0 items-center rounded-full border px-1 disabled:opacity-50 ${
                    alertPrefs.phoneCentreEnabled
                      ? "border-safe/50 bg-safe/25"
                      : "border-border bg-background/60"
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-full bg-background text-[8px] font-black text-foreground shadow-sm transition-transform ${
                      alertPrefs.phoneCentreEnabled ? "translate-x-4" : "translate-x-0"
                    }`}
                  >
                    {alertPrefs.phoneCentreEnabled ? t("common.on") : t("common.off")}
                  </span>
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/60 text-[10px]">
                <span
                  className={`font-bold ${
                    phoneNotifPermission === "granted"
                      ? "text-safe"
                      : phoneNotifPermission === "denied"
                        ? "text-danger"
                        : "text-warn"
                  }`}
                >
                  {phoneNotifPermission === "granted"
                    ? t("notif.permGranted")
                    : phoneNotifPermission === "denied"
                      ? t("notif.permDenied")
                      : phoneNotifPermission === "unsupported"
                        ? t("notif.permUnsupported")
                        : t("notif.permPrompt")}
                </span>
                {phoneNotifPermission === "prompt" && (
                  <button
                    type="button"
                    onClick={onRequestPhonePermission}
                    className="btn-press shrink-0 px-2 py-0.5 rounded bg-safe/15 text-safe font-bold hover:bg-safe/25"
                  >
                    {t("notif.allow")}
                  </button>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={!alertPrefs.enabled}
              onClick={onTestAlertNotification}
              className="btn-press glow-btn-danger w-full py-2.5 rounded-xl border border-danger/40 bg-danger/15 hover:bg-danger/20 text-danger text-xs font-bold uppercase tracking-wider disabled:opacity-50"
            >
              {t("notif.sendTest")}
            </button>
          </div>
        </section>

        {/* Developer Options: rendered only for the owner account. */}
        {isOwner && (
          <section
            aria-labelledby="developer-options-heading"
            className="glass-card card-expand rounded-3xl border-info/25 overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 px-5 pt-5 pb-4 border-b border-border">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-info/15 text-info text-base">
                  🛠️
                </span>
                <div>
                  <h2 id="developer-options-heading" className="text-sm font-bold text-foreground">
                    {t("settings.devOptions")}
                  </h2>
                  <p className="text-[11px] text-muted-foreground/90">
                    {t("settings.devOptionsDesc")}
                  </p>
                </div>
              </div>
              <span className="shrink-0 px-2 py-0.5 rounded-full border border-info/30 bg-info/10 text-[10px] font-black uppercase tracking-wider text-info">
                Admin
              </span>
            </div>

            <div className="px-5 py-4 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground">
                    {t("settings.sensorControl")}
                  </p>
                  <p className="text-xs text-muted-foreground leading-relaxed mt-0.5">
                    {t("settings.sensorControlDesc")}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={sensorControlEnabled}
                  aria-label={t("settings.sensorControl")}
                  onClick={() => onToggleSensorControl(!sensorControlEnabled)}
                  className={`btn-press mt-0.5 flex h-11 w-14 shrink-0 items-center rounded-full border px-1 ${
                    sensorControlEnabled
                      ? "border-info/50 bg-info/30"
                      : "border-border bg-background/60"
                  }`}
                >
                  <span
                    className={`flex h-8 w-8 items-center justify-center rounded-full bg-background text-[10px] font-black text-foreground shadow-sm transition-transform ${
                      sensorControlEnabled ? "translate-x-6" : "translate-x-0"
                    }`}
                  >
                    {sensorControlEnabled ? t("common.on") : t("common.off")}
                  </span>
                </button>
              </div>

              <div
                className={`rounded-xl border p-3 space-y-1 ${
                  sensorControlEnabled
                    ? "border-info/25 bg-info/5"
                    : "border-border bg-secondary/40"
                }`}
              >
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {sensorControlEnabled
                    ? t("settings.sensorControlOnNote")
                    : t("settings.sensorControlOffNote")}
                </p>
                {sensorControlEnabled && (
                  <button
                    type="button"
                    onClick={onOpenSensorControl}
                    className="btn-press text-[11px] font-bold text-info hover:text-info"
                  >
                    {t("settings.openSensorControl")}
                  </button>
                )}
              </div>

              <div className="border-t border-border pt-4">
                <SensorLocationManager role={role} registry={sensorRegistry} />
              </div>

              <dl className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-xl bg-secondary/40 border border-border px-3 py-2">
                  <dt className="text-muted-foreground/80">{t("settings.telemetry")}</dt>
                  <dd className={`font-semibold mt-0.5 ${PHASE_TONE[telemetryPhase]}`}>
                    {localizePhaseLabel(telemetryPhase, t)}
                  </dd>
                </div>
                <div className="rounded-xl bg-secondary/40 border border-border px-3 py-2">
                  <dt className="text-muted-foreground/80">{t("settings.realtimeChannel")}</dt>
                  <dd className="font-semibold mt-0.5 text-foreground/80 capitalize">
                    {realtimeStatus}
                  </dd>
                </div>
                <div className="rounded-xl bg-secondary/40 border border-border px-3 py-2">
                  <dt className="text-muted-foreground/80">{t("settings.latestSource")}</dt>
                  <dd className="font-semibold mt-0.5 text-foreground/80">
                    {telemetry ? localizeSourceKind(sourceKind, t) : t("common.noDataCaps")}
                  </dd>
                </div>
                <div className="rounded-xl bg-secondary/40 border border-border px-3 py-2">
                  <dt className="text-muted-foreground/80">{t("settings.lastCloudUpdate")}</dt>
                  <dd className="font-semibold mt-0.5 text-foreground/80">
                    {formatLocalizedAge(telemetry?.created_at ?? null, t)}
                  </dd>
                </div>
              </dl>

              <p className="text-[10px] text-muted-foreground/70 leading-relaxed">
                {t("settings.displayOnlyNote")}
              </p>
            </div>
          </section>
        )}

        {/* Data & account behaviour */}
        <div className="glass-card p-5 rounded-3xl space-y-2">
          <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">
            {t("settings.dataAccount")}
          </h2>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {t("settings.dataAccountBody")}
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {isOwner ? t("settings.dataAccountOwner") : t("settings.dataAccountViewer")}
          </p>
        </div>

        <p className="text-center text-[10px] text-muted-foreground/60 uppercase tracking-widest pb-2">
          {t("app.tagline")}
        </p>
      </div>
    </div>
  );
}
