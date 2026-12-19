import { useState } from "react";
import { formatLocalizedAge } from "../lib/i18n-core";
import { useI18n } from "../lib/i18n";
import { roleLabel } from "../lib/roles";
import type { SyncedDataset } from "../lib/sync";

interface ProfileScreenProps {
  profile: {
    name: string;
    email: string;
    phone: string;
    bloodGroup: string;
    emergencyName: string;
    emergencyPhone: string;
  };
  onUpdateProfile: (field: string, value: string) => void;
  onSaveProfile: () => void;
  onLogout: () => void;
  online: boolean;
  syncState: "idle" | "syncing" | "error";
  syncError: string | null;
  dataset: SyncedDataset | null;
  onSync: () => void;
  onSendSos: () => void;
  sosResult: string | null;
  sosPeriodicActive: boolean;
  onStopPeriodicSos: () => void;
  role: "owner" | "viewer" | null;
  realtimeStatus: "connecting" | "subscribed" | "disconnected";
  locationShareEnabled: boolean;
  locationShareBusy: boolean;
  locationShareMessage: string | null;
  onToggleLocationShare: (enabled: boolean) => void;
}

export default function ProfileScreen({
  profile,
  onUpdateProfile,
  onSaveProfile,
  onLogout,
  online,
  syncState,
  syncError,
  dataset,
  onSync,
  onSendSos,
  sosResult,
  sosPeriodicActive,
  onStopPeriodicSos,
  role,
  realtimeStatus,
  locationShareEnabled,
  locationShareBusy,
  locationShareMessage,
  onToggleLocationShare,
}: ProfileScreenProps) {
  const { t } = useI18n();
  const [saveToast, setSaveToast] = useState(false);
  const [notifications, setNotifications] = useState({
    critical: true,
    warnings: true,
    browserPush: true,
    sound: true,
  });

  const handleSave = () => {
    onSaveProfile();
    setSaveToast(true);
    setTimeout(() => setSaveToast(false), 2500);
  };

  const toggleNotification = (key: keyof typeof notifications) => {
    setNotifications((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem("enviroshield_notification_prefs", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  return (
    <div className="flex flex-col h-full bg-transparent text-foreground overflow-y-auto pb-28">
      <div className="px-4 py-6 max-w-2xl mx-auto w-full space-y-6">
        {/* Header */}
        <div>
          <p className="text-xs font-semibold text-safe uppercase tracking-widest">
            {t("profile.kicker")}
          </p>
          <h1 className="text-2xl font-bold text-foreground tracking-tight mt-1">
            {t("profile.title")}
          </h1>
        </div>

        {/* Save feedback toast */}
        {saveToast && (
          <div className="p-3 rounded-xl bg-safe/15 border border-safe/40 text-safe text-xs font-bold text-center animate-in fade-in duration-200">
            {t("profile.savedToast")}
          </div>
        )}

        {/* User Card */}
        <div className="glass-card card-expand p-5 rounded-3xl flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-primary/25 to-primary/10 border border-safe/30 flex items-center justify-center text-2xl">
            👤
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-lg font-bold text-foreground truncate">
              {profile.name.trim() || "EnviroShield User"}
            </h2>
            <p className="text-xs text-muted-foreground truncate">
              {profile.email || t("profile.noEmail")}
            </p>
            <div className="flex items-center gap-2 mt-2">
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-secondary text-foreground/80">
                {profile.bloodGroup
                  ? t("profile.blood", { group: profile.bloodGroup })
                  : t("profile.bloodNotSet")}
              </span>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-safe/15 text-safe uppercase">
                {roleLabel(role)}
              </span>
            </div>
          </div>
        </div>

        {/* Personal Details Form */}
        <div className="glass-card p-5 rounded-3xl space-y-4">
          <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
            {t("profile.personalInfo")}
          </h3>
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1">
                {t("profile.fullName")}
              </label>
              <input
                type="text"
                value={profile.name}
                onChange={(e) => onUpdateProfile("name", e.target.value)}
                placeholder={t("profile.fullNamePlaceholder")}
                className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground placeholder-muted-foreground text-sm focus:outline-none focus:border-primary transition"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-muted-foreground mb-1">
                  {t("profile.email")}
                </label>
                <input
                  type="email"
                  value={profile.email}
                  readOnly
                  title="Sign-in email cannot be changed here"
                  placeholder="name@example.com"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground placeholder-muted-foreground text-sm opacity-70 cursor-not-allowed focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-muted-foreground mb-1">
                  {t("profile.phone")}
                </label>
                <input
                  type="tel"
                  value={profile.phone}
                  onChange={(e) => onUpdateProfile("phone", e.target.value)}
                  placeholder="+1 (555) 000-0000"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground placeholder-muted-foreground text-sm focus:outline-none focus:border-primary transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1">
                {t("profile.bloodGroup")}
              </label>
              <select
                value={profile.bloodGroup}
                onChange={(e) => onUpdateProfile("bloodGroup", e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground text-sm focus:outline-none focus:border-primary transition"
              >
                <option value="" className="bg-card text-foreground">
                  {t("profile.selectBloodGroup")}
                </option>
                <option value="A+" className="bg-card text-foreground">
                  A+
                </option>
                <option value="A-" className="bg-card text-foreground">
                  A-
                </option>
                <option value="B+" className="bg-card text-foreground">
                  B+
                </option>
                <option value="B-" className="bg-card text-foreground">
                  B-
                </option>
                <option value="AB+" className="bg-card text-foreground">
                  AB+
                </option>
                <option value="AB-" className="bg-card text-foreground">
                  AB-
                </option>
                <option value="O+" className="bg-card text-foreground">
                  O+
                </option>
                <option value="O-" className="bg-card text-foreground">
                  O-
                </option>
              </select>
            </div>
          </div>
        </div>

        {/* Emergency Contact */}
        <div className="glass-card p-5 rounded-3xl border-danger/25 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-danger uppercase tracking-wider flex items-center gap-1.5">
              <span>🚨</span> {t("profile.emergencyContact")}
            </h3>
            <span className="text-[11px] text-muted-foreground/80">{t("profile.rescueNote")}</span>
          </div>
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1">
                {t("profile.contactName")}
              </label>
              <input
                type="text"
                value={profile.emergencyName}
                onChange={(e) => onUpdateProfile("emergencyName", e.target.value)}
                placeholder={t("profile.contactNamePlaceholder")}
                className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground placeholder-muted-foreground text-sm focus:outline-none focus:border-danger transition"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1">
                {t("profile.contactPhone")}
              </label>
              <input
                type="tel"
                value={profile.emergencyPhone}
                onChange={(e) => onUpdateProfile("emergencyPhone", e.target.value)}
                placeholder={t("profile.contactPhonePlaceholder")}
                className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground placeholder-muted-foreground text-sm focus:outline-none focus:border-danger transition"
              />
            </div>
            {profile.emergencyPhone.trim() && (
              <a
                href={`tel:${profile.emergencyPhone.replace(/[^+\d]/g, "")}`}
                className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-danger hover:bg-danger/90 font-bold text-sm text-white transition shadow-lg shadow-red-600/20"
              >
                <span>📞</span>{" "}
                {t("profile.callContact", {
                  name: profile.emergencyName.trim() || t("profile.defaultContactName"),
                })}
              </a>
            )}
          </div>
        </div>

        {/* Notification Preferences */}
        <div className="glass-card p-5 rounded-3xl space-y-4">
          <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
            {t("profile.alertPreferences")}
          </h3>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-foreground">{t("profile.prefCritical")}</p>
                <p className="text-xs text-muted-foreground">{t("profile.prefCriticalDesc")}</p>
              </div>
              <button
                type="button"
                onClick={() => toggleNotification("critical")}
                className={`w-12 h-6 rounded-full transition-colors relative ${
                  notifications.critical ? "bg-primary" : "bg-muted"
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-card transition-transform ${
                    notifications.critical ? "translate-x-7" : "translate-x-1"
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-border">
              <div>
                <p className="text-sm font-semibold text-foreground">{t("profile.prefWarnings")}</p>
                <p className="text-xs text-muted-foreground">{t("profile.prefWarningsDesc")}</p>
              </div>
              <button
                type="button"
                onClick={() => toggleNotification("warnings")}
                className={`w-12 h-6 rounded-full transition-colors relative ${
                  notifications.warnings ? "bg-primary" : "bg-muted"
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-card transition-transform ${
                    notifications.warnings ? "translate-x-7" : "translate-x-1"
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-border">
              <div>
                <p className="text-sm font-semibold text-foreground">{t("profile.prefSound")}</p>
                <p className="text-xs text-muted-foreground">{t("profile.prefSoundDesc")}</p>
              </div>
              <button
                type="button"
                onClick={() => toggleNotification("sound")}
                className={`w-12 h-6 rounded-full transition-colors relative ${
                  notifications.sound ? "bg-primary" : "bg-muted"
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-card transition-transform ${
                    notifications.sound ? "translate-x-7" : "translate-x-1"
                  }`}
                />
              </button>
            </div>
          </div>
        </div>

        {/* Location Privacy & Sharing (R4) */}
        <div className="p-5 rounded-2xl bg-secondary/60 border border-border space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
                Location Privacy & Sharing
              </h3>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                Your device location stays on this device unless you choose to share it. Sharing
                saves your current location in your protected account record, readable only by you.
                Exact coordinates are never written to audit logs or public APIs.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={locationShareEnabled}
              aria-label="Share my location"
              disabled={locationShareBusy}
              onClick={() => onToggleLocationShare(!locationShareEnabled)}
              className={`mt-0.5 flex h-11 w-14 shrink-0 items-center rounded-full border px-1 transition-colors disabled:opacity-50 ${
                locationShareEnabled
                  ? "border-safe/50 bg-safe/30"
                  : "border-border bg-background/60"
              }`}
            >
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-full bg-background text-[10px] font-black text-foreground shadow-sm transition-transform ${
                  locationShareEnabled ? "translate-x-6" : "translate-x-0"
                }`}
              >
                {locationShareBusy ? "…" : locationShareEnabled ? "ON" : "OFF"}
              </span>
            </button>
          </div>
          <p
            className={`text-xs font-semibold ${
              locationShareEnabled ? "text-safe" : "text-muted-foreground"
            }`}
          >
            {locationShareEnabled
              ? "Sharing is ON — your current location is saved in your private record."
              : "Sharing is OFF — no live location is sent to the server."}
          </p>
          {locationShareMessage && (
            <p role="status" className="text-xs text-warn leading-relaxed">
              {locationShareMessage}
            </p>
          )}
        </div>

        {/* Emergency SOS Section */}
        <div className="glass-card p-5 rounded-3xl space-y-3">
          <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
            {t("profile.sosDispatch")}
          </h3>
          <button
            type="button"
            onClick={onSendSos}
            className="btn-press glow-btn-danger w-full py-3.5 rounded-xl bg-gradient-to-r from-danger to-danger/80 text-white font-bold text-sm uppercase tracking-wider"
          >
            {t("profile.broadcastSos")}
          </button>
          {sosResult && <p className="text-xs text-warn mt-2">{sosResult}</p>}
          {sosPeriodicActive && (
            <div className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-xs">
              <p className="font-semibold text-danger">{t("profile.sosTrackingActive")}</p>
              <p className="mt-1 text-muted-foreground">
                {t("profile.sosTrackingBackgroundNote")}
              </p>
              <button
                type="button"
                onClick={onStopPeriodicSos}
                className="btn-press mt-2 rounded-lg border border-danger/40 px-3 py-1.5 text-[11px] font-bold text-danger"
              >
                {t("profile.sosStopTracking")}
              </button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <a
              href="sms:1077?body=EnviroShield%20AI%20SOS%20Emergency"
              className="py-2.5 rounded-xl bg-secondary hover:bg-secondary/80 text-center text-xs font-bold text-foreground transition"
            >
              {t("profile.smsHelpline")}
            </a>
            <a
              href="tel:1077"
              className="py-2.5 rounded-xl bg-secondary hover:bg-secondary/80 text-center text-xs font-bold text-foreground transition"
            >
              {t("profile.callHelpline")}
            </a>
          </div>
        </div>

        {/* Offline Cache & Cloud Sync Status */}
        <div className="glass-card p-5 rounded-3xl space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-foreground uppercase tracking-wider">
              {t("profile.cacheSync")}
            </h3>
            <span className={online ? "text-safe font-semibold" : "text-warn font-semibold"}>
              {online ? t("profile.onlineConnected") : t("profile.offlineMode")}
            </span>
          </div>
          {syncState === "syncing" && (
            <div className="subtle-loader-track h-1 w-full">
              <div className="subtle-loader-bar" />
            </div>
          )}
          <p className="text-muted-foreground leading-relaxed">
            {t("profile.cacheSyncSummary", {
              datasetAge: formatLocalizedAge(dataset?.syncedAt ?? null, t),
              sensorAge: formatLocalizedAge(dataset?.telemetry?.created_at ?? null, t),
              realtime: realtimeStatus,
            })}
          </p>
          {syncError && <p className="text-danger">{syncError}</p>}
          <button
            type="button"
            onClick={onSync}
            disabled={!online || syncState === "syncing"}
            className="btn-press glass-card w-full py-2.5 rounded-xl disabled:opacity-50 text-foreground font-semibold"
          >
            {syncState === "syncing" ? t("profile.syncing") : t("profile.syncNow")}
          </button>
        </div>

        {/* Action Buttons */}
        <div className="space-y-2.5 pt-2">
          <button
            type="button"
            onClick={handleSave}
            className="btn-press glow-btn w-full py-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold text-sm"
          >
            {t("profile.saveButton")}
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="btn-press w-full py-3 rounded-xl bg-danger/10 hover:bg-danger/15 text-danger font-semibold text-sm border border-danger/25"
          >
            {t("profile.signOut")}
          </button>
        </div>
      </div>
    </div>
  );
}
