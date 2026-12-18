import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  BASE_ZONES,
  CITY,
  CITY_NAME,
  distanceM,
  isInsideOfflineMap,
  type Place,
} from "@/data/city";

import AdminScreen from "@/components/AdminScreen";
import EmergencyOverlay from "@/components/EmergencyOverlay";
import HomeDashboard from "@/components/HomeDashboard";
import AlertsDashboard from "@/components/AlertsDashboard";
import MapScreen from "@/components/MapScreen";
import ProfileScreen from "@/components/ProfileScreen";
import SettingsScreen from "@/components/SettingsScreen";
import ThemeMenu from "@/components/ThemeMenu";

import { useDeviceLocation, useOnlineStatus } from "@/lib/hooks";
import { readSensorControlEnabled, writeSensorControlEnabled } from "@/lib/dev-preferences";
import {
  indexEdgeGeometry,
  mergeShelterStatus,
  recommendSafePlaces,
  ruleEngine,
} from "@/lib/intelligence";
import { buildGraph, nearestGraphNode, type Route as SafeRoute } from "@/lib/routing";
import { freshnessOf } from "@/lib/local-cache";
import { loadCachedDataset, syncDataset, type SyncedDataset } from "@/lib/sync";
import { useCloudTelemetry } from "@/lib/cloud-telemetry";
import { useSensorDevices } from "@/lib/sensor-devices";
import type { SimulationValues } from "@/components/SensorControlPanel";
import type { SensorTelemetry } from "@/lib/sync";
import { supabase } from "@/integrations/supabase/client";
import { ApiError, apiRequest, recordAuthEvent } from "@/lib/api";
import { isSupabaseConfigured } from "@/lib/supabase-config";
import type { Session } from "@supabase/supabase-js";
import { assessSituation, evaluateOverallRisk, type AIMonitorResult } from "@/lib/ai-monitor";

/* =========================================================
   STATIC MAP INDEX
========================================================= */

indexEdgeGeometry(CITY.edges, CITY.nodeById);

/* =========================================================
   ROUTE DEFINITION
========================================================= */

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      {
        title: "EnviroShield AI — Intelligent Disaster & Environmental Monitoring",
      },
      {
        name: "description",
        content:
          "Real-time environmental monitoring, offline hazard maps, early disaster detection, and safe-route evacuation guidance.",
      },
      {
        property: "og:title",
        content: "EnviroShield AI — Intelligent Environmental Monitoring",
      },
      {
        property: "og:description",
        content:
          "Smarter monitoring for flood, earthquake, and pollution threats with offline-first safe navigation.",
      },
    ],
  }),

  component: AuthenticatedEnviroShieldApp,
});

/* =========================================================
   AUTHENTICATION GATE
========================================================= */

function AuthenticatedEnviroShieldApp() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setSession(null);
      return;
    }

    // The cached session is authoritative; onAuthStateChange keeps it current
    // through token refresh, sign-out and sign-in on another tab.
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (session === null) {
      window.location.replace("/login.html");
    }
  }, [session]);

  if (session === undefined || session === null) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <div className="flex items-center gap-3">
          <span className="h-4 w-4 rounded-full bg-primary animate-ping" />
          <span className="text-sm font-semibold tracking-wide">Loading EnviroShield AI...</span>
        </div>
      </div>
    );
  }

  return <EnviroShieldMainApp session={session} />;
}

/* =========================================================
   MAIN APP SHELL
========================================================= */

type AppTab = "home" | "map" | "alerts" | "profile" | "settings" | "admin";

