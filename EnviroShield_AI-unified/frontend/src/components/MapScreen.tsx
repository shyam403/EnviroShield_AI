import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Droplet,
  Droplets,
  Info,
  Layers,
  Locate,
  Minus,
  Plus,
  Route as RouteIcon,
  Search,
  ShieldCheck,
  Wind,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import MapCanvas, {
  type HazardLayers,
  type MapCanvasHandle,
  type MapStyle,
} from "@/components/MapCanvas";
import {
  BASE_ZONES,
  CITY,
  CITY_NAME,
  PLACE_LABELS,
  distanceM,
  isInsideOfflineMap,
  riskAt,
  type Place,
  type Zone,
} from "@/data/city";
import type { TelemetryPhase } from "@/lib/cloud-telemetry";
import {
  DemoLocationNote,
  DeviceTypeBadge,
  RISK_BADGE,
  SensorProvenance,
  SensorReadingGrid,
  sensorLevel,
  worstLevelOf,
} from "@/components/SensorReadings";
import {
  SENSOR_REGISTRY_MIGRATION,
  devicePhase,
  deviceTypeOf,
  type SensorDevice,
  type SensorRegistry,
} from "@/lib/sensor-devices";
import {
  mergeShelterStatus,
  recommendSafePlaces,
  ruleEngine,
  searchPlaces,
} from "@/lib/intelligence";
import { formatAge } from "@/lib/local-cache";
import {
  buildGraph,
  findSafeRoutes,
  nearestGraphNode,
  routeHazardWarnings,
  type Route as SafeRoute,
} from "@/lib/routing";
import type { RoadClosure, SensorTelemetry, ShelterStatus, SyncedDataset } from "@/lib/sync";

interface MapScreenProps {
  dataset: SyncedDataset | null;
  online: boolean;
  telemetryPhase: TelemetryPhase;
  livePosition: { lat: number; lng: number } | null;
  fallbackPosition: { lat: number; lng: number } | null;
  locationState: "idle" | "locating" | "live" | "lost" | "denied" | "unsupported";
  /** Registered sensor devices (owner-managed, RLS-protected). */
  sensorRegistry: SensorRegistry;
  /** Newest telemetry row per device_id, from the single fleet subscription. */
  deviceTelemetry: Record<string, SensorTelemetry>;
}

type Selection =
  | { type: "place"; place: Place }
  | { type: "zone"; zone: Zone }
  | { type: "closure"; closure: RoadClosure }
  | { type: "device"; deviceId: string }
  | null;

type SheetTab = "places" | "search" | "route" | "sensor" | "details";

const QUICK_SEARCHES = ["Shelter", "Hospital", "Police", "Relief", "Safe zone", "Higher ground"];

const DEFAULT_LAYERS: HazardLayers = {
  flood: true,
  seismic: true,
  air: true,
  water: true,
  shelters: true,
  closures: true,
  sensors: true,
};

/** Why a registered device has no marker, or null when it is mapped. */
function deviceUnmappedReason(device: SensorDevice): string | null {
  if (device.latitude == null || device.longitude == null) return "No coordinates published";
  if (!isInsideOfflineMap({ lat: device.latitude, lng: device.longitude })) {
    return "Outside the offline map extent";
  }
  if (!device.is_active) return "Inactive";
  return null;
}

const PHASE_DOT: Record<TelemetryPhase, string> = {
  live: "bg-safe",
  simulation: "bg-info",
  stale: "bg-warn",
  offline: "bg-danger",
  waiting: "bg-muted-foreground",
};

const PHASE_SHORT: Record<TelemetryPhase, string> = {
  live: "Live",
  simulation: "Sim",
  stale: "Stale",
  offline: "Offline",
  waiting: "No data",
};

function scoreTone(score: number) {
  if (score >= 78) return "text-safe";
  if (score >= 50) return "text-warn";
  return "text-danger";
}

function levelLabel(route: SafeRoute) {
  return route.level === "safe"
    ? "Safest available"
    : route.level === "caution"
      ? "Use caution"
      : "Dangerous";
}

