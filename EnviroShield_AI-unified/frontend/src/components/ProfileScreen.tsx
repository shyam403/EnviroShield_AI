import { useState } from "react";
import { formatAge } from "../lib/local-cache";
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
  role,
  realtimeStatus,
  locationShareEnabled,
  locationShareBusy,
  locationShareMessage,
  onToggleLocationShare,
}: ProfileScreenProps) {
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
    <div className="flex flex-col h-full bg-background text-foreground overflow-y-auto pb-28">
      <div className="px-4 py-6 max-w-2xl mx-auto w-full space-y-6">
        {/* Header */}
        <div>
          <p className="text-xs font-semibold text-safe uppercase tracking-widest">User Settings</p>
          <h1 className="text-2xl font-bold text-foreground tracking-tight mt-1">
            Profile & Preferences
          </h1>
        </div>

        {/* Save feedback toast */}
        {saveToast && (
          <div className="p-3 rounded-xl bg-safe/15 border border-safe/40 text-safe text-xs font-bold text-center animate-in fade-in duration-200">
            ✓ Profile and settings saved successfully!
          </div>
        )}

        {/* User Card */}
        <div className="p-5 rounded-2xl bg-secondary/60 border border-border flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-primary/25 to-primary/10 border border-safe/30 flex items-center justify-center text-2xl">
            👤
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-lg font-bold text-foreground truncate">
              {profile.name.trim() || "EnviroShield User"}
            </h2>
            <p className="text-xs text-muted-foreground truncate">
              {profile.email || "No email on this account"}
            </p>
            <div className="flex items-center gap-2 mt-2">
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-secondary text-foreground/80">
                {profile.bloodGroup ? `Blood: ${profile.bloodGroup}` : "Blood: Not set"}
              </span>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-safe/15 text-safe uppercase">
                {roleLabel(role)}
              </span>
            </div>
          </div>
        </div>

        {/* Personal Details Form */}
        <div className="p-5 rounded-2xl bg-secondary/60 border border-border space-y-4">
          <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
            Personal Information
          </h3>
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1">
                Full Name
              </label>
              <input
                type="text"
                value={profile.name}
                onChange={(e) => onUpdateProfile("name", e.target.value)}
                placeholder="Your full name"
                className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground placeholder-muted-foreground text-sm focus:outline-none focus:border-primary transition"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-muted-foreground mb-1">
                  Email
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
                  Phone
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
                Blood Group
              </label>
              <select
                value={profile.bloodGroup}
                onChange={(e) => onUpdateProfile("bloodGroup", e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground text-sm focus:outline-none focus:border-primary transition"
              >
                <option value="" className="bg-card text-foreground">
                  Select Blood Group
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
        <div className="p-5 rounded-2xl bg-secondary/60 border border-danger/25 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-danger uppercase tracking-wider flex items-center gap-1.5">
              <span>🚨</span> Emergency Contact
            </h3>
            <span className="text-[11px] text-muted-foreground/80">Used in rescue operations</span>
          </div>
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1">
                Contact Name
              </label>
              <input
                type="text"
                value={profile.emergencyName}
                onChange={(e) => onUpdateProfile("emergencyName", e.target.value)}
                placeholder="Guardian or family member"
                className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground placeholder-muted-foreground text-sm focus:outline-none focus:border-danger transition"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1">
                Contact Phone
              </label>
              <input
                type="tel"
                value={profile.emergencyPhone}
                onChange={(e) => onUpdateProfile("emergencyPhone", e.target.value)}
                placeholder="Emergency phone number"
                className="w-full px-3.5 py-2.5 rounded-xl bg-background/60 border border-border text-foreground placeholder-muted-foreground text-sm focus:outline-none focus:border-danger transition"
              />
            </div>
            {profile.emergencyPhone.trim() && (
              <a
                href={`tel:${profile.emergencyPhone.replace(/[^+\d]/g, "")}`}
                className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-danger hover:bg-danger/90 font-bold text-sm text-white transition shadow-lg shadow-red-600/20"
              >
                <span>📞</span> Call {profile.emergencyName.trim() || "Emergency Contact"}
              </a>
            )}
          </div>
        </div>

        {/* Notification Preferences */}
        <div className="p-5 rounded-2xl bg-secondary/60 border border-border space-y-4">
          <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
            Alert Preferences
          </h3>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-foreground">Critical & Severe Alerts</p>
                <p className="text-xs text-muted-foreground">Urgent flood and seismic warnings</p>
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
                <p className="text-sm font-semibold text-foreground">Warning & Advisory Notices</p>
                <p className="text-xs text-muted-foreground">
                  Air quality changes and road closures
                </p>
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
                <p className="text-sm font-semibold text-foreground">Audio Siren / Chime</p>
                <p className="text-xs text-muted-foreground">
                  Audible tone for high hazard situations
                </p>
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
        <div className="p-5 rounded-2xl bg-secondary/60 border border-border space-y-3">
          <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
            Emergency SOS Dispatch
          </h3>
          <button
            type="button"
            onClick={onSendSos}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-danger to-danger/75 text-foreground font-bold text-sm uppercase tracking-wider shadow-lg shadow-red-700/30 hover:brightness-110 active:scale-[0.99] transition"
          >
            📡 Broadcast SOS with Live Coordinates
          </button>
          {sosResult && <p className="text-xs text-warn mt-2">{sosResult}</p>}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <a
              href="sms:1077?body=EnviroShield%20AI%20SOS%20Emergency"
              className="py-2.5 rounded-xl bg-secondary hover:bg-secondary/80 text-center text-xs font-bold text-foreground transition"
            >
              SMS Disaster Helpline 1077
            </a>
            <a
              href="tel:1077"
              className="py-2.5 rounded-xl bg-secondary hover:bg-secondary/80 text-center text-xs font-bold text-foreground transition"
            >
              Call Helpline 1077
            </a>
          </div>
        </div>

        {/* Offline Cache & Cloud Sync Status */}
        <div className="p-5 rounded-2xl bg-secondary/60 border border-border space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-foreground uppercase tracking-wider">
              Offline Cache & Sync
            </h3>
            <span className={online ? "text-safe font-semibold" : "text-warn font-semibold"}>
              {online ? "Online Connected" : "Offline Storage Mode"}
            </span>
          </div>
          <p className="text-muted-foreground leading-relaxed">
            Last dataset sync: <strong>{formatAge(dataset?.syncedAt ?? null)}</strong>. Last sensor
            reading: <strong>{formatAge(dataset?.telemetry?.created_at ?? null)}</strong>. Realtime
            channel: <strong>{realtimeStatus}</strong>. All hazard maps, road networks, and shelters
            remain accessible without an active internet connection.
          </p>
          {syncError && <p className="text-danger">{syncError}</p>}
          <button
            type="button"
            onClick={onSync}
            disabled={!online || syncState === "syncing"}
            className="w-full py-2.5 rounded-xl bg-secondary hover:bg-secondary/80 disabled:opacity-50 text-foreground font-semibold transition"
          >
            {syncState === "syncing" ? "Synchronizing..." : "Sync Latest Hazard Dataset"}
          </button>
        </div>

        {/* Action Buttons */}
        <div className="space-y-2.5 pt-2">
          <button
            type="button"
            onClick={handleSave}
            className="w-full py-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold text-sm transition shadow-lg shadow-emerald-500/20"
          >
            Save Profile & Preferences
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="w-full py-3 rounded-xl bg-danger/10 hover:bg-danger/15 text-danger font-semibold text-sm border border-danger/25 transition"
          >
            Sign Out of EnviroShield
          </button>
        </div>
      </div>
    </div>
  );
}