function EnviroShieldMainApp({ session }: { session: Session }) {
  const online = useOnlineStatus();
  const loc = useDeviceLocation();

  const [dataset, setDataset] = useState<SyncedDataset | null>(null);
  const [syncState, setSyncState] = useState<"idle" | "syncing" | "error">("idle");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [role, setRole] = useState<"owner" | "viewer" | null>(null);
  const cloud = useCloudTelemetry({ online });
  // One snapshot + one Realtime channel for the whole sensor registry; the map
  // and the owner settings section share it so there is no duplicate listener.
  const sensorRegistry = useSensorDevices({ online });
  const [tab, setTab] = useState<AppTab>("home");
  // Owner display preference: Sensor Control stays off on Home until enabled in
  // Settings → Developer Options, and the setting survives restarts/logins.
  const [sensorControlEnabled, setSensorControlEnabled] = useState<boolean>(() =>
    readSensorControlEnabled(),
  );
  const [emergency, setEmergency] = useState(false);
  const [disasterMenuOpen, setDisasterMenuOpen] = useState(false);
  const [selectedDisaster, setSelectedDisaster] = useState<
    "earthquake" | "air-pollution" | "flood" | null
  >(null);
  const [sosResult, setSosResult] = useState<string | null>(null);
  const [locationShareEnabled, setLocationShareEnabled] = useState(false);
  const [locationShareBusy, setLocationShareBusy] = useState(false);
  const [locationShareMessage, setLocationShareMessage] = useState<string | null>(null);

  const [profile, setProfile] = useState<{
    name: string;
    email: string;
    phone: string;
    bloodGroup: string;
    emergencyName: string;
    emergencyPhone: string;
  }>(() => {
    try {
      const saved = localStorage.getItem("enviroshield_profile");
      return saved
        ? JSON.parse(saved)
        : {
            name: "Alex Morgan",
            email: session.user.email ?? "",
            phone: "+91 98765 43210",
            bloodGroup: "O+",
            emergencyName: "Sarah Morgan",
            emergencyPhone: "+91 98765 43211",
          };
    } catch {
      return {
        name: "Alex Morgan",
        email: "demo@enviroshield.ai",
        phone: "+91 98765 43210",
        bloodGroup: "O+",
        emergencyName: "Sarah Morgan",
        emergencyPhone: "+91 98765 43211",
      };
    }
  });

  // Initial load. Cached hazard data is reused, but a cached sensor reading is
  // dropped: the dashboard must show WAITING until the cloud confirms a row.
  useEffect(() => {
    const cached = loadCachedDataset();
    setDataset(cached ? { ...cached, telemetry: null } : null);
    const stopLoc = loc.start();
    return stopLoc;
  }, []);

  // Sync Dataset
  const runSync = async () => {
    if (syncState === "syncing") return;
    setSyncState("syncing");
    setSyncError(null);
    try {
      const synced = await syncDataset();
      // The sensor row is owned by the telemetry stream; a dataset sync must not
      // roll the dashboard back to an older cached reading.
      setDataset({ ...synced, telemetry: cloud.telemetry ?? synced.telemetry });
      setSyncState("idle");
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : "Sync failed");
      setSyncState("error");
    }
  };

  // The signed-in account's role decides whether simulation controls are shown.
  // RLS enforces the same rule server-side; the UI is only a convenience.
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    void supabase
      .from("profiles")
      .select("role")
      .eq("id", session.user.id)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          setSyncError(error.message);
          setRole("viewer");
          return;
        }
        setRole(data?.role === "owner" ? "owner" : "viewer");
      });
    return () => {
      cancelled = true;
    };
  }, [session.user.id]);

  // R4: read the owner's own sharing state from the security backend. The
  // backend returns only the caller's record; failures are silent because
  // location sharing stays OFF by default.
  useEffect(() => {
    if (!isSupabaseConfigured || !online) return;
    let cancelled = false;
    void apiRequest<{ location: { is_shared: boolean } | null }>("/api/location/me")
      .then((result) => {
        if (!cancelled) setLocationShareEnabled(Boolean(result.location?.is_shared));
      })
      .catch(() => {
        /* security backend not reachable yet; sharing stays OFF */
      });
    return () => {
      cancelled = true;
    };
  }, [online, session.user.id]);

  // Keep the dashboard's telemetry pointer on exactly what the cloud reported,
  // including null when the cloud has no row (so stale values disappear).
  useEffect(() => {
    const telemetry = cloud.telemetry;
    setDataset((current) => {
      if (current) return { ...current, telemetry };
      if (!telemetry) return current;
      return {
        zones: BASE_ZONES,
        alerts: [],
        closures: [],
        shelters: [],
        telemetry,
        syncedAt: telemetry.created_at,
      };
    });
  }, [cloud.telemetry]);

  // Cloud simulation writes straight to Supabase through an owner-checked RPC:
  // no Renode, bridge, localhost port or service-role key is involved. The RPC
  // re-checks the role server-side, so a viewer editing the client is refused.
  const saveCloudSimulation = async (values: SimulationValues) => {
    if (!isSupabaseConfigured) throw new Error("Cloud control is not configured.");
    if (role !== "owner") throw new Error("Only the owner account can change simulation values.");

    const { data, error } = await supabase.rpc("owner_set_telemetry", {
      p_water_distance_cm: values.waterDistanceCm,
      p_earthquake_level: values.earthquakeLevel,
      p_air_quality: values.airQuality,
      p_water_quality: values.waterQuality,
    });

    if (error) throw new Error(error.message);
    if (data) cloud.accept(data as SensorTelemetry);
    return data;
  };

  // Hazard dataset sync is separate from live telemetry so a slower sync can
  // never overwrite the newest sensor row.
  useEffect(() => {
    if (!online || !isSupabaseConfigured) return;
    void runSync();
  }, [online]);

  // Shared hazard data changes (alerts, closures, zones, shelters) refresh both
  // apps without a manual reload.
  useEffect(() => {
    if (!online || !isSupabaseConfigured) return;
    const channel = supabase
      .channel("hazard_dataset_stream")
      .on("postgres_changes", { event: "*", schema: "public", table: "flood_alerts" }, () => {
        void runSync();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "road_closures" }, () => {
        void runSync();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "hazard_zones" }, () => {
        void runSync();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "shelters" }, () => {
        void runSync();
      })
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [online]);

  const zones = dataset?.zones.length ? dataset.zones : BASE_ZONES;
  const closures = dataset?.closures ?? [];
  const places = useMemo(() => mergeShelterStatus(CITY.places, dataset?.shelters ?? []), [dataset]);
  const edges = useMemo(
    () => ruleEngine.applyReports(CITY.edges, zones, closures),
    [zones, closures],
  );
  const graph = useMemo(() => buildGraph(CITY.nodes, edges), [edges]);

  const livePosition = loc.state === "live" ? loc.fix : null;
  const fallbackPosition = loc.lastKnown;

  // Same origin rules as the Map screen: a live fix is only usable when it falls
  // inside the bundled offline map, otherwise fall back to the last known fix
  // that does. No origin means no route, and nothing is invented in its place.
  const gpsOutsideOfflineMap = Boolean(livePosition) && !isInsideOfflineMap(livePosition);
  const usableFallbackPosition = isInsideOfflineMap(fallbackPosition) ? fallbackPosition : null;
  const navigationOrigin = isInsideOfflineMap(livePosition) ? livePosition : usableFallbackPosition;

  const originNode = useMemo(
    () =>
      navigationOrigin
        ? nearestGraphNode(CITY.nodes, navigationOrigin.lat, navigationOrigin.lng)
        : null,
    [navigationOrigin],
  );

  const safeZones = useMemo(
    () => places.filter((place) => place.kind === "safe_zone" && place.isOpen !== false),
    [places],
  );

  const nearestSafeZone = useMemo(() => {
    if (!navigationOrigin || !safeZones.length) return null;
    return safeZones.reduce<Place | null>((nearest, place) => {
      if (!nearest) return place;
      return distanceM(navigationOrigin, place) < distanceM(navigationOrigin, nearest)
        ? place
        : nearest;
    }, null);
  }, [navigationOrigin, safeZones]);

  const nearestSafeZoneDistanceM =
    navigationOrigin && nearestSafeZone
      ? Math.round(distanceM(navigationOrigin, nearestSafeZone))
      : null;

  const emergencyRecommendations = useMemo(
    () => (originNode ? recommendSafePlaces(graph, places, originNode.id, { limit: 4 }) : []),
    [graph, places, originNode],
  );

  // Report the position actually used for routing; when only a live fix that is
  // outside the mapped area exists, still show it, labelled as unroutable.
  const positionLabel = navigationOrigin
    ? `${navigationOrigin.lat.toFixed(4)}, ${navigationOrigin.lng.toFixed(4)}`
    : livePosition
      ? `${livePosition.lat.toFixed(4)}, ${livePosition.lng.toFixed(4)} \u00b7 outside offline map`
      : "Location unavailable";

  const positionStale = Boolean(navigationOrigin) && navigationOrigin !== livePosition;

  const freshness = freshnessOf(dataset?.syncedAt ?? null);

  const telemetryRisk = useMemo(
    () => evaluateOverallRisk(dataset?.telemetry ?? null),
    [dataset?.telemetry],
  );

  // AI Monitor Assessment
  const aiMonitor = useMemo<AIMonitorResult>(
    () =>
      assessSituation({
        online,
        datasetAvailable: Boolean(dataset),
        gpsAvailable: Boolean(navigationOrigin),
        gpsOutsideMap: gpsOutsideOfflineMap,
        risk:
          telemetryRisk.overallRisk === "HIGH" || telemetryRisk.overallRisk === "CRITICAL"
            ? "red"
            : telemetryRisk.overallRisk === "MEDIUM"
              ? "yellow"
              : "green",
        hazardAhead:
          telemetryRisk.overallRisk === "HIGH" || telemetryRisk.overallRisk === "CRITICAL",
        routeSafetyScore:
          telemetryRisk.overallRisk === "CRITICAL"
            ? 20
            : telemetryRisk.overallRisk === "HIGH"
              ? 45
              : telemetryRisk.overallRisk === "MEDIUM"
                ? 70
                : 92,
        dangerousSections: telemetryRisk.alerts.length,
        remainingDistanceM: null,
        nearestSafeZoneName: nearestSafeZone?.name ?? null,
        nearestSafeZoneDistanceM,
        dataFreshness: freshness,
      }),
    [
      online,
      dataset,
      navigationOrigin,
      gpsOutsideOfflineMap,
      nearestSafeZone,
      nearestSafeZoneDistanceM,
      freshness,
      telemetryRisk,
    ],
  );

  // SOS Handler: records the activation on the R4 backend (owner-only row,
  // audited without coordinates) and keeps the existing device share/copy
  // behaviour so SOS still works when the backend is offline.
  const handleSendSos = async () => {
    const pos = livePosition ?? fallbackPosition ?? null;
    const text = pos
      ? `🚨 EnviroShield AI SOS! I require emergency assistance at coordinates: ${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}.`
      : "🚨 EnviroShield AI SOS! I require emergency assistance. Position unknown.";

    let serverNote = "";
    if (online) {
      try {
        const body = pos ? { latitude: pos.lat, longitude: pos.lng, accuracy_m: pos.accuracy } : {};
        const saved = await apiRequest<{ sos: { id: string; has_fix: boolean } }>("/api/sos", {
          method: "POST",
          body,
        });
        serverNote = saved.sos.has_fix
          ? " SOS recorded on the server."
          : " SOS recorded on the server (no GPS fix).";
      } catch (error) {
        serverNote =
          error instanceof ApiError && error.code === "RATE_LIMITED"
            ? " Server record was rate-limited; device sharing still works."
            : " Server record unavailable.";
      }
    }

    try {
      if (navigator.share) {
        await navigator.share({ title: "EnviroShield AI SOS", text });
        setSosResult(`SOS broadcasted to sharing apps.${serverNote}`);
      } else {
        await navigator.clipboard.writeText(text);
        setSosResult(`Emergency SOS coordinates copied to clipboard.${serverNote}`);
      }
    } catch {
      setSosResult(`Please call Disaster Helpline 1077 directly.${serverNote}`);
    }
  };

  // R4: explicit, user-controlled location sharing. Coordinates are sent only
  // when the user turns sharing ON; the backend stores them in the owner-only
  // location record and never writes coordinates into the audit trail.
  const handleToggleLocationShare = async (next: boolean) => {
    if (locationShareBusy) return;
    setLocationShareMessage(null);
    if (next) {
      const pos = livePosition ?? fallbackPosition;
      if (!pos) {
        setLocationShareMessage(
          "Location unavailable. Allow device location access, then try again.",
        );
        return;
      }
      setLocationShareBusy(true);
      try {
        const result = await apiRequest<{ location: { is_shared: boolean } }>("/api/location/me", {
          method: "PUT",
          body: {
            latitude: pos.lat,
            longitude: pos.lng,
            accuracy_m: pos.accuracy,
            label: "Live device location",
            is_shared: true,
          },
        });
        setLocationShareEnabled(Boolean(result.location?.is_shared));
        setLocationShareMessage(
          "Location sharing enabled. Only your account can read this location, and the action is recorded in the audit log.",
        );
      } catch (error) {
        setLocationShareMessage(
          error instanceof Error ? error.message : "Could not enable location sharing.",
        );
      } finally {
        setLocationShareBusy(false);
      }
      return;
    }

    setLocationShareBusy(true);
    try {
      const result = await apiRequest<{ location: { is_shared: boolean } }>(
        "/api/location/me/share",
        { method: "DELETE" },
      );
      setLocationShareEnabled(Boolean(result.location?.is_shared));
      setLocationShareMessage("Location sharing disabled.");
    } catch (error) {
      setLocationShareMessage(
        error instanceof Error ? error.message : "Could not disable location sharing.",
      );
    } finally {
      setLocationShareBusy(false);
    }
  };

  const toggleSensorControl = (enabled: boolean) => {
    writeSensorControlEnabled(enabled);
    setSensorControlEnabled(enabled);
  };

  // A citizen never renders the panel even if local state is tampered with.
  const showSensorControl = role === "owner" && sensorControlEnabled;
  const isAdmin = role === "owner";

  // If the role is not Admin, the admin tab is not reachable from the UI.
  useEffect(() => {
    if (tab === "admin" && role !== "owner") setTab("home");
  }, [tab, role]);

  const handleUpdateProfile = (field: string, value: string) => {
    setProfile((prev) => ({ ...prev, [field]: value }));
  };

  const handleSaveProfile = () => {
    try {
      localStorage.setItem("enviroshield_profile", JSON.stringify(profile));
    } catch {
      // ignore
    }
    // R4: sync only permitted profile fields; the backend rejects role or
    // email changes and records an audit event without personal values.
    if (online) {
      void apiRequest("/api/profile/me", {
        method: "PATCH",
        body: {
          full_name: profile.name,
          phone: profile.phone,
          blood_group: profile.bloodGroup,
          emergency_name: profile.emergencyName,
          emergency_phone: profile.emergencyPhone,
        },
      }).catch(() => {
        /* local profile remains saved when the security backend is offline */
      });
    }
  };

  const handleLogout = async () => {
    try {
      await recordAuthEvent("logout");
    } catch {
      /* audit is best effort */
    }
    localStorage.removeItem("enviroshield_authenticated");
    await supabase.auth.signOut().finally(() => window.location.replace("/login.html"));
  };

  const alertsCount = (dataset?.alerts?.length || 0) + (dataset?.closures?.length || 0);

  return (
    <main className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-background font-sans antialiased select-none">
      {/* ===================================================
          TOP GLOBAL APP BAR
      =================================================== */}
      <header className="relative z-40 flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card/95 px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] shadow-[0_12px_30px_-20px_rgba(0,0,0,0.95)] backdrop-blur-md">
        {/* Status-bar scrim: the header is deliberately readable under the Android system bar. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[env(safe-area-inset-top,0px)] bg-gradient-to-b from-black/25 to-transparent dark:from-black/70 dark:via-black/25"
        />
        <div className="relative flex items-center gap-2.5">
          <img
            src="/logo.jpg"
            alt="EnviroShield AI"
            className="h-8 w-8 rounded-lg object-cover ring-1 ring-border"
          />
          <div>
            <span className="font-display text-base font-black tracking-wider text-foreground">
              ENVIROSHIELD
            </span>
            <span className="text-[10px] font-bold text-safe ml-1">AI</span>
          </div>
        </div>

        <div className="relative flex items-center gap-2">
          <ThemeMenu />

          <button
            type="button"
            onClick={() => setDisasterMenuOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-danger/10 border border-danger/30 text-[11px] font-bold text-danger hover:bg-danger/15 transition"
          >
            <span>⚡</span>
            <span className="hidden sm:inline">Disaster Hub</span>
          </button>

          <button
            type="button"
            onClick={() => setEmergency(true)}
            className="px-3 py-1 rounded-full bg-danger hover:bg-danger/90 text-white text-[11px] font-bold tracking-wider uppercase transition shadow-lg shadow-red-600/30 animate-pulse"
          >
            SOS
          </button>
        </div>
      </header>

      {/* ===================================================
          PERSISTENT CRITICAL ALERT BANNER (IF CRITICAL)
      =================================================== */}
      {aiMonitor.severity === "critical" && (
        <div className="z-30 bg-danger px-4 py-2.5 text-white flex items-center justify-between shadow-md">
          <div className="flex items-center gap-2 text-xs font-bold truncate">
            <span>🚨</span>
            <span className="truncate">CRITICAL HAZARD: Immediate Evacuation Suggested</span>
          </div>
          <button
            type="button"
            onClick={() => setTab("map")}
            className="px-3 py-1 rounded bg-black/30 text-xs font-bold text-white hover:bg-black/50 shrink-0"
          >
            View Route
          </button>
        </div>
      )}

      {/* ===================================================
          MAIN CONTENT AREA (TAB ROUTING)
      =================================================== */}
      <div className="relative flex-1 min-h-0 overflow-hidden">
        {tab === "home" && (
          <HomeDashboard
            dataset={dataset}
            aiMonitor={aiMonitor}
            risk={telemetryRisk}
            online={online}
            onNavigate={(nextTab) => setTab(nextTab as AppTab)}
            telemetryPhase={cloud.phase}
            profileName={profile.name}
            onSaveSimulation={saveCloudSimulation}
            showSensorControl={showSensorControl}
          />
        )}

        {tab === "map" && (
          <MapScreen
            dataset={dataset}
            online={online}
            telemetryPhase={cloud.phase}
            livePosition={livePosition}
            fallbackPosition={fallbackPosition}
            locationState={loc.state}
            sensorRegistry={sensorRegistry}
            deviceTelemetry={cloud.latestByDevice}
          />
        )}

        {tab === "alerts" && (
          <AlertsDashboard
            dataset={dataset}
            risk={telemetryRisk}
            closures={closures}
            onNavigateToMap={() => setTab("map")}
          />
        )}

        {tab === "profile" && (
          <ProfileScreen
            profile={profile}
            onUpdateProfile={handleUpdateProfile}
            onSaveProfile={handleSaveProfile}
            onLogout={() => void handleLogout()}
            online={online}
            syncState={syncState}
            syncError={syncError}
            dataset={dataset}
            onSync={runSync}
            onSendSos={handleSendSos}
            sosResult={sosResult}
            role={role}
            realtimeStatus={cloud.realtime}
            locationShareEnabled={locationShareEnabled}
            locationShareBusy={locationShareBusy}
            locationShareMessage={locationShareMessage}
            onToggleLocationShare={(next) => void handleToggleLocationShare(next)}
          />
        )}

        {tab === "settings" && (
          <SettingsScreen
            role={role}
            sensorRegistry={sensorRegistry}
            account={{ name: profile.name, email: profile.email }}
            sensorControlEnabled={sensorControlEnabled}
            onToggleSensorControl={toggleSensorControl}
            onOpenSensorControl={() => setTab("home")}
            telemetry={cloud.telemetry}
            telemetryPhase={cloud.phase}
            realtimeStatus={cloud.realtime}
          />
        )}

        {tab === "admin" && isAdmin && <AdminScreen onBack={() => setTab("home")} />}
      </div>

      {/* ===================================================
          INSTAGRAM-STYLE BOTTOM NAVIGATION BAR
      =================================================== */}
      <nav
        aria-label="Primary"
        className="relative z-40 flex shrink-0 items-stretch justify-around border-t border-border bg-card/95 px-1 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] backdrop-blur-xl"
      >
        {(isAdmin
          ? [
              { id: "home" as const, label: "Home", icon: "🏠" },
              { id: "map" as const, label: "Map", icon: "🗺️" },
              { id: "alerts" as const, label: "Alerts", icon: "🔔", badge: alertsCount },
              { id: "profile" as const, label: "Profile", icon: "👤" },
              { id: "settings" as const, label: "Settings", icon: "⚙️" },
              { id: "admin" as const, label: "Admin", icon: "🛡️" },
            ]
          : [
              { id: "home" as const, label: "Home", icon: "🏠" },
              { id: "map" as const, label: "Map", icon: "🗺️" },
              { id: "alerts" as const, label: "Alerts", icon: "🔔", badge: alertsCount },
              { id: "profile" as const, label: "Profile", icon: "👤" },
              { id: "settings" as const, label: "Settings", icon: "⚙️" },
            ]
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              aria-current={active ? "page" : undefined}
              aria-label={item.label}
              className={`relative flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 transition-all ${
                active
                  ? "text-safe font-bold"
                  : "text-muted-foreground hover:text-foreground font-medium"
              }`}
            >
              <div className="relative">
                <span className="text-xl leading-none">{item.icon}</span>
                {item.badge != null && item.badge > 0 && (
                  <span className="absolute -top-1 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold text-white shadow">
                    {item.badge}
                  </span>
                )}
              </div>
              <span className="text-[10.5px] tracking-tight">{item.label}</span>
              {active && <span className="absolute bottom-0.5 h-1 w-1 rounded-full bg-primary" />}
            </button>
          );
        })}
      </nav>

      {/* ===================================================
          EMERGENCY FULLSCREEN OVERLAY
      =================================================== */}
      {emergency && (
        <EmergencyOverlay
          recommendations={emergencyRecommendations}
          activeRoute={null}
          positionLabel={positionLabel}
          positionStale={positionStale}
          hasOrigin={Boolean(originNode)}
          online={online}
          onSelect={() => {
            setEmergency(false);
            setTab("map");
          }}
          onExit={() => setEmergency(false)}
        />
      )}

      {/* ===================================================
          DISASTER HUB OVERLAY
      =================================================== */}
      {disasterMenuOpen && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-background/95 backdrop-blur-xl text-foreground px-4 pb-4 pt-[calc(1rem+env(safe-area-inset-top))] flex flex-col justify-between">
          <div className="max-w-md mx-auto w-full pt-4 space-y-6">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setDisasterMenuOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-secondary text-xl font-bold hover:bg-secondary"
              >
                ✕
              </button>
              <span className="px-3 py-1 rounded-full bg-danger/10 border border-danger/30 text-xs font-bold text-danger uppercase tracking-widest">
                Disaster Hub
              </span>
            </div>

            <div className="text-center space-y-2">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-br from-danger/20 to-danger/5 border border-danger/30 flex items-center justify-center text-3xl shadow-[0_0_40px_rgba(220,38,38,0.25)]">
                ⚡
              </div>
              <h2 className="text-2xl font-black text-foreground">Disaster Monitoring Hub</h2>
              <p className="text-xs text-muted-foreground">
                Select a live environmental monitoring module to inspect conditions and risk
                vectors.
              </p>
            </div>

            <div className="space-y-3">
              {[
                {
                  id: "flood" as const,
                  title: "Flood & Surge Warning",
                  subtitle: "Water level clearance & evacuation corridors",
                  icon: "🌊",
                  status: dataset?.telemetry?.flood_risk ?? "Low Risk",
                },
                {
                  id: "earthquake" as const,
                  title: "Earthquake & Seismic",
                  subtitle: "Ground displacement & tremor sensors",
                  icon: "〰️",
                  status: `Level ${dataset?.telemetry?.earthquake_level ?? 0}`,
                },
                {
                  id: "air-pollution" as const,
                  title: "Air Pollution & Toxicity",
                  subtitle: "PM2.5 particulate & hazardous gas index",
                  icon: "💨",
                  status: dataset?.telemetry?.air_risk ?? "Good Quality",
                },
              ].map((item) => {
                const isSelected = selectedDisaster === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedDisaster(item.id)}
                    className={`w-full p-4 rounded-2xl border text-left transition-all ${
                      isSelected
                        ? "border-danger bg-danger/10 shadow-lg shadow-red-500/20"
                        : "border-border bg-secondary/60 hover:bg-secondary"
                    }`}
                  >
                    <div className="flex items-center gap-3.5">
                      <span className="text-2xl">{item.icon}</span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between">
                          <h3 className="font-bold text-sm text-foreground">{item.title}</h3>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-secondary text-safe">
                            {item.status}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5">{item.subtitle}</p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {selectedDisaster && (
              <button
                type="button"
                onClick={() => {
                  setDisasterMenuOpen(false);
                  setTab("map");
                }}
                className="w-full py-3.5 rounded-xl bg-gradient-to-r from-danger to-danger/75 text-foreground font-bold text-sm tracking-wider uppercase shadow-xl hover:brightness-110 transition"
              >
                Open {selectedDisaster.toUpperCase()} Route Map →
              </button>
            )}
          </div>

          <p className="text-center text-[10px] text-muted-foreground/70 uppercase tracking-widest pt-4">
            EnviroShield AI • A safer planet for tomorrow
          </p>
        </div>
      )}
    </main>
  );
}