export default function MapScreen({
  dataset,
  online,
  telemetryPhase,
  livePosition,
  fallbackPosition,
  locationState,
  sensorRegistry,
  deviceTelemetry,
}: MapScreenProps) {
  const [mapRef, setMapRef] = useState<MapCanvasHandle | null>(null);
  const [layers, setLayers] = useState<HazardLayers>(DEFAULT_LAYERS);
  const [layersOpen, setLayersOpen] = useState(false);
  const [mapStyle, setMapStyle] = useState<MapStyle>("standard");
  const [manualPin, setManualPin] = useState<{ lat: number; lng: number } | null>(null);
  const [pickMode, setPickMode] = useState(false);
  const [selection, setSelection] = useState<Selection>(null);
  const [destination, setDestination] = useState<Place | null>(null);
  const [routeIndex, setRouteIndex] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [tab, setTab] = useState<SheetTab>("places");
  const [searchQuery, setSearchQuery] = useState("");

  const telemetry: SensorTelemetry | null = dataset?.telemetry ?? null;
  const zones = dataset?.zones.length ? dataset.zones : BASE_ZONES;
  const closures = dataset?.closures ?? [];
  const places = useMemo(() => mergeShelterStatus(CITY.places, dataset?.shelters ?? []), [dataset]);
  const edges = useMemo(
    () => ruleEngine.applyReports(CITY.edges, zones, closures),
    [zones, closures],
  );
  const graph = useMemo(() => buildGraph(CITY.nodes, edges), [edges]);

  const usableManualPin = manualPin && isInsideOfflineMap(manualPin) ? manualPin : null;
  const usableFallback =
    fallbackPosition && isInsideOfflineMap(fallbackPosition) ? fallbackPosition : null;
  const navigationOrigin =
    livePosition && isInsideOfflineMap(livePosition)
      ? livePosition
      : (usableManualPin ?? usableFallback ?? null);
  const gpsOutsideOfflineMap = Boolean(livePosition) && !isInsideOfflineMap(livePosition);

  const originNode = useMemo(
    () =>
      navigationOrigin
        ? nearestGraphNode(CITY.nodes, navigationOrigin.lat, navigationOrigin.lng)
        : null,
    [navigationOrigin],
  );

  const originRisk = navigationOrigin
    ? riskAt(navigationOrigin.lat, navigationOrigin.lng, zones)
    : null;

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

  const recommendations = useMemo(
    () => (originNode ? recommendSafePlaces(graph, places, originNode.id, { limit: 6 }) : []),
    [graph, places, originNode],
  );

  const searchResults = useMemo(
    () => (searchQuery.trim() ? searchPlaces(places, searchQuery) : []),
    [places, searchQuery],
  );

  const routeResult = useMemo(() => {
    if (!originNode || !destination?.nodeId) return null;
    return findSafeRoutes(graph, originNode.id, destination.nodeId, 3);
  }, [graph, originNode, destination]);

  const routes = routeResult?.routes ?? [];
  const activeRoute = routes[Math.min(routeIndex, Math.max(routes.length - 1, 0))] ?? null;
  const hazardWarnings = activeRoute ? routeHazardWarnings(activeRoute, zones) : [];

  // Frame the whole route (origin and destination) whenever one is selected.
  useEffect(() => {
    if (activeRoute) mapRef?.fitPoints(activeRoute.nodes);
  }, [activeRoute, mapRef]);

  const floodLevel = sensorLevel("flood", telemetry?.water_distance_cm, telemetry?.flood_risk);
  const seismicLevel = sensorLevel(
    "earthquake",
    telemetry?.earthquake_level,
    telemetry?.earthquake_risk,
  );
  const airLevel = sensorLevel("air", telemetry?.air_quality, telemetry?.air_risk);
  const waterLevel = sensorLevel("water", telemetry?.water_quality, telemetry?.water_risk);

  const registeredDevices = sensorRegistry.devices;

  // Only active devices with a published, in-map coordinate become markers.
  const sensorMarkers = useMemo(() => {
    const now = Date.now();
    return registeredDevices
      .filter(
        (device) =>
          device.is_active &&
          device.latitude != null &&
          device.longitude != null &&
          isInsideOfflineMap({ lat: device.latitude, lng: device.longitude }),
      )
      .map((device) => {
        const latest = deviceTelemetry[device.device_id] ?? null;
        return {
          id: device.device_id,
          name: device.display_name,
          lat: device.latitude as number,
          lng: device.longitude as number,
          level: worstLevelOf(latest),
          active: device.is_active,
          simulated: deviceTypeOf(device) === "simulated",
          telemetry: latest,
          phase: devicePhase(latest, { online, now }),
        };
      });
  }, [registeredDevices, deviceTelemetry, online]);

  // Devices that report readings but have no registered location: listed, never plotted.
  const readingOnlyDevices = useMemo(
    () =>
      Object.keys(deviceTelemetry)
        .filter((id) => !registeredDevices.some((device) => device.device_id === id))
        .sort(),
    [deviceTelemetry, registeredDevices],
  );

  const selectedDevice =
    selection?.type === "device"
      ? (registeredDevices.find((device) => device.device_id === selection.deviceId) ?? null)
      : null;
  const selectedDeviceTelemetry = selectedDevice
    ? (deviceTelemetry[selectedDevice.device_id] ?? null)
    : null;

  const hazardRows = [
    {
      key: "flood" as const,
      label: "Flood risk",
      Icon: Droplets,
      level: floodLevel,
      detail: `${zones.length} reported zones`,
      mapped: true,
    },
    {
      key: "seismic" as const,
      label: "Earthquake / seismic",
      Icon: Activity,
      level: seismicLevel,
      detail: "Single-point reading",
      mapped: false,
    },
    {
      key: "air" as const,
      label: "Air quality",
      Icon: Wind,
      level: airLevel,
      detail: "Single-point reading",
      mapped: false,
    },
    {
      key: "water" as const,
      label: "Water quality",
      Icon: Droplet,
      level: waterLevel,
      detail: "Single-point reading",
      mapped: false,
    },
  ];

  const clearSelection = () => {
    setSelection(null);
    setTab("places");
  };

  const handlePick = useCallback((lat: number, lng: number) => {
    setManualPin({ lat, lng });
    setPickMode(false);
    setRouteIndex(0);
  }, []);

  const startRoute = (place: Place) => {
    setSelection({ type: "place", place });
    setDestination(place);
    setRouteIndex(0);
    setTab("route");
    setSheetOpen(true);
    mapRef?.focus(place.lat, place.lng, 2.6);
  };

  const selectPlace = (place: Place) => {
    setSelection({ type: "place", place });
    setTab("details");
    setSheetOpen(true);
  };

  const selectZone = (zone: Zone) => {
    setSelection({ type: "zone", zone });
    setTab("details");
    setSheetOpen(true);
  };

  const selectClosure = (closure: RoadClosure) => {
    setSelection({ type: "closure", closure });
    setTab("details");
    setSheetOpen(true);
  };

  const selectSensor = (deviceId: string) => {
    setSelection({ type: "device", deviceId });
    setTab("details");
    setSheetOpen(true);
  };

  const shelterRecordFor = (place: Place): ShelterStatus | undefined =>
    dataset?.shelters.find(
      (shelter) =>
        shelter.name.toLowerCase() === place.name.toLowerCase() ||
        distanceM(place.lat, place.lng, shelter.lat, shelter.lng) < 200,
    );

  const selectionPlace = selection?.type === "place" ? selection.place : null;
  const selectedShelter = selectionPlace ? shelterRecordFor(selectionPlace) : undefined;
  const selectedDistance =
    navigationOrigin && selectionPlace
      ? Math.round(distanceM(navigationOrigin, selectionPlace))
      : null;

  const sheetTitle =
    selection?.type === "place"
      ? selection.place.name
      : selection?.type === "zone"
        ? selection.zone.name
        : selection?.type === "closure"
          ? selection.closure.road_name
          : selection?.type === "device"
            ? (selectedDevice?.display_name ?? selection.deviceId)
            : destination
              ? destination.name
              : "Shelters & safe routes";

  const sheetSubtitle =
    selection?.type === "place"
      ? `${PLACE_LABELS[selection.place.kind]}${
          selection.place.isOpen === false ? " · closed" : ""
        }${selectedDistance != null ? ` · ${selectedDistance} m away` : ""}`
      : selection?.type === "zone"
        ? `${selection.zone.risk === "red" ? "High" : selection.zone.risk === "yellow" ? "Moderate" : "Safer"} flood risk zone`
        : selection?.type === "closure"
          ? selection.closure.passable
            ? "Passable on foot"
            : "Blocked"
          : selection?.type === "device"
            ? selectedDevice
              ? `${
                  deviceTypeOf(selectedDevice) === "simulated"
                    ? "Simulated device"
                    : "Physical device"
                } · ${deviceUnmappedReason(selectedDevice) ?? "mapped location"}`
              : "Sensor"
            : navigationOrigin
              ? "Tap a shelter, zone or closure for details"
              : "Set a position to rank safe destinations";

  const tabs: { id: SheetTab; label: string }[] = [
    ...(selection ? [{ id: "details" as const, label: "Details" }] : []),
    { id: "places", label: "Places" },
    { id: "search", label: "Search" },
    { id: "route", label: "Route" },
    { id: "sensor", label: "Sensor" },
  ];

  const locationNote = !navigationOrigin
    ? gpsOutsideOfflineMap
      ? "GPS fix is outside the offline map. Set a position manually to plan a route."
      : locationState === "denied"
        ? "Location permission denied. Set a position manually to plan a route."
        : "Waiting for a location fix. You can set a position manually."
    : !livePosition
      ? "Using your last known position."
      : null;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-background sm:flex-row">
      <div className="relative min-h-0 flex-1">
        <MapCanvas
          zones={zones}
          edges={edges}
          nodeById={CITY.nodeById}
          buildings={CITY.buildings}
          places={places}
          closures={closures}
          layers={layers}
          mapStyle={mapStyle}
          route={activeRoute}
          alternatives={routes.filter((r) => r.id !== activeRoute?.id)}
          user={isInsideOfflineMap(navigationOrigin) ? navigationOrigin : null}
          userStale={!livePosition && Boolean(navigationOrigin)}
          manualPin={manualPin}
          pickMode={pickMode}
          selectedPlaceId={selectionPlace?.id ?? null}
          selectedZoneId={selection?.type === "zone" ? selection.zone.id : null}
          selectedClosureId={selection?.type === "closure" ? selection.closure.id : null}
          sensors={sensorMarkers}
          selectedSensorId={selection?.type === "device" ? selection.deviceId : null}
          lowMotion={false}
          onPickPoint={handlePick}
          onSelectPlace={selectPlace}
          onSelectZone={selectZone}
          onSelectClosure={selectClosure}
          onSelectSensor={selectSensor}
          handleRef={setMapRef}
        />

        {/* Top bar: title, live state, layer controls */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 space-y-2 p-2.5">
          <div className="flex items-start gap-2">
            <div className="pointer-events-auto min-w-0 flex-1 rounded-2xl border border-border bg-card/92 px-3 py-2 shadow-lg backdrop-blur">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                  Disaster map
                </p>
                <span className="flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-1.5 py-0.5 text-[10px] font-bold text-foreground/80">
                  <span className={`h-1.5 w-1.5 rounded-full ${PHASE_DOT[telemetryPhase]}`} />
                  {PHASE_SHORT[telemetryPhase]}
                </span>
              </div>
              <h1 className="mt-0.5 truncate font-display text-base font-black leading-tight text-foreground">
                {CITY_NAME}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {originRisk?.zone ? (
                  <span
                    className={`rounded-full border px-1.5 py-0.5 text-[10px] font-bold ${
                      originRisk.risk === "red"
                        ? "border-danger/40 bg-danger/10 text-danger"
                        : originRisk.risk === "yellow"
                          ? "border-warn/40 bg-warn/10 text-warn"
                          : "border-safe/40 bg-safe/10 text-safe"
                    }`}
                  >
                    You are in {originRisk.zone.name}
                  </span>
                ) : originRisk ? (
                  <span className="rounded-full border border-safe/40 bg-safe/10 px-1.5 py-0.5 text-[10px] font-bold text-safe">
                    Outside mapped hazard zones
                  </span>
                ) : (
                  <span className="text-[10px] font-semibold text-muted-foreground">
                    No position fix
                  </span>
                )}
                <span className="text-[10px] font-semibold text-info">
                  {places.length} destinations · {closures.length} closures · {sensorMarkers.length}{" "}
                  sensor{sensorMarkers.length === 1 ? "" : "s"}
                </span>
              </div>
            </div>

            <div className="pointer-events-auto flex shrink-0 flex-col gap-1.5">
              <button
                type="button"
                onClick={() => setLayersOpen((open) => !open)}
                aria-expanded={layersOpen}
                className={`flex h-9 items-center gap-1 rounded-xl border px-2 text-[11px] font-bold shadow-lg backdrop-blur transition-colors ${
                  layersOpen
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-card/92 text-foreground hover:bg-card"
                }`}
              >
                <Layers className="h-4 w-4" aria-hidden="true" />
                Layers
              </button>
              <button
                type="button"
                onClick={() => {
                  if (navigationOrigin)
                    mapRef?.focus(navigationOrigin.lat, navigationOrigin.lng, 3.4);
                }}
                disabled={!navigationOrigin}
                aria-label="Recentre on my location"
                className="flex h-9 items-center justify-center rounded-xl border border-border bg-card/92 px-2 text-foreground shadow-lg backdrop-blur transition-colors hover:bg-card disabled:opacity-40"
              >
                <Locate className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {layersOpen && (
            <div className="pointer-events-auto max-h-[calc(100dvh-14rem)] overflow-y-auto rounded-2xl border border-border bg-card/95 p-3 shadow-xl backdrop-blur sm:max-w-md">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  Hazard layers
                </p>
                <button
                  type="button"
                  onClick={() => setLayersOpen(false)}
                  aria-label="Close layer controls"
                  className="rounded-md p-1 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {hazardRows.map(({ key, label, Icon, level, detail, mapped }) => {
                  const enabled = layers[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      onClick={() => setLayers((current) => ({ ...current, [key]: !enabled }))}
                      className={`flex items-start gap-1.5 rounded-xl border px-2 py-1.5 text-left transition-colors ${
                        enabled
                          ? "border-border bg-secondary/70"
                          : "border-border/70 bg-background/40 opacity-60"
                      }`}
                    >
                      <Icon
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[11px] font-bold text-foreground">
                          {label}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1">
                          {level ? (
                            <span
                              className={`rounded border px-1 text-[9px] font-black ${RISK_BADGE[level]}`}
                            >
                              {level}
                            </span>
                          ) : (
                            <span className="rounded border border-border px-1 text-[9px] font-bold text-muted-foreground">
                              NO DATA
                            </span>
                          )}
                          <span className="text-[9px] text-muted-foreground">
                            {mapped ? detail : "point"}
                          </span>
                        </span>
                      </span>
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 h-3 w-3 shrink-0 rounded-full border ${
                          enabled ? "border-primary bg-primary" : "border-border bg-transparent"
                        }`}
                      />
                    </button>
                  );
                })}
              </div>

              <div className="mt-2 grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={layers.shelters}
                  onClick={() =>
                    setLayers((current) => ({ ...current, shelters: !current.shelters }))
                  }
                  className={`flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[10px] font-bold ${
                    layers.shelters
                      ? "border-border bg-secondary/70 text-foreground"
                      : "border-border/70 text-muted-foreground"
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> Shelters
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={layers.closures}
                  onClick={() =>
                    setLayers((current) => ({ ...current, closures: !current.closures }))
                  }
                  className={`flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[10px] font-bold ${
                    layers.closures
                      ? "border-border bg-secondary/70 text-foreground"
                      : "border-border/70 text-muted-foreground"
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> Closures
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={layers.sensors}
                  onClick={() =>
                    setLayers((current) => ({ ...current, sensors: !current.sensors }))
                  }
                  className={`flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[10px] font-bold ${
                    layers.sensors
                      ? "border-border bg-secondary/70 text-foreground"
                      : "border-border/70 text-muted-foreground"
                  }`}
                >
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" /> Sensors
                </button>
              </div>

              <div className="mt-2 flex items-center gap-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Style
                </span>
                {(["standard", "minimal"] as const).map((style) => (
                  <button
                    key={style}
                    type="button"
                    aria-pressed={mapStyle === style}
                    onClick={() => setMapStyle(style)}
                    className={`rounded-lg border px-2 py-0.5 text-[10px] font-bold capitalize ${
                      mapStyle === style
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border text-muted-foreground"
                    }`}
                  >
                    {style}
                  </button>
                ))}
              </div>

              <p className="mt-2 border-t border-border pt-2 text-[10px] leading-relaxed text-muted-foreground">
                Flood zones come from <code>hazard_zones</code>. Sensor telemetry has no published
                coordinates, so air, water and seismic readings are shown as single-point values —
                never as mapped areas.
              </p>
            </div>
          )}
        </div>

        {/* Right-hand map controls */}
        <div className="absolute bottom-3 right-2.5 z-20 flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => setPickMode((value) => !value)}
            aria-pressed={pickMode}
            aria-label="Set position manually"
            title="Set position on map"
            className={`flex h-10 w-10 items-center justify-center rounded-xl border shadow-lg backdrop-blur transition-colors ${
              pickMode
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card/92 text-foreground hover:bg-card"
            }`}
          >
            <Crosshair className="h-4 w-4" aria-hidden="true" />
          </button>
          <div className="overflow-hidden rounded-xl border border-border bg-card/92 shadow-lg backdrop-blur">
            <button
              type="button"
              onClick={() => mapRef?.zoomIn()}
              aria-label="Zoom in"
              className="flex h-10 w-10 items-center justify-center text-foreground hover:bg-secondary"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="block h-px bg-border" />
            <button
              type="button"
              onClick={() => mapRef?.zoomOut()}
              aria-label="Zoom out"
              className="flex h-10 w-10 items-center justify-center text-foreground hover:bg-secondary"
            >
              <Minus className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Legend */}
        <div className="pointer-events-none absolute bottom-3 left-2.5 z-20 hidden rounded-xl border border-border bg-card/92 p-2 text-[10px] text-foreground shadow-lg backdrop-blur sm:block">
          <p className="mb-1 font-bold uppercase tracking-wider text-muted-foreground">Legend</p>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-risk-red" />
            <span>High risk</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-risk-yellow" />
            <span>Moderate</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-risk-green" />
            <span>Safer ground</span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 border-t border-border pt-1">
            <span className="h-2 w-2 rotate-45 bg-risk-red" />
            <span>Closure</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-muted-foreground" />
            <span>Physical sensor</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border border-dashed border-info" />
            <span>Simulated device</span>
          </div>
        </div>

        {pickMode && (
          <div className="pointer-events-none absolute inset-x-0 top-1/2 z-20 flex justify-center">
            <span className="rounded-full bg-primary px-3 py-1 text-[11px] font-bold text-primary-foreground shadow-lg">
              Tap the map to place your position
            </span>
          </div>
        )}
      </div>

      {/* Information sheet: bottom sheet on phones, floating panel on desktop. */}
      <div className="relative z-30 flex shrink-0 flex-col sm:mt-auto sm:w-[380px] sm:self-end sm:p-2.5">
        <div className="flex flex-col overflow-hidden border-t border-border bg-card shadow-[0_-14px_34px_-28px_rgba(0,0,0,0.7)] sm:rounded-2xl sm:border sm:shadow-xl">
          <div className="flex items-center gap-2 px-3 py-2">
            <button
              type="button"
              onClick={() => setSheetOpen((open) => !open)}
              className="min-w-0 flex-1 text-left"
              aria-expanded={sheetOpen}
            >
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                {selection ? "Selected" : "Safe navigation"}
              </p>
              <p className="truncate text-sm font-bold text-foreground">{sheetTitle}</p>
              <p className="truncate text-[11px] text-muted-foreground">{sheetSubtitle}</p>
            </button>

            {selectionPlace && (
              <button
                type="button"
                onClick={() => startRoute(selectionPlace)}
                className="flex shrink-0 items-center gap-1 rounded-xl bg-primary px-2.5 py-2 text-[11px] font-black uppercase tracking-wider text-primary-foreground"
              >
                <RouteIcon className="h-3.5 w-3.5" aria-hidden="true" /> Route
              </button>
            )}

            <button
              type="button"
              onClick={() => setSheetOpen((open) => !open)}
              aria-label={sheetOpen ? "Collapse details" : "Expand details"}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border text-foreground hover:bg-secondary"
            >
              {sheetOpen ? (
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
              ) : (
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>

          {sheetOpen && (
            <>
              <div className="no-scrollbar flex gap-1 overflow-x-auto border-y border-border px-2 py-1.5">
                {tabs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    aria-pressed={tab === item.id}
                    className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      tab === item.id
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="max-h-[42dvh] space-y-2.5 overflow-y-auto px-3 py-3 text-foreground sm:max-h-[52dvh]">
                {tab === "details" && selection && (
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate font-display text-lg font-black leading-tight">
                          {sheetTitle}
                        </h3>
                        <p className="text-xs text-muted-foreground">{sheetSubtitle}</p>
                      </div>
                      <button
                        type="button"
                        onClick={clearSelection}
                        aria-label="Clear selection"
                        className="rounded-lg border border-border p-1.5 text-muted-foreground hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    {selection.type === "place" && (
                      <>
                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <Detail label="Type" value={PLACE_LABELS[selection.place.kind]} />
                          <Detail
                            label="Status"
                            value={
                              selection.place.isOpen === false
                                ? "Closed"
                                : selection.place.isOpen === true
                                  ? "Open"
                                  : "Not reported"
                            }
                            tone={selection.place.isOpen === false ? "text-danger" : undefined}
                          />
                          <Detail
                            label="Capacity"
                            value={
                              selection.place.capacity != null
                                ? `${selection.place.occupancy ?? "—"} / ${selection.place.capacity}`
                                : "Not reported"
                            }
                          />
                          <Detail
                            label="Distance"
                            value={selectedDistance != null ? `${selectedDistance} m` : "No origin"}
                          />
                        </div>

                        <div className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed">
                          <p className="font-bold text-foreground">Data source</p>
                          <p className="text-muted-foreground">
                            {selectedShelter
                              ? `${selectedShelter.source} · cloud shelter record, updated ${formatAge(selectedShelter.updated_at)}`
                              : selection.place.kind === "safe_zone"
                                ? "Bundled offline dataset · designated safe zone, not a live report"
                                : "Bundled offline dataset · illustrative, not a confirmed live record"}
                          </p>
                          {selectedShelter?.contact && (
                            <p className="mt-1 text-muted-foreground">
                              Contact:{" "}
                              <span className="font-semibold text-foreground">
                                {selectedShelter.contact}
                              </span>
                            </p>
                          )}
                        </div>

                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => startRoute(selection.place)}
                            className="flex-1 rounded-xl bg-primary py-2.5 text-xs font-black uppercase tracking-wider text-primary-foreground"
                          >
                            Find safe route
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              mapRef?.focus(selection.place.lat, selection.place.lng, 3.6)
                            }
                            className="rounded-xl border border-border px-3 py-2.5 text-xs font-bold text-foreground"
                          >
                            Zoom
                          </button>
                        </div>
                        <p className="text-[10px] leading-relaxed text-muted-foreground">
                          A route is an on-foot estimate over the offline road graph. It avoids
                          reported closures where possible but is not an official evacuation
                          guarantee.
                        </p>
                      </>
                    )}

                    {selection.type === "zone" && (
                      <>
                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <Detail
                            label="Flood risk"
                            value={
                              selection.zone.risk === "red"
                                ? "HIGH"
                                : selection.zone.risk === "yellow"
                                  ? "MEDIUM"
                                  : "LOW"
                            }
                            tone={
                              selection.zone.risk === "red"
                                ? "text-danger"
                                : selection.zone.risk === "yellow"
                                  ? "text-warn"
                                  : "text-safe"
                            }
                          />
                          <Detail label="Reported" value={formatAge(selection.zone.reportedAt)} />
                        </div>
                        <div className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed">
                          <p className="font-bold text-foreground">Reported condition</p>
                          <p className="text-muted-foreground">
                            {selection.zone.reason || "No reason recorded."}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            Source: {selection.zone.source}
                          </p>
                        </div>
                        <p className="text-[10px] leading-relaxed text-muted-foreground">
                          Zone boundaries are the reported polygon, not a modelled flood extent.
                        </p>
                      </>
                    )}

                    {selection.type === "closure" && (
                      <>
                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <Detail
                            label="Status"
                            value={selection.closure.passable ? "Passable on foot" : "Blocked"}
                            tone={selection.closure.passable ? "text-warn" : "text-danger"}
                          />
                          <Detail
                            label="Reported"
                            value={formatAge(selection.closure.reported_at)}
                          />
                        </div>
                        <div className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed">
                          <p className="font-bold text-foreground">Reason</p>
                          <p className="text-muted-foreground">
                            {selection.closure.reason || "No reason recorded."}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            Source: {selection.closure.source}
                          </p>
                        </div>
                      </>
                    )}

                    {selection.type === "device" && selectedDevice && (
                      <>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <DeviceTypeBadge deviceType={deviceTypeOf(selectedDevice)} />
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[9px] font-black uppercase ${
                              selectedDevice.is_active
                                ? "border-safe/40 bg-safe/10 text-safe"
                                : "border-border bg-background/40 text-muted-foreground"
                            }`}
                          >
                            {selectedDevice.is_active ? "Active" : "Inactive"}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <Detail label="Device ID" value={selectedDevice.device_id} />
                          <Detail
                            label="Device type"
                            value={
                              deviceTypeOf(selectedDevice) === "simulated"
                                ? "Simulated"
                                : "Physical"
                            }
                            tone={
                              deviceTypeOf(selectedDevice) === "simulated"
                                ? "text-info"
                                : "text-safe"
                            }
                          />
                          <Detail
                            label="Coordinates"
                            value={
                              selectedDevice.latitude != null && selectedDevice.longitude != null
                                ? `${selectedDevice.latitude.toFixed(5)}, ${selectedDevice.longitude.toFixed(5)}`
                                : "Not published"
                            }
                          />
                          <Detail
                            label="Location updated"
                            value={formatAge(selectedDevice.last_location_at)}
                          />
                        </div>

                        <div className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed">
                          <p className="font-bold text-foreground">Location description</p>
                          <p className="text-muted-foreground">
                            {selectedDevice.location_description || "No description recorded."}
                          </p>
                        </div>

                        {selectedDevice.is_demo_location && <DemoLocationNote />}

                        <SensorReadingGrid telemetry={selectedDeviceTelemetry} />
                        <SensorProvenance
                          telemetry={selectedDeviceTelemetry}
                          phase={devicePhase(selectedDeviceTelemetry, {
                            online,
                            now: Date.now(),
                          })}
                        />

                        {deviceUnmappedReason(selectedDevice) ? (
                          <p className="rounded-xl border border-warn/30 bg-warn/10 p-2 text-[10px] leading-relaxed text-warn">
                            {deviceUnmappedReason(selectedDevice)} — no marker is drawn for this
                            device.
                          </p>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              mapRef?.focus(
                                selectedDevice.latitude as number,
                                selectedDevice.longitude as number,
                                4,
                              )
                            }
                            className="w-full rounded-xl border border-border py-2 text-[11px] font-bold text-foreground"
                          >
                            Zoom to device
                          </button>
                        )}

                        <p className="text-[10px] leading-relaxed text-muted-foreground">
                          Coordinates are entered by an owner in Settings → Developer Options. A
                          device without a published location is never plotted, and the viewer's
                          phone GPS is never used as a sensor position. EnviroShield currently has
                          no physical sensors: this marker is a simulation device.
                        </p>
                      </>
                    )}
                  </div>
                )}

                {tab === "places" && (
                  <div className="space-y-2">
                    {!navigationOrigin && (
                      <p className="rounded-xl border border-warn/30 bg-warn/10 p-2.5 text-[11px] leading-relaxed text-warn">
                        {locationNote}
                      </p>
                    )}

                    {navigationOrigin && nearestSafeZone && (
                      <button
                        type="button"
                        onClick={() => startRoute(nearestSafeZone)}
                        className="flex w-full items-center justify-between gap-2 rounded-2xl border border-safe/40 bg-safe/10 p-3 text-left"
                      >
                        <div className="min-w-0">
                          <span className="text-[10px] font-black uppercase tracking-wider text-safe">
                            Quick evacuation
                          </span>
                          <h4 className="truncate text-sm font-bold text-foreground">
                            {nearestSafeZone.name}
                          </h4>
                          <p className="text-[11px] text-muted-foreground">
                            {PLACE_LABELS[nearestSafeZone.kind]} ·{" "}
                            {Math.round(distanceM(navigationOrigin, nearestSafeZone))} m straight
                            line
                          </p>
                        </div>
                        <span className="shrink-0 rounded-xl bg-primary px-2.5 py-1.5 text-[11px] font-bold text-primary-foreground">
                          Navigate
                        </span>
                      </button>
                    )}

                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                      Recommended destinations
                    </p>

                    {recommendations.length === 0 && (
                      <p className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] text-muted-foreground">
                        {navigationOrigin
                          ? "No safe destination could be ranked from this position."
                          : "Waiting for a position before ranking shelters."}
                      </p>
                    )}

                    {recommendations.map(({ place, route }) => (
                      <button
                        key={place.id}
                        type="button"
                        onClick={() => selectPlace(place)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-secondary/40 p-2.5 text-left transition-colors hover:bg-secondary"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-foreground">
                            {place.name}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {PLACE_LABELS[place.kind]}
                            {place.isOpen === false ? " · closed" : ""} ·{" "}
                            {(route.distanceM / 1000).toFixed(1)} km on foot
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <span className={`text-base font-bold ${scoreTone(route.safetyScore)}`}>
                            {route.safetyScore}
                          </span>
                          <p className="text-[9px] text-muted-foreground">Safety</p>
                        </div>
                      </button>
                    ))}

                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      {dataset?.shelters.length
                        ? `${dataset.shelters.length} shelter records synced from ${dataset.shelters[0]?.source ?? "the cloud"}.`
                        : "No cloud shelter records synced yet — names and capacity come from the bundled offline dataset."}{" "}
                      {!online && "Offline: using the last synced hazard data."}
                    </p>
                  </div>
                )}

                {tab === "search" && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 rounded-xl border border-border bg-background/60 px-2.5 py-2">
                      <Search
                        className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        placeholder="Search hospitals, shelters, police…"
                        aria-label="Search destinations"
                        className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          aria-label="Clear search"
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {QUICK_SEARCHES.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          onClick={() => setSearchQuery(chip.toLowerCase())}
                          className="rounded-lg border border-border bg-secondary/50 px-2 py-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground"
                        >
                          {chip}
                        </button>
                      ))}
                    </div>

                    {searchResults.length === 0 ? (
                      <p className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] text-muted-foreground">
                        {searchQuery.trim()
                          ? "No matching place in the offline dataset."
                          : "Type a name, or pick a quick search."}
                      </p>
                    ) : (
                      searchResults.map((place) => (
                        <button
                          key={place.id}
                          type="button"
                          onClick={() => selectPlace(place)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-secondary/40 p-2.5 text-left hover:bg-secondary"
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-semibold text-foreground">
                              {place.name}
                            </span>
                            <span className="block text-[11px] text-muted-foreground">
                              {PLACE_LABELS[place.kind]}
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] font-bold text-primary">
                            Details →
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}

                {tab === "route" && (
                  <div className="space-y-2.5">
                    {!destination && (
                      <p className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] text-muted-foreground">
                        Pick a shelter, safe zone or relief point, then tap{" "}
                        <span className="font-semibold text-foreground">Find safe route</span>.
                      </p>
                    )}

                    {destination && !activeRoute && (
                      <p className="rounded-xl border border-warn/30 bg-warn/10 p-2.5 text-[11px] text-warn">
                        No route could be computed from your position to {destination.name}. The
                        offline road graph has no connected path — treat this as unverified and
                        follow official guidance.
                      </p>
                    )}

                    {activeRoute && destination && (
                      <>
                        <div className="rounded-xl border border-border bg-secondary/40 p-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                                Destination
                              </p>
                              <h4 className="truncate text-sm font-bold text-foreground">
                                {destination.name}
                              </h4>
                              <p className="text-[11px] text-muted-foreground">
                                {(activeRoute.distanceM / 1000).toFixed(2)} km ·{" "}
                                {activeRoute.walkMinutes} min on foot
                              </p>
                            </div>
                            <div className="shrink-0 text-right">
                              <span
                                className={`text-xl font-bold ${scoreTone(activeRoute.safetyScore)}`}
                              >
                                {activeRoute.safetyScore}
                              </span>
                              <p className="text-[10px] text-muted-foreground">
                                {levelLabel(activeRoute)}
                              </p>
                            </div>
                          </div>

                          {routeResult?.compromised && (
                            <p className="mt-2 rounded-lg border border-danger/30 bg-danger/10 p-2 text-[11px] leading-relaxed text-danger">
                              No fully safe path exists in the current hazard data. This route uses
                              roads flagged as flooded or unsafe — treat it as unverified.
                            </p>
                          )}

                          {hazardWarnings.length > 0 && (
                            <p className="mt-2 rounded-lg border border-danger/30 bg-danger/10 p-2 text-[11px] leading-relaxed text-danger">
                              Intersects reported zone{hazardWarnings.length > 1 ? "s" : ""}:{" "}
                              {hazardWarnings.map((warning) => warning.zone).join(", ")}
                            </p>
                          )}

                          {activeRoute.floodedRoads.length > 0 && (
                            <p className="mt-2 text-[10px] text-muted-foreground">
                              Flooded segments: {activeRoute.floodedRoads.join(", ")}
                            </p>
                          )}
                          {activeRoute.unsafeBridges.length > 0 && (
                            <p className="mt-1 text-[10px] text-muted-foreground">
                              Unsafe bridges: {activeRoute.unsafeBridges.join(", ")}
                            </p>
                          )}
                        </div>

                        {routes.length > 1 && (
                          <div className="space-y-1.5">
                            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                              Route options
                            </p>
                            <div className="flex gap-1.5">
                              {routes.map((route, index) => (
                                <button
                                  key={route.id}
                                  type="button"
                                  onClick={() => setRouteIndex(index)}
                                  aria-pressed={route.id === activeRoute.id}
                                  className={`flex-1 rounded-xl border p-2 text-center text-[11px] ${
                                    route.id === activeRoute.id
                                      ? "border-primary bg-primary/10 font-bold text-foreground"
                                      : "border-border bg-secondary/40 text-muted-foreground"
                                  }`}
                                >
                                  <span className="block">
                                    {index === 0 ? "Safest" : `Alt ${index}`}
                                  </span>
                                  <span
                                    className={`block font-bold ${scoreTone(route.safetyScore)}`}
                                  >
                                    {route.safetyScore}/100
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => mapRef?.focus(destination.lat, destination.lng, 2.8)}
                            className="flex-1 rounded-xl border border-border py-2 text-[11px] font-bold text-foreground"
                          >
                            Centre on destination
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDestination(null);
                              setRouteIndex(0);
                            }}
                            className="rounded-xl border border-border px-3 py-2 text-[11px] font-bold text-muted-foreground"
                          >
                            Clear
                          </button>
                        </div>

                        <p className="text-[10px] leading-relaxed text-muted-foreground">
                          On-foot estimate ({Math.max(1, Math.round(activeRoute.distanceM / 75))}{" "}
                          min at walking pace) over the offline road graph. Other travel modes are
                          not supported. This is guidance, not a guaranteed safe evacuation route.
                        </p>
                      </>
                    )}
                  </div>
                )}

                {tab === "sensor" && (
                  <div className="space-y-2.5">
                    {sensorRegistry.missingRegistry && (
                      <div className="rounded-xl border border-warn/40 bg-warn/10 p-2.5 text-[11px] leading-relaxed text-warn">
                        <p className="font-bold">Sensor location registry not installed</p>
                        <p className="mt-1">
                          Sensors can only be plotted where an owner has published a location. Apply{" "}
                          <code className="font-mono text-[10px]">{SENSOR_REGISTRY_MIGRATION}</code>{" "}
                          to this project to enable device locations.
                        </p>
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                        Registered devices
                      </p>
                      <span className="rounded-full border border-border bg-secondary/60 px-1.5 py-0.5 text-[9px] font-bold text-foreground/80">
                        {sensorMarkers.length} of {registeredDevices.length} mapped
                      </span>
                    </div>

                    {sensorRegistry.error && !sensorRegistry.missingRegistry && (
                      <p className="rounded-xl border border-danger/30 bg-danger/10 p-2 text-[10px] leading-relaxed text-danger">
                        Could not load sensor locations: {sensorRegistry.error}
                      </p>
                    )}

                    {registeredDevices.length === 0 && !sensorRegistry.loading && (
                      <p className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
                        No sensor locations are registered yet. An owner can add them in Settings →
                        Developer Options → Sensor locations. Devices without coordinates stay off
                        the map.
                      </p>
                    )}

                    <div className="rounded-xl border border-info/30 bg-info/5 p-2.5 text-[10px] leading-relaxed text-muted-foreground">
                      <p className="font-black uppercase tracking-wider text-info">
                        Simulation environment
                      </p>
                      <p className="mt-0.5">
                        EnviroShield has no physical sensors installed. Every device listed here is
                        a SIMULATED DEVICE reporting from Renode or Cloud Simulation at a DEMO /
                        SIMULATION LOCATION, drawn with a dashed ring on the map. Readings are
                        simulations, never measurements from installed hardware.
                      </p>
                    </div>

                    {registeredDevices.map((device) => {
                      const latest = deviceTelemetry[device.device_id] ?? null;
                      const phase = devicePhase(latest, { online, now: Date.now() });
                      const reason = deviceUnmappedReason(device);
                      const hasCoords = device.latitude != null && device.longitude != null;
                      return (
                        <div
                          key={device.device_id}
                          className="rounded-xl border border-border bg-secondary/40 p-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-[11px] font-bold text-foreground">
                                {device.display_name}
                              </p>
                              <p className="truncate font-mono text-[10px] text-muted-foreground">
                                {device.device_id}
                              </p>
                            </div>
                            <div className="flex shrink-0 flex-col items-end gap-1">
                              <DeviceTypeBadge deviceType={deviceTypeOf(device)} />
                              <span
                                className={`rounded border px-1 text-[9px] font-black uppercase ${
                                  device.is_active
                                    ? "border-safe/40 bg-safe/10 text-safe"
                                    : "border-border bg-background/40 text-muted-foreground"
                                }`}
                              >
                                {device.is_active ? "Active" : "Inactive"}
                              </span>
                            </div>
                          </div>

                          <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
                            {hasCoords
                              ? `${device.latitude?.toFixed(5)}, ${device.longitude?.toFixed(5)}${
                                  device.location_description
                                    ? ` · ${device.location_description}`
                                    : ""
                                }`
                              : "No coordinates published — this device is not shown on the map."}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            Location updated {formatAge(device.last_location_at)}
                          </p>
                          {device.is_demo_location && (
                            <p className="mt-0.5 text-[10px] font-semibold text-warn">
                              DEMO / SIMULATION LOCATION — not a physical sensor installation.
                            </p>
                          )}

                          {reason && (
                            <p className="mt-1 text-[10px] font-semibold text-warn">{reason}</p>
                          )}

                          <div className="mt-1.5 space-y-1.5">
                            <SensorReadingGrid telemetry={latest} />
                            <SensorProvenance telemetry={latest} phase={phase} />
                          </div>

                          {hasCoords && (
                            <button
                              type="button"
                              onClick={() => {
                                mapRef?.focus(
                                  device.latitude as number,
                                  device.longitude as number,
                                  4,
                                );
                                selectSensor(device.device_id);
                              }}
                              className="mt-1.5 w-full rounded-lg border border-border py-1.5 text-[10px] font-bold text-foreground"
                            >
                              Show on map
                            </button>
                          )}
                        </div>
                      );
                    })}

                    {readingOnlyDevices.length > 0 && (
                      <>
                        <p className="pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                          Reading-only devices · location not published
                        </p>
                        {readingOnlyDevices.map((deviceId) => {
                          const latest = deviceTelemetry[deviceId] ?? null;
                          return (
                            <div
                              key={deviceId}
                              className="rounded-xl border border-dashed border-border p-2.5"
                            >
                              <p className="font-mono text-[11px] font-bold text-foreground">
                                {deviceId}
                              </p>
                              <p className="mt-0.5 text-[10px] leading-relaxed text-muted-foreground">
                                No location registered — this device reports readings but is not
                                plotted on the map.
                              </p>
                              <div className="mt-1.5 space-y-1.5">
                                <SensorReadingGrid telemetry={latest} />
                                <SensorProvenance
                                  telemetry={latest}
                                  phase={devicePhase(latest, { online, now: Date.now() })}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </>
                    )}

                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      Risk levels use the canonical thresholds in{" "}
                      <code>shared/risk_thresholds.json</code>. Coordinates are the ones an owner
                      entered for the device — never the viewer's phone GPS and never a shared
                      default. A simulated reading is labelled with its source and is not a physical
                      sensor measurement.
                    </p>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Detail({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: string | undefined;
}) {
  return (
    <div className="rounded-lg border border-border bg-secondary/40 px-2 py-1.5">
      <p className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`mt-0.5 font-semibold ${tone ?? "text-foreground"}`}>{value}</p>
    </div>
  );
}
