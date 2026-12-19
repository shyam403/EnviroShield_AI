import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  BASE_ZONES,
  CITY,
  CITY_NAME,
  distanceM,
  isInsideOfflineMap,
  type Place,
} from "@/data/city";

import AdminScreen from "@/components/AdminScreen";
import AmbientBackground from "@/components/AmbientBackground";
import EmergencyOverlay from "@/components/EmergencyOverlay";
import HomeDashboard from "@/components/HomeDashboard";
import InAppAlertModal from "@/components/InAppAlertModal";
import RiskPredictionDashboard from "@/components/RiskPredictionDashboard";
import AlertsDashboard from "@/components/AlertsDashboard";
import MapScreen from "@/components/MapScreen";
import ProfileScreen from "@/components/ProfileScreen";
import SettingsScreen from "@/components/SettingsScreen";
import LanguageMenu from "@/components/LanguageMenu";
import ThemeMenu from "@/components/ThemeMenu";
import OnboardingDialog from "@/components/OnboardingDialog";
import { useI18n } from "@/lib/i18n";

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
import {
  evaluateCriticalPercent,
  shouldTriggerCriticalAlert,
  type AlertTriggerSnapshot,
  type CriticalPercentEvaluation,
} from "@/lib/critical-percent";
import {
  dispatchCriticalNotification,
  getTierMeta,
  readAlertPreferences,
  writeAlertPreferences,
  type AlertNotificationPreferences,
} from "@/lib/alert-notifications";
import {
  getPhoneNotificationPermission,
  isNativeCapacitorApp,
  registerNotificationTapListener,
  requestPhoneNotificationPermission,
  type PhoneNotificationPermission,
} from "@/lib/phone-notifications";
import {
  markOnboardingCompleted,
  readOnboardingCompleted,
} from "@/lib/onboarding";
import { isTestMode } from "@/lib/test-mode";
import {
  SOS_TRACKING_DURATION_MS,
  SOS_UPDATE_INTERVAL_MS,
} from "@/lib/sos-tracking";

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
        title: "EnviroShield AI — Flood Monitoring & Prediction",
      },
      {
        name: "description",
        content:
          "Flood monitoring, AI-based flood prediction, configurable flood alerts, offline flood maps and safe-route evacuation guidance for Kakinada District and the Godavari Basin.",
      },
      {
        property: "og:title",
        content: "EnviroShield AI — Flood Intelligence Platform",
      },
      {
        property: "og:description",
        content:
          "Flood-only monitoring with AI prediction horizons, live station readings and offline-first safe navigation.",
      },
    ],
  }),

  component: AuthenticatedEnviroShieldApp,
});

/* =========================================================
   AUTHENTICATION GATE
========================================================= */

function AuthenticatedEnviroShieldApp() {
  const { t } = useI18n();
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
      <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background text-foreground px-6">
        <AmbientBackground />
        <div className="glass-card relative z-10 w-full max-w-xs rounded-3xl p-5 text-center space-y-3">
          <div className="flex items-center justify-center gap-2.5">
            <span className="subtle-pulse-dot h-3 w-3 rounded-full bg-primary shadow-[0_0_12px_var(--primary)]" />
            <span className="text-sm font-semibold tracking-wide">{t("app.loading")}</span>
          </div>
          <div className="subtle-loader-track h-1.5 w-full">
            <div className="subtle-loader-bar" />
          </div>
        </div>
      </div>
    );
  }

  return <EnviroShieldMainApp session={session} />;
}

/* =========================================================
   MAIN APP SHELL
========================================================= */

type AppTab = "home" | "map" | "alerts" | "risk" | "profile" | "settings" | "admin";

