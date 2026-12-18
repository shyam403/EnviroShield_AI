import { formatAge } from "../lib/local-cache";
import {
  SOURCE_KIND_LABEL,
  TELEMETRY_PHASE_LABEL,
  sourceKindOf,
  type RealtimeStatus,
  type TelemetryPhase,
} from "../lib/cloud-telemetry";
import type { SensorTelemetry } from "../lib/sync";
import { roleLabel } from "../lib/roles";
import type { SensorRegistry } from "../lib/sensor-devices";
import SensorLocationManager from "./SensorLocationManager";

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
}: SettingsScreenProps) {
  // Developer Options are Admin-only (database role owner). `role` comes from
  // the authenticated profile row, so a Citizen cannot enable them by editing
  // local state alone; the RPC behind every write re-checks the role in the database.
  const isOwner = role === "owner";
  const sourceKind = sourceKindOf(telemetry);

  return (
    <div className="flex flex-col h-full bg-background text-foreground overflow-y-auto pb-28">
      <div className="px-4 py-6 max-w-2xl mx-auto w-full space-y-6">
        <div>
          <p className="text-xs font-semibold text-safe uppercase tracking-widest">Configuration</p>
          <h1 className="text-2xl font-bold text-foreground tracking-tight mt-1">Settings</h1>
          <p className="text-xs text-muted-foreground mt-1">
            Account, simulation controls and app behaviour.
          </p>
        </div>

        {/* Account */}
        <div className="p-5 rounded-2xl bg-secondary/60 border border-border flex items-center gap-4">
          <div className="w-12 h-12 shrink-0 rounded-2xl bg-gradient-to-br from-primary/25 to-primary/10 border border-safe/30 flex items-center justify-center text-xl">
            ⚙️
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-bold text-foreground truncate">
              {account.name.trim() || "EnviroShield User"}
            </h2>
            <p className="text-xs text-muted-foreground truncate">
              {account.email || "No email on this account"}
            </p>
          </div>
          <span className="shrink-0 px-2 py-0.5 rounded text-[10px] font-bold bg-safe/15 text-safe uppercase">
            {roleLabel(role)}
          </span>
        </div>

        {/* Simulation disclosure: visible to owner and viewer alike. */}
        <div className="rounded-2xl border border-info/25 bg-info/5 p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-info">
            Simulation environment
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            EnviroShield currently has no physical sensors installed. Every reading comes from the
            Renode simulation or the owner Cloud Simulation, and every registered sensor is a{" "}
            <strong className="text-info">SIMULATED DEVICE</strong> at a{" "}
            <strong className="text-warn">DEMO / SIMULATION LOCATION</strong>. No marker represents
            installed hardware.
          </p>
        </div>

        {/* Developer Options: rendered only for the owner account. */}
        {isOwner && (
          <section
            aria-labelledby="developer-options-heading"
            className="rounded-2xl bg-secondary/60 border border-info/20 overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 px-5 pt-5 pb-4 border-b border-border">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-info/15 text-info text-base">
                  🛠️
                </span>
                <div>
                  <h2 id="developer-options-heading" className="text-sm font-bold text-foreground">
                    Developer Options
                  </h2>
                  <p className="text-[11px] text-muted-foreground/90">
                    Admin-only simulation tooling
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
                  <p className="text-sm font-semibold text-foreground">Sensor Control</p>
                  <p className="text-xs text-muted-foreground leading-relaxed mt-0.5">
                    Enable or disable advanced sensor simulation controls on the Home dashboard.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={sensorControlEnabled}
                  aria-label="Sensor Control"
                  onClick={() => onToggleSensorControl(!sensorControlEnabled)}
                  className={`mt-0.5 flex h-11 w-14 shrink-0 items-center rounded-full border px-1 transition-colors ${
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
                    {sensorControlEnabled ? "ON" : "OFF"}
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
                    ? "Sensor Control is shown on Home. Values you enter are stored as CLOUD SIMULATION and are never presented as physical sensor readings."
                    : "Sensor Control is hidden from Home. No simulation panel is rendered anywhere on the dashboard."}
                </p>
                {sensorControlEnabled && (
                  <button
                    type="button"
                    onClick={onOpenSensorControl}
                    className="text-[11px] font-bold text-info hover:text-info transition"
                  >
                    Open Sensor Control on Home →
                  </button>
                )}
              </div>

              <div className="border-t border-border pt-4">
                <SensorLocationManager role={role} registry={sensorRegistry} />
              </div>

              <dl className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-xl bg-secondary/40 border border-border px-3 py-2">
                  <dt className="text-muted-foreground/80">Telemetry</dt>
                  <dd className={`font-semibold mt-0.5 ${PHASE_TONE[telemetryPhase]}`}>
                    {TELEMETRY_PHASE_LABEL[telemetryPhase]}
                  </dd>
                </div>
                <div className="rounded-xl bg-secondary/40 border border-border px-3 py-2">
                  <dt className="text-muted-foreground/80">Realtime channel</dt>
                  <dd className="font-semibold mt-0.5 text-foreground/80 capitalize">
                    {realtimeStatus}
                  </dd>
                </div>
                <div className="rounded-xl bg-secondary/40 border border-border px-3 py-2">
                  <dt className="text-muted-foreground/80">Latest source</dt>
                  <dd className="font-semibold mt-0.5 text-foreground/80">
                    {telemetry ? SOURCE_KIND_LABEL[sourceKind] : "NO DATA"}
                  </dd>
                </div>
                <div className="rounded-xl bg-secondary/40 border border-border px-3 py-2">
                  <dt className="text-muted-foreground/80">Last cloud update</dt>
                  <dd className="font-semibold mt-0.5 text-foreground/80">
                    {formatAge(telemetry?.created_at ?? null)}
                  </dd>
                </div>
              </dl>

              <p className="text-[10px] text-muted-foreground/70 leading-relaxed">
                These options change what this device displays. They never grant database
                permissions: every write is authorised by the server against your account role.
              </p>
            </div>
          </section>
        )}

        {/* Data & account behaviour */}
        <div className="p-5 rounded-2xl bg-secondary/60 border border-border space-y-2">
          <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">
            Data & Account
          </h2>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Readings are loaded from EnviroShield cloud and updated live over Realtime. Values
            produced by the optional Renode firmware are labelled{" "}
            <strong className="text-info">RENODE SIMULATION</strong>; values entered here by the
            owner are labelled <strong className="text-info">CLOUD SIMULATION</strong>. Neither is a
            physical sensor reading, and no physical sensor devices are installed in this phase.
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {isOwner
              ? "As the Admin you can publish simulation snapshots. Citizens see the same data read-only."
              : "This account is a Citizen: it can view telemetry, maps and alerts but cannot change sensor values or admin settings."}
          </p>
        </div>

        <p className="text-center text-[10px] text-muted-foreground/60 uppercase tracking-widest pb-2">
          EnviroShield AI • Sense. Analyze. Alert. Protect.
        </p>
      </div>
    </div>
  );
}