function EnviroShieldMainApp({ session }: { session: Session }) {
  const { t } = useI18n();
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
  const [alertPrefs, setAlertPrefs] = useState<AlertNotificationPreferences>(() =>
    readAlertPreferences(),
  );
  const [phoneNotifPermission, setPhoneNotifPermission] =
    useState<PhoneNotificationPermission>("prompt");
  const [inAppAlert, setInAppAlert] = useState<{
    evaluation: CriticalPercentEvaluation;
    isTest: boolean;
  } | null>(null);
  const [alertPopupMode, setAlertPopupMode] = useState<"closed" | "expanded" | "minimized">(
    "closed",
  );
  const alertTriggerRef = useRef<AlertTriggerSnapshot | null>(null);
  const [dismissedBannerKey, setDismissedBannerKey] = useState<string | null>(null);
  const [emergency, setEmergency] = useState(false);
  const [disasterMenuOpen, setDisasterMenuOpen] = useState(false);
  const [sosResult, setSosResult] = useState<string | null>(null);
  const [sosPeriodicActive, setSosPeriodicActive] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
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

  useEffect(() => {
    setOnboardingOpen(!readOnboardingCompleted());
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

    const { data, error } = await supabase.rpc("owner_set_flood_telemetry", {
      p_rainfall_intensity_mm_h: values.rainfallIntensityMmH,
      p_river_water_level_m: values.riverWaterLevelM,
      p_water_level_rise_rate_m_h: values.waterLevelRiseRateMh,
      p_soil_moisture_pct: values.soilMoisturePct,
      p_reservoir_level_m: values.reservoirLevelM,
      p_station_id: "ENVIRO-001",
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
  const sosIntervalRef = useRef<number | null>(null);
  const sosTimeoutRef = useRef<number | null>(null);
  const livePositionRef = useRef(livePosition);
  const fallbackPositionRef = useRef(fallbackPosition);
  livePositionRef.current = livePosition;
  fallbackPositionRef.current = fallbackPosition;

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

  useEffect(() => {
    if (!dataset?.telemetry) {
      alertTriggerRef.current = null;
      return;
    }

    const decision = shouldTriggerCriticalAlert(
      alertTriggerRef.current,
      telemetryRisk.criticalEvaluation,
      {
        enabled: alertPrefs.enabled,
        thresholdPercent: alertPrefs.thresholdPercent,
      },
    );
    alertTriggerRef.current = decision.nextSnapshot;

    if (decision.reason === "below-threshold" || decision.reason === "disabled") {
      setInAppAlert((current) => (current?.isTest ? current : null));
      setAlertPopupMode((current) => (current !== "closed" ? "closed" : current));
      return;
    }

    if (decision.shouldNotify) {
      setDismissedBannerKey(null);
      setInAppAlert({ evaluation: telemetryRisk.criticalEvaluation, isTest: false });
      setAlertPopupMode("expanded");
      dispatchCriticalNotification(telemetryRisk.criticalEvaluation, alertPrefs, {
        onOpenAlerts: () => setTab("alerts"),
        onOpenMap: () => setTab("map"),
      });
    }
  }, [dataset?.telemetry, telemetryRisk.criticalEvaluation, alertPrefs]);

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let cancelled = false;

    void (async () => {
      const native = await isNativeCapacitorApp();
      let perm = await getPhoneNotificationPermission();
      if (native && perm === "prompt" && alertPrefs.enabled && alertPrefs.phoneCentreEnabled) {
        perm = await requestPhoneNotificationPermission();
      }
      if (!cancelled) {
        setPhoneNotifPermission(perm);
      }

      const unsubscribe = await registerNotificationTapListener((targetTab) => {
        setTab(targetTab);
      });
      if (cancelled) {
        unsubscribe();
      } else {
        cleanup = unsubscribe;
      }
    })();

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);

  const handleRequestPhonePermission = async () => {
    const perm = await requestPhoneNotificationPermission();
    setPhoneNotifPermission(perm);
  };

  const handleUpdateAlertPrefs = (next: AlertNotificationPreferences) => {
    writeAlertPreferences(next);
    setAlertPrefs(next);
    if (next.enabled && next.phoneCentreEnabled && phoneNotifPermission === "prompt") {
      void handleRequestPhonePermission();
    }
  };

  const handleCompleteOnboarding = () => {
    markOnboardingCompleted();
    setOnboardingOpen(false);
  };

  const handleTestAlertNotification = async () => {
    if (alertPrefs.phoneCentreEnabled && phoneNotifPermission === "prompt") {
      await handleRequestPhonePermission();
    }
    const sampleEvaluation =
      telemetryRisk.criticalPercent >= alertPrefs.thresholdPercent
        ? telemetryRisk.criticalEvaluation
        : evaluateCriticalPercent({
            river_water_level_m:
              alertPrefs.thresholdPercent >= 90 ? 8.5 : alertPrefs.thresholdPercent >= 75 ? 6.5 : 4.8,
            rainfall_intensity_mm_h: 12,
            soil_moisture_pct: 55,
            water_level_rise_rate_m_h: 0.08,
            reservoir_level_m: 10,
          });

    setDismissedBannerKey(null);
    setInAppAlert({ evaluation: sampleEvaluation, isTest: true });
    setAlertPopupMode("expanded");
    dispatchCriticalNotification(sampleEvaluation, alertPrefs, {
      isTest: true,
      onOpenAlerts: () => setTab("alerts"),
      onOpenMap: () => setTab("map"),
    });
  };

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
            : telemetryRisk.overallRisk === "MODERATE"
              ? "yellow"
              : "green",
        hazardAhead:
          telemetryRisk.overallRisk === "HIGH" || telemetryRisk.overallRisk === "CRITICAL",
        routeSafetyScore:
          telemetryRisk.overallRisk === "CRITICAL"
            ? 20
            : telemetryRisk.overallRisk === "HIGH"
              ? 45
              : telemetryRisk.overallRisk === "MODERATE"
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

  const stopPeriodicSosTracking = useCallback(() => {
    if (sosIntervalRef.current !== null) {
      window.clearInterval(sosIntervalRef.current);
      sosIntervalRef.current = null;
    }
    if (sosTimeoutRef.current !== null) {
      window.clearTimeout(sosTimeoutRef.current);
      sosTimeoutRef.current = null;
    }
    setSosPeriodicActive(false);
  }, []);

  useEffect(
    () => () => {
      if (sosIntervalRef.current !== null) window.clearInterval(sosIntervalRef.current);
      if (sosTimeoutRef.current !== null) window.clearTimeout(sosTimeoutRef.current);
    },
    [],
  );

  const startPeriodicSosTracking = useCallback(() => {
    if (sosIntervalRef.current !== null || isTestMode()) return;
    setSosPeriodicActive(true);
    setSosResult(t("profile.sosTrackingActive"));

    let updating = false;
    const updateLocation = async () => {
      if (updating) return;
      updating = true;
      const pos = livePositionRef.current ?? fallbackPositionRef.current;
      if (!pos) {
        setSosResult(t("profile.sosTrackingUnavailable"));
        updating = false;
        return;
      }
      try {
        const result = await apiRequest<{ location: { is_shared: boolean } }>("/api/location/me", {
          method: "PUT",
          body: {
            latitude: pos.lat,
            longitude: pos.lng,
            accuracy_m: pos.accuracy,
            label: "SOS live location",
            is_shared: true,
          },
        });
        setLocationShareEnabled(Boolean(result.location?.is_shared));
        setSosResult(t("profile.sosTrackingActive"));
      } catch (error) {
        setSosResult(
          error instanceof Error
            ? `${t("profile.sosTrackingUnavailable")} ${error.message}`
            : t("profile.sosTrackingUnavailable"),
        );
      } finally {
        updating = false;
      }
    };

    sosIntervalRef.current = window.setInterval(() => {
      void updateLocation();
    }, SOS_UPDATE_INTERVAL_MS);
    sosTimeoutRef.current = window.setTimeout(() => {
      stopPeriodicSosTracking();
      setSosResult(t("profile.sosTrackingStopped"));
    }, SOS_TRACKING_DURATION_MS);
  }, [stopPeriodicSosTracking, t]);

  // SOS Handler: records the activation on the R4 backend (owner-only row,
  // audited without coordinates) and keeps the existing device share/copy
  // behaviour so SOS still works when the backend is offline.
  const handleSendSos = async () => {
    if (isTestMode()) {
      setSosResult(t("profile.sosTestMode"));
      return;
    }

    const pos = livePositionRef.current ?? fallbackPositionRef.current;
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

    if (
      online &&
      window.confirm(t("profile.sosTrackingConsent"))
    ) {
      startPeriodicSosTracking();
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

  const activeAlertCount =
    dataset?.telemetry && telemetryRisk.alerts.length === 0
      ? 0
      : telemetryRisk.alerts.length > 0
        ? telemetryRisk.alerts.length
        : dataset?.alerts?.length || 0;
  const alertsCount = activeAlertCount + (dataset?.closures?.length || 0);

  const bannerEvaluation =
    alertPopupMode === "minimized" && inAppAlert
      ? inAppAlert.evaluation
      : telemetryRisk.criticalEvaluation;
  const bannerIsTest = alertPopupMode === "minimized" && Boolean(inAppAlert?.isTest);
  const bannerKey = `${bannerEvaluation.tier}:${bannerEvaluation.dominantSensor ?? "none"}`;
  const hasLiveTelemetry = Boolean(dataset?.telemetry);
  const thresholdExceeded =
    alertPrefs.enabled &&
    hasLiveTelemetry &&
    telemetryRisk.criticalTier !== "normal" &&
    telemetryRisk.criticalPercent >= Math.max(50, alertPrefs.thresholdPercent);
  const showMinimizedBar =
    alertPopupMode !== "expanded" &&
    ((alertPopupMode === "minimized" && Boolean(inAppAlert)) ||
      (!hasLiveTelemetry && aiMonitor.severity === "critical") ||
      (thresholdExceeded && dismissedBannerKey !== bannerKey));
  const bannerTier =
    alertPopupMode === "minimized" && inAppAlert
      ? inAppAlert.evaluation.tier === "normal"
        ? "warning"
        : inAppAlert.evaluation.tier
      : hasLiveTelemetry
        ? telemetryRisk.criticalTier
        : aiMonitor.severity === "critical"
          ? "critical"
          : "normal";
  const bannerIsCritical = bannerTier === "critical";
  const bannerMeta = getTierMeta(bannerTier);
  const bannerTierLabel = t(`criticalAlert.tier.${bannerTier}`);
  const dominantHazard = bannerEvaluation.dominantSensor
    ? bannerEvaluation.sensors[bannerEvaluation.dominantSensor]
    : null;
  const dominantHazardLabel = dominantHazard
    ? dominantHazard.sensor === "flood"
      ? t("ai.alert.flood")
      : dominantHazard.sensor === "rainfall"
        ? t("ai.alert.air")
        : dominantHazard.sensor === "rise_rate"
          ? t("ai.alert.riseRate")
          : dominantHazard.sensor === "soil_moisture"
            ? t("ai.alert.soilMoisture")
            : t("ai.alert.reservoir")
    : null;

  return (
    <main className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-background font-sans antialiased select-none">
      <AmbientBackground tier={telemetryRisk.criticalTier} />

      {/* ===================================================
          TOP GLASS TASKBAR
      =================================================== */}
      <header className="glass-taskbar relative z-40 flex shrink-0 items-center justify-between gap-2 border-b px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))]">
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
              {t("app.name").toUpperCase()}
            </span>
            <span className="text-[10px] font-bold text-safe ml-1">{t("app.aiTag")}</span>
          </div>
        </div>

        <div className="relative flex items-center gap-1.5 sm:gap-2">
          <LanguageMenu />
          <ThemeMenu />

          <button
            type="button"
            onClick={() => setDisasterMenuOpen(true)}
            className="btn-press glass-card flex items-center gap-1.5 px-2.5 py-1 rounded-full border-danger/35 text-[11px] font-bold text-danger"
          >
            <span>⚡</span>
            <span className="hidden sm:inline">{t("header.disasterHub")}</span>
          </button>

          <button
            type="button"
            onClick={() => setEmergency(true)}
            className="btn-press glow-btn-danger px-3 py-1 rounded-full bg-danger hover:bg-danger/90 text-white text-[11px] font-bold tracking-wider uppercase emergency-pulse"
          >
            {t("header.sos")}
          </button>
        </div>
      </header>

      {/* ===================================================
          MINIMIZED ALERT BAR (BELOW HEADER, CLEAR OF STATUS BAR)
      =================================================== */}
      {showMinimizedBar && (
        <div
          className={`z-30 px-4 py-2 flex items-center justify-between gap-2 shadow-md ${
            bannerIsCritical || bannerTier === "high"
              ? "bg-danger text-white"
              : "bg-warn text-background"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              if (!inAppAlert && hasLiveTelemetry) {
                setInAppAlert({ evaluation: telemetryRisk.criticalEvaluation, isTest: false });
              }
              setAlertPopupMode("expanded");
            }}
            className="flex items-center gap-2 text-xs font-bold min-w-0 text-left flex-1"
          >
            <span className="shrink-0">{bannerMeta.icon}</span>
            <span className="truncate">
              {hasLiveTelemetry || bannerIsTest
                ? `${bannerIsTest ? "[TEST] " : ""}${bannerEvaluation.overallPercent}% ${bannerTierLabel}${
                    dominantHazard && dominantHazardLabel
                      ? ` • ${dominantHazardLabel} (${dominantHazard.valueText})`
                      : ""
                  }`
                : t("banner.criticalHazard")}
            </span>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setAlertPopupMode("closed");
                setTab("map");
              }}
              className="px-2.5 py-1 rounded bg-black/35 text-xs font-bold text-white hover:bg-black/50"
            >
              {t("criticalAlert.safeRoute")}
            </button>
            {(!bannerIsCritical || bannerIsTest) && (
              <button
                type="button"
                aria-label={t("criticalAlert.dismiss")}
                onClick={() => {
                  setDismissedBannerKey(bannerKey);
                  setAlertPopupMode("closed");
                  if (bannerIsTest) setInAppAlert(null);
                }}
                className="px-1.5 py-1 rounded bg-black/20 text-xs font-bold text-white hover:bg-black/40"
              >
                ✕
              </button>
            )}
          </div>
        </div>
      )}

      {/* ===================================================
          MAIN CONTENT AREA (TAB ROUTING + PAGE TRANSITION)
      =================================================== */}
      <div className="relative z-10 flex-1 min-h-0 overflow-hidden">
        <div key={tab} className="h-full page-transition">
          {tab === "home" && (
            <HomeDashboard
              dataset={dataset}
              previousTelemetry={cloud.previousTelemetry}
              aiMonitor={aiMonitor}
              risk={telemetryRisk}
              online={online}
              onNavigate={(nextTab) => setTab(nextTab as AppTab)}
              telemetryPhase={cloud.phase}
              profileName={profile.name}
              onSaveSimulation={saveCloudSimulation}
              showSensorControl={showSensorControl}
              alertThresholdPercent={alertPrefs.thresholdPercent}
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
              alertThresholdPercent={alertPrefs.thresholdPercent}
              alertNotificationsEnabled={alertPrefs.enabled}
            />
          )}

          {tab === "risk" && (
            <RiskPredictionDashboard
              livePosition={livePosition}
              fallbackPosition={fallbackPosition}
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
              sosPeriodicActive={sosPeriodicActive}
              onStopPeriodicSos={stopPeriodicSosTracking}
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
              alertPrefs={alertPrefs}
              onUpdateAlertPrefs={handleUpdateAlertPrefs}
              onTestAlertNotification={() => {
                void handleTestAlertNotification();
              }}
              phoneNotifPermission={phoneNotifPermission}
              onRequestPhonePermission={handleRequestPhonePermission}
              onReplayOnboarding={() => setOnboardingOpen(true)}
            />
          )}

          {tab === "admin" && isAdmin && <AdminScreen onBack={() => setTab("home")} />}
        </div>
      </div>

      {/* ===================================================
          BOTTOM GLASS TASKBAR
      =================================================== */}
      <nav
        aria-label={t("nav.primaryLabel")}
        className="glass-taskbar relative z-40 mx-2 mb-[calc(0.4rem+env(safe-area-inset-bottom))] flex shrink-0 items-stretch justify-around rounded-2xl border px-1.5 py-1.5"
      >
        {(isAdmin
          ? [
              { id: "home" as const, label: t("nav.home"), icon: "🏠" },
              { id: "map" as const, label: t("nav.map"), icon: "🗺️" },
              { id: "alerts" as const, label: t("nav.alerts"), icon: "🔔", badge: alertsCount },
              { id: "risk" as const, label: t("nav.risk"), icon: "🌊" },
              { id: "profile" as const, label: t("nav.profile"), icon: "👤" },
              { id: "settings" as const, label: t("nav.settings"), icon: "⚙️" },
              { id: "admin" as const, label: "Admin", icon: "🛡️" },
            ]
          : [
              { id: "home" as const, label: t("nav.home"), icon: "🏠" },
              { id: "map" as const, label: t("nav.map"), icon: "🗺️" },
              { id: "alerts" as const, label: t("nav.alerts"), icon: "🔔", badge: alertsCount },
              { id: "risk" as const, label: t("nav.risk"), icon: "🌊" },
              { id: "profile" as const, label: t("nav.profile"), icon: "👤" },
              { id: "settings" as const, label: t("nav.settings"), icon: "⚙️" },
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
              className={`btn-press relative flex min-h-[50px] flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 ${
                active
                  ? "bg-primary/15 text-safe font-bold shadow-[inset_0_1px_0_var(--glass-highlight)]"
                  : "text-muted-foreground hover:text-foreground font-medium"
              }`}
            >
              <div className="relative">
                <span className="text-xl leading-none">{item.icon}</span>
                {item.badge != null && item.badge > 0 && (
                  <span className="glow-btn-danger absolute -top-1 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold text-white">
                    {item.badge}
                  </span>
                )}
              </div>
              <span className="text-[10.5px] tracking-tight">{item.label}</span>
              {active && (
                <span className="subtle-pulse-dot absolute bottom-1 h-1 w-4 rounded-full bg-primary" />
              )}
            </button>
          );
        })}
      </nav>

      {/* ===================================================
          CENTERED IN-APP ALERT MODAL
      =================================================== */}
      {alertPopupMode === "expanded" && inAppAlert && (
        <InAppAlertModal
          evaluation={inAppAlert.evaluation}
          isTest={inAppAlert.isTest}
          onHome={() => {
            setTab("home");
            setAlertPopupMode("minimized");
          }}
          onSafeRoute={() => {
            setAlertPopupMode("closed");
            setTab("map");
          }}
          onMinimize={() => setAlertPopupMode("minimized")}
        />
      )}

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
          DISASTER HUB GLASS SHEET
      =================================================== */}
      {disasterMenuOpen && (
        <div className="glass-backdrop fixed inset-0 z-50 overflow-y-auto bg-black/50 backdrop-blur-xl text-foreground px-4 pb-6 pt-[calc(1rem+env(safe-area-inset-top))] flex flex-col justify-between">
          <div className="glass-sheet sheet-spring max-w-md mx-auto w-full rounded-3xl p-5 pt-4 space-y-6">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setDisasterMenuOpen(false)}
                className="btn-press glass-card flex h-10 w-10 items-center justify-center rounded-xl text-xl font-bold"
              >
                ✕
              </button>
              <span className="px-3 py-1 rounded-full bg-danger/15 border border-danger/30 text-xs font-bold text-danger uppercase tracking-widest">
                {t("hub.badge")}
              </span>
            </div>

            <div className="text-center space-y-2">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-br from-danger/20 to-danger/5 border border-danger/30 flex items-center justify-center text-3xl shadow-[0_0_40px_rgba(220,38,38,0.25)]">
                ⚡
              </div>
              <h2 className="text-2xl font-black text-foreground">Flood Operations Hub</h2>
              <p className="text-xs text-muted-foreground">
                Open the flood monitoring map, station readings, alerts and safe routes.
              </p>
            </div>

            <div className="space-y-3">
              {[
                {
                  id: "flood" as const,
                  title: "Flood Monitoring & Prediction",
                  subtitle: "River level, rainfall, AI prediction & evacuation corridors",
                  icon: "🌊",
                  status: `${telemetryRisk.criticalEvaluation.sensors.flood.percent}% • ${
                    dataset?.telemetry?.risk_level ?? t("hub.floodDefaultStatus")
                  }`,
                },
              ].map((item) => {
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setDisasterMenuOpen(false);
                      setTab("map");
                    }}
                    className="w-full p-4 rounded-2xl border text-left transition-all border-border bg-secondary/60 hover:bg-secondary"
                  >
                    <div className="flex items-center gap-3.5">
                      <span className="text-2xl">{item.icon}</span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="font-bold text-sm text-foreground">{item.title}</h3>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-secondary/80 text-safe shrink-0">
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

            <button
              type="button"
              onClick={() => {
                setDisasterMenuOpen(false);
                setTab("map");
              }}
              className="w-full py-3.5 rounded-xl bg-gradient-to-r from-danger to-danger/75 text-foreground font-bold text-sm tracking-wider uppercase shadow-xl hover:brightness-110 transition"
            >
              Open Flood Route Map →
            </button>
          </div>

          <p className="text-center text-[10px] text-muted-foreground/70 uppercase tracking-widest pt-4">
            {t("app.taglineAlt")}
          </p>
        </div>
      )}
      <OnboardingDialog open={onboardingOpen} onComplete={handleCompleteOnboarding} />
    </main>
  );
}
