import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Droplets,
  Globe,
  Info,
  Layers,
  Locate,
  Map as MapIcon,
  Maximize2,
  Minus,
  Plus,
  Route as RouteIcon,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import MapCanvas, {
  DEFAULT_MAP_LAYERS,
  type HazardLayers,
  type MapCanvasHandle,
  type MapLayers,
  type MapViewMode,
} from "@/components/MapCanvas";
import StreetMap from "@/components/StreetMap";
import {
  BASE_ZONES,
  CITY,
  CITY_NAME,
  distanceM,
  isInsideOfflineMap,
  riskAt,
  type Place,
  type Zone,
} from "@/data/city";
import type { TelemetryPhase } from "@/lib/cloud-telemetry";
import { useI18n } from "@/lib/i18n";
import {
  formatLocalizedAge,
  localizePhaseShort,
  localizePlaceKind,
  localizeRiskLevel,
} from "@/lib/i18n-core";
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

const QUICK_SEARCH_ITEMS = [
  { query: "shelter", labelKey: "map.quick.shelter" as const },
  { query: "hospital", labelKey: "map.quick.hospital" as const },
  { query: "police", labelKey: "map.quick.police" as const },
  { query: "relief", labelKey: "map.quick.relief" as const },
  { query: "safe zone", labelKey: "map.quick.safeZone" as const },
  { query: "higher ground", labelKey: "map.quick.higherGround" as const },
];

const DEFAULT_LAYERS: HazardLayers = {
  flood: true,
  shelters: true,
  closures: true,
  sensors: true,
};

/** Why a registered device has no marker, or null when it is mapped. */
function deviceUnmappedReason(
  device: SensorDevice,
  t: ReturnType<typeof useI18n>["t"],
): string | null {
  if (device.latitude == null || device.longitude == null) return t("map.sensorUnmapped");
  if (!isInsideOfflineMap({ lat: device.latitude, lng: device.longitude })) {
    return t("map.sensorOutsideExtent");
  }
  if (!device.is_active) return t("common.inactive");
  return null;
}

const PHASE_DOT: Record<TelemetryPhase, string> = {
  live: "bg-safe",
  simulation: "bg-info",
  stale: "bg-warn",
  offline: "bg-danger",
  waiting: "bg-muted-foreground",
};

function scoreTone(score: number) {
  if (score >= 78) return "text-safe";
  if (score >= 50) return "text-warn";
  return "text-danger";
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
  const { t } = useI18n();
  const [mapRef, setMapRef] = useState<MapCanvasHandle | null>(null);
  const [layers, setLayers] = useState<HazardLayers>(DEFAULT_LAYERS);
  const [extraLayers, setExtraLayers] = useState<Pick<MapLayers, "buildings" | "terrain" | "water" | "roads">>({
    buildings: DEFAULT_MAP_LAYERS.buildings,
    terrain: DEFAULT_MAP_LAYERS.terrain,
    water: DEFAULT_MAP_LAYERS.water,
    roads: DEFAULT_MAP_LAYERS.roads,
  });
  const [layersOpen, setLayersOpen] = useState(false);
  const [viewMode, setViewMode] = useState<MapViewMode>("2d");
  // MapLibre 2D/3D canvas is the default so the app keeps working without internet.
  const [mapMode, setMapMode] = useState<"offline" | "street">("offline");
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
  const closures = useMemo(() => dataset?.closures ?? [], [dataset]);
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
    if (!originNode || !destination) return null;
    const goalNodeId =
      destination.nodeId ?? nearestGraphNode(CITY.nodes, destination.lat, destination.lng).id;
    return findSafeRoutes(graph, originNode.id, goalNodeId, 3);
  }, [graph, originNode, destination]);

  const effectiveMapLayers: MapLayers = useMemo(
    () => ({
      ...DEFAULT_MAP_LAYERS,
      ...extraLayers,
      zoneBoundaries: layers.flood,
      zoneColors: layers.flood,
      safeLocations: layers.shelters,
      evacuationCentres: layers.shelters,
      floodedRoads: layers.closures,
      gpsLocation: true,
    }),
    [extraLayers, layers],
  );

  const routes = routeResult?.routes ?? [];
  const activeRoute = routes[Math.min(routeIndex, Math.max(routes.length - 1, 0))] ?? null;
  const hazardWarnings = activeRoute ? routeHazardWarnings(activeRoute, zones) : [];

  // Frame the whole route (origin and destination) whenever one is selected.
  useEffect(() => {
    if (activeRoute) mapRef?.fitPoints(activeRoute.nodes);
  }, [activeRoute, mapRef]);

  const floodLevel = sensorLevel("flood", telemetry?.river_water_level_m, telemetry?.risk_level);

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
      label: t("map.layer.flood"),
      Icon: Droplets,
      level: floodLevel,
      detail: t("map.layer.floodZonesCount", { count: zones.length }),
      mapped: true,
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
    mapRef?.focus(place.lat, place.lng, 15);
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
              : t("map.sheltersSafeRoutes");

  const sheetSubtitle =
    selection?.type === "place"
      ? `${localizePlaceKind(selection.place.kind, t)}${
          selection.place.isOpen === false ? ` · ${t("common.closed").toLowerCase()}` : ""
        }${selectedDistance != null ? ` · ${selectedDistance} m` : ""}`
      : selection?.type === "zone"
        ? t("map.popupZoneSuffix", {
            risk:
              selection.zone.risk === "red"
                ? t("map.popupZoneRiskHigh")
                : selection.zone.risk === "yellow"
                  ? t("map.popupZoneRiskMedium")
                  : t("map.popupZoneRiskLow"),
          })
        : selection?.type === "closure"
          ? selection.closure.passable
            ? t("alerts.passable")
            : t("alerts.blocked")
          : selection?.type === "device"
            ? selectedDevice
              ? `${
                  deviceTypeOf(selectedDevice) === "simulated"
                    ? t("map.popupSimSensor")
                    : t("map.popupPhysSensor")
                } · ${deviceUnmappedReason(selectedDevice, t) ?? t("map.sensorMapped")}`
              : t("map.tab.sensor")
            : t("map.sheltersSafeRoutes");

  const tabs: { id: SheetTab; label: string }[] = [
    ...(selection ? [{ id: "details" as const, label: t("map.tab.details") }] : []),
    { id: "places", label: t("map.tab.places") },
    { id: "search", label: t("map.tab.search") },
    { id: "route", label: t("map.tab.route") },
    { id: "sensor", label: t("map.tab.sensor") },
  ];

  const locationNote = !navigationOrigin
    ? gpsOutsideOfflineMap
      ? t("map.gpsOutside")
      : locationState === "denied"
        ? t("map.gpsDenied")
        : t("map.gpsWaiting")
    : !livePosition
      ? t("map.usingLastKnown")
      : null;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-background sm:flex-row">
      <div className="relative min-h-0 flex-1">
        {mapMode === "street" ? (
          <StreetMap
            zones={zones}
            places={places}
            closures={closures}
            layers={layers}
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
            onPickPoint={handlePick}
            onSelectPlace={selectPlace}
            onSelectZone={selectZone}
            onSelectClosure={selectClosure}
            onSelectSensor={selectSensor}
            handleRef={setMapRef}
          />
        ) : (
          <MapCanvas
            zones={zones}
            edges={edges}
            places={places}
            buildings={CITY.buildings}
            layers={effectiveMapLayers}
            viewMode={viewMode}
            online={online}
            route={activeRoute}
            alternatives={routes.filter((r) => r.id !== activeRoute?.id)}
            destinationPlaceId={destination?.id ?? null}
            user={isInsideOfflineMap(navigationOrigin) ? navigationOrigin : null}
            userStale={!livePosition && Boolean(navigationOrigin)}
            manualPin={manualPin}
            pickMode={pickMode}
            selectedPlaceId={selectionPlace?.id ?? null}
            selectedZoneId={selection?.type === "zone" ? selection.zone.id : null}
            selectedRoadId={null}
            sensors={layers.sensors ? sensorMarkers : []}
            selectedSensorId={selection?.type === "device" ? selection.deviceId : null}
            onPickPoint={handlePick}
            onSelectPlace={(placeId) => {
              const found = places.find((item) => item.id === placeId);
              if (found) selectPlace(found);
            }}
            onSelectZone={(zoneId) => {
              const found = zones.find((item) => item.id === zoneId);
              if (found) selectZone(found);
            }}
            onSelectRoad={() => undefined}
            onSelectSensor={selectSensor}
            handleRef={setMapRef}
          />
        )}

        {/* Top bar: title, live state, layer controls */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 space-y-2 p-2.5">
          <div className="flex items-start gap-2">
            <div className="pointer-events-auto min-w-0 flex-1 rounded-2xl border border-border bg-card/92 px-3 py-2 shadow-lg backdrop-blur">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                  {t("map.title")}
                </p>
                <span className="flex shrink-0 items-center gap-1 rounded-full border border-border bg-secondary/70 px-1.5 py-0.5 text-[10px] font-bold text-foreground/80">
                  <span className={`h-1.5 w-1.5 rounded-full ${PHASE_DOT[telemetryPhase]}`} />
                  {localizePhaseShort(telemetryPhase, telemetry?.source, t)}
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
                    {t("map.inZone", { zone: originRisk.zone.name })}
                  </span>
                ) : originRisk ? (
                  <span className="rounded-full border border-safe/40 bg-safe/10 px-1.5 py-0.5 text-[10px] font-bold text-safe">
                    {t("map.outsideZones")}
                  </span>
                ) : (
                  <span className="text-[10px] font-semibold text-muted-foreground">
                    {t("map.noPositionFix")}
                  </span>
                )}
                <span className="text-[10px] font-semibold text-info">
                  {t("map.stats", {
                    places: places.length,
                    closures: closures.length,
                    sensors: sensorMarkers.length,
                  })}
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
                {t("map.layers")}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (navigationOrigin)
                    mapRef?.focus(navigationOrigin.lat, navigationOrigin.lng, 15.5);
                }}
                disabled={!navigationOrigin}
                aria-label={t("map.recentre")}
                className="flex h-9 items-center justify-center rounded-xl border border-border bg-card/92 px-2 text-foreground shadow-lg backdrop-blur transition-colors hover:bg-card disabled:opacity-40"
              >
                <Locate className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
            <div
              role="group"
              aria-label={t("map.title")}
              className="inline-flex max-w-full overflow-hidden rounded-xl border border-border bg-card/92 p-0.5 shadow-lg backdrop-blur"
            >
              <button
                type="button"
                aria-pressed={mapMode === "offline"}
                onClick={() => setMapMode("offline")}
                title={t("map.offlineMap")}
                className={`flex items-center gap-1 rounded-[0.6rem] px-2 py-1.5 text-[11px] font-bold transition-colors ${
                  mapMode === "offline"
                    ? "bg-primary text-primary-foreground"
                    : "text-foreground hover:bg-secondary"
                }`}
              >
                <MapIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{t("map.offlineMap")}</span>
              </button>
              <button
                type="button"
                aria-pressed={mapMode === "street"}
                onClick={() => setMapMode("street")}
                title={t("map.streetMap")}
                className={`flex items-center gap-1 rounded-[0.6rem] px-2 py-1.5 text-[11px] font-bold transition-colors ${
                  mapMode === "street"
                    ? "bg-primary text-primary-foreground"
                    : "text-foreground hover:bg-secondary"
                }`}
              >
                <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{t("map.streetMap")}</span>
              </button>
            </div>
            {mapMode === "offline" && (
            <button
              type="button"
              onClick={() => setViewMode((v) => (v === "2d" ? "3d" : "2d"))}
              aria-pressed={viewMode === "3d"}
              aria-label={`Switch to ${viewMode === "2d" ? "3D" : "2D"} view`}
              title={`Switch to ${viewMode === "2d" ? "3D" : "2D"} view`}
              className={`flex h-10 w-10 items-center justify-center rounded-xl border text-[11px] font-black uppercase shadow-lg backdrop-blur transition-colors ${
                viewMode === "3d"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card/92 text-foreground hover:bg-card"
              }`}
            >
              {viewMode}
            </button>
          )}
          {mapMode === "street" && (
              <span className="rounded-lg border border-border bg-card/92 px-2 py-1 text-[9px] font-semibold text-muted-foreground shadow-lg backdrop-blur">
                {t("map.tilesNeedInternet")}
              </span>
            )}
          </div>

          {layersOpen && (
            <div className="pointer-events-auto max-h-[calc(100dvh-14rem)] overflow-y-auto rounded-2xl border border-border bg-card/95 p-3 shadow-xl backdrop-blur sm:max-w-md">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  {t("map.hazardLayers")}
                </p>
                <button
                  type="button"
                  onClick={() => setLayersOpen(false)}
                  aria-label={t("map.closeLayers")}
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
                              {localizeRiskLevel(level, t)}
                            </span>
                          ) : (
                            <span className="rounded border border-border px-1 text-[9px] font-bold text-muted-foreground">
                              {t("common.noDataCaps")}
                            </span>
                          )}
                          <span className="text-[9px] text-muted-foreground">
                            {mapped ? detail : t("map.layer.pointShort")}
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

              <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 gap-1.5">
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
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{" "}
                  <span className="truncate">{t("map.layer.shelters")}</span>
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
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{" "}
                  <span className="truncate">{t("map.layer.closures")}</span>
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={layers.sensors}
                  onClick={() =>
                    setLayers((current) => ({ ...current, sensors: !current.sensors }))
                  }
                  className={`col-span-2 sm:col-span-1 flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[10px] font-bold ${
                    layers.sensors
                      ? "border-border bg-secondary/70 text-foreground"
                      : "border-border/70 text-muted-foreground"
                  }`}
                >
                  <Activity className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{" "}
                  <span className="truncate">{t("map.layer.sensors")}</span>
                </button>
              </div>

              {mapMode === "offline" && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    View
                  </span>
                  {(["2d", "3d"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={viewMode === mode}
                      onClick={() => setViewMode(mode)}
                      className={`rounded-lg border px-2 py-0.5 text-[10px] font-bold uppercase ${
                        viewMode === mode
                          ? "border-primary bg-primary/15 text-primary"
                          : "border-border text-muted-foreground"
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                  {(
                    [
                      ["terrain", "Terrain DEM"],
                      ["buildings", "Buildings"],
                      ["water", "Water"],
                      ["roads", "Roads"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={extraLayers[key]}
                      onClick={() =>
                        setExtraLayers((cur) => ({ ...cur, [key]: !cur[key] }))
                      }
                      className={`rounded-lg border px-2 py-0.5 text-[10px] font-bold ${
                        extraLayers[key]
                          ? "border-border bg-secondary/70 text-foreground"
                          : "border-border/70 text-muted-foreground opacity-60"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              <p className="mt-2 border-t border-border pt-2 text-[10px] leading-relaxed text-muted-foreground">
                {mapMode === "street" ? `${t("map.layersStreetNote")} ` : null}
                {t("map.layersBaseNote")}
              </p>
            </div>
          )}
        </div>

        {/* Right-hand map controls */}
        <div className="absolute bottom-3 right-2.5 z-20 flex flex-col gap-1.5">
          {mapMode === "offline" && (
            <button
              type="button"
              onClick={() => setViewMode((v) => (v === "2d" ? "3d" : "2d"))}
              aria-pressed={viewMode === "3d"}
              aria-label={`Switch to ${viewMode === "2d" ? "3D" : "2D"} view`}
              title={`Switch to ${viewMode === "2d" ? "3D" : "2D"} view`}
              className={`flex h-10 w-10 items-center justify-center rounded-xl border text-[11px] font-black uppercase shadow-lg backdrop-blur transition-colors ${
                viewMode === "3d"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card/92 text-foreground hover:bg-card"
              }`}
            >
              {viewMode}
            </button>
          )}
          {mapMode === "street" && (
            <button
              type="button"
              onClick={() => mapRef?.fitMarkers?.()}
              aria-label={t("map.fitMarkers")}
              title={t("map.fitMarkers")}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-card/92 text-foreground shadow-lg backdrop-blur transition-colors hover:bg-card"
            >
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setPickMode((value) => !value)}
            aria-pressed={pickMode}
            aria-label={t("map.setPosition")}
            title={t("map.setPosition")}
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
              aria-label={t("map.zoomIn")}
              className="flex h-10 w-10 items-center justify-center text-foreground hover:bg-secondary"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="block h-px bg-border" />
            <button
              type="button"
              onClick={() => mapRef?.zoomOut()}
              aria-label={t("map.zoomOut")}
              className="flex h-10 w-10 items-center justify-center text-foreground hover:bg-secondary"
            >
              <Minus className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Legend */}
        <div className="pointer-events-none absolute bottom-3 left-2.5 z-20 hidden rounded-xl border border-border bg-card/92 p-2 text-[10px] text-foreground shadow-lg backdrop-blur sm:block">
          <p className="mb-1 font-bold uppercase tracking-wider text-muted-foreground">
            {t("map.legend")}
          </p>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-risk-red" />
            <span>{t("map.legend.high")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-risk-yellow" />
            <span>{t("map.legend.moderate")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-risk-green" />
            <span>{t("map.legend.safer")}</span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 border-t border-border pt-1">
            <span className="h-2 w-2 rotate-45 bg-risk-red" />
            <span>{t("map.legend.closure")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-muted-foreground" />
            <span>{t("map.legend.physicalSensor")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border border-dashed border-info" />
            <span>{t("map.legend.simulatedDevice")}</span>
          </div>
        </div>

        {pickMode && (
          <div className="pointer-events-none absolute inset-x-0 top-1/2 z-20 flex justify-center px-3">
            <span className="rounded-full bg-primary px-3 py-1 text-center text-[11px] font-bold text-primary-foreground shadow-lg">
              {t("map.pickBanner")}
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
                {selection ? t("map.selected") : t("map.safeNavigation")}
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
                <RouteIcon className="h-3.5 w-3.5" aria-hidden="true" /> {t("map.routeButton")}
              </button>
            )}

            <button
              type="button"
              onClick={() => setSheetOpen((open) => !open)}
              aria-label={sheetOpen ? t("common.close") : t("map.openDetailsPanel")}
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
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={clearSelection}
                          aria-label={t("common.clear")}
                          className="rounded-lg border border-border p-1.5 text-muted-foreground hover:text-foreground"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {selection.type === "place" && (
                      <>
                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <Detail
                            label={t("map.type")}
                            value={localizePlaceKind(selection.place.kind, t)}
                          />
                          <Detail
                            label={t("map.status")}
                            value={
                              selection.place.isOpen === false
                                ? t("common.closed")
                                : selection.place.isOpen === true
                                  ? t("common.open")
                                  : t("common.notReported")
                            }
                            tone={selection.place.isOpen === false ? "text-danger" : undefined}
                          />
                          <Detail
                            label={t("map.capacity")}
                            value={
                              selection.place.capacity != null
                                ? `${selection.place.occupancy ?? "—"} / ${selection.place.capacity}`
                                : t("common.notReported")
                            }
                          />
                          <Detail
                            label={t("map.distance")}
                            value={
                              selectedDistance != null ? `${selectedDistance} m` : t("map.noOrigin")
                            }
                          />
                        </div>

                        <div className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed">
                          <p className="font-bold text-foreground">{t("map.dataSource")}</p>
                          <p className="text-muted-foreground">
                            {selectedShelter
                              ? `${selectedShelter.source} · ${formatLocalizedAge(selectedShelter.updated_at, t)}`
                              : t("map.popupDemoPlace")}
                          </p>
                          {selectedShelter?.contact && (
                            <p className="mt-1 text-muted-foreground">
                              {t("profile.phone")}:{" "}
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
                            {t("map.findSafeRoute")}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              mapRef?.focus(selection.place.lat, selection.place.lng, 15.5)
                            }
                            className="rounded-xl border border-border px-3 py-2.5 text-xs font-bold text-foreground"
                          >
                            {t("map.zoom")}
                          </button>
                        </div>
                        <p className="text-[10px] leading-relaxed text-muted-foreground">
                          {t("map.placeRouteDisclaimer")}
                        </p>
                      </>
                    )}

                    {selection.type === "zone" && (
                      <>
                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <Detail
                            label={t("map.floodRisk")}
                            value={
                              selection.zone.risk === "red"
                                ? localizeRiskLevel("HIGH", t)
                                : selection.zone.risk === "yellow"
                                  ? localizeRiskLevel("MODERATE", t)
                                  : localizeRiskLevel("NORMAL", t)
                            }
                            tone={
                              selection.zone.risk === "red"
                                ? "text-danger"
                                : selection.zone.risk === "yellow"
                                  ? "text-warn"
                                  : "text-safe"
                            }
                          />
                          <Detail
                            label={t("map.reported")}
                            value={formatLocalizedAge(selection.zone.reportedAt, t)}
                          />
                        </div>
                        <div className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed">
                          <p className="font-bold text-foreground">{t("map.reportedCondition")}</p>
                          <p className="text-muted-foreground">
                            {selection.zone.reason || t("map.noReasonRecorded")}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            {t("common.source")}: {selection.zone.source}
                          </p>
                        </div>
                        <p className="text-[10px] leading-relaxed text-muted-foreground">
                          {t("map.popupZoneDisclaimer", { source: selection.zone.source })}
                        </p>
                      </>
                    )}

                    {selection.type === "closure" && (
                      <>
                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <Detail
                            label={t("map.status")}
                            value={
                              selection.closure.passable
                                ? t("alerts.passable")
                                : t("alerts.blocked")
                            }
                            tone={selection.closure.passable ? "text-warn" : "text-danger"}
                          />
                          <Detail
                            label={t("map.reported")}
                            value={formatLocalizedAge(selection.closure.reported_at, t)}
                          />
                        </div>
                        <div className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed">
                          <p className="font-bold text-foreground">{t("map.reason")}</p>
                          <p className="text-muted-foreground">
                            {selection.closure.reason || t("map.noReasonRecorded")}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            {t("common.source")}: {selection.closure.source}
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
                            {selectedDevice.is_active ? t("common.active") : t("common.inactive")}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <Detail label={t("map.deviceId")} value={selectedDevice.device_id} />
                          <Detail
                            label={t("map.deviceType")}
                            value={
                              deviceTypeOf(selectedDevice) === "simulated"
                                ? t("map.simulated")
                                : t("map.physical")
                            }
                            tone={
                              deviceTypeOf(selectedDevice) === "simulated"
                                ? "text-info"
                                : "text-safe"
                            }
                          />
                          <Detail
                            label={t("map.coordinates")}
                            value={
                              selectedDevice.latitude != null && selectedDevice.longitude != null
                                ? `${selectedDevice.latitude.toFixed(5)}, ${selectedDevice.longitude.toFixed(5)}`
                                : t("map.notPublished")
                            }
                          />
                          <Detail
                            label={t("map.locationUpdated")}
                            value={formatLocalizedAge(selectedDevice.last_location_at, t)}
                          />
                        </div>

                        <div className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed">
                          <p className="font-bold text-foreground">
                            {t("map.locationDescription")}
                          </p>
                          <p className="text-muted-foreground">
                            {selectedDevice.location_description || t("map.noDescriptionRecorded")}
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

                        {deviceUnmappedReason(selectedDevice, t) ? (
                          <p className="rounded-xl border border-warn/30 bg-warn/10 p-2 text-[10px] leading-relaxed text-warn">
                            {t("map.unmappedNotice", {
                              reason: deviceUnmappedReason(selectedDevice, t) ?? "",
                            })}
                          </p>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              mapRef?.focus(
                                selectedDevice.latitude as number,
                                selectedDevice.longitude as number,
                                15.5,
                              )
                            }
                            className="w-full rounded-xl border border-border py-2 text-[11px] font-bold text-foreground"
                          >
                            {t("map.zoomToDevice")}
                          </button>
                        )}

                        <p className="text-[10px] leading-relaxed text-muted-foreground">
                          {t("map.deviceOwnerNote")}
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
                            {t("map.quickEvacuation")}
                          </span>
                          <h4 className="truncate text-sm font-bold text-foreground">
                            {nearestSafeZone.name}
                          </h4>
                          <p className="text-[11px] text-muted-foreground">
                            {localizePlaceKind(nearestSafeZone.kind, t)} ·{" "}
                            {t("map.mStraightLine", {
                              m: Math.round(distanceM(navigationOrigin, nearestSafeZone)),
                            })}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-xl bg-primary px-2.5 py-1.5 text-[11px] font-bold text-primary-foreground">
                          {t("map.navigate")}
                        </span>
                      </button>
                    )}

                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                      {t("map.recommendedDestinations")}
                    </p>

                    {recommendations.length === 0 && (
                      <p className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] text-muted-foreground">
                        {navigationOrigin
                          ? t("map.noSafeDestinationRanked")
                          : t("map.waitingPositionRank")}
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
                            {localizePlaceKind(place.kind, t)}
                            {place.isOpen === false
                              ? ` · ${t("common.closed").toLowerCase()}`
                              : ""}{" "}
                            · {t("map.kmOnFoot", { km: (route.distanceM / 1000).toFixed(1) })}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <span className={`text-base font-bold ${scoreTone(route.safetyScore)}`}>
                            {route.safetyScore}
                          </span>
                          <p className="text-[9px] text-muted-foreground">{t("map.safetyLabel")}</p>
                        </div>
                      </button>
                    ))}

                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      {dataset?.shelters.length
                        ? t("map.sheltersSyncedNote", {
                            count: dataset.shelters.length,
                            source: dataset.shelters[0]?.source ?? t("common.unknown"),
                          })
                        : t("map.sheltersOfflineNote")}{" "}
                      {!online && t("map.sheltersNoNetworkNote")}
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
                        placeholder={t("map.searchPlaceholder")}
                        aria-label={t("map.searchPlaceholder")}
                        className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          aria-label={t("common.clear")}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {QUICK_SEARCH_ITEMS.map((chip) => (
                        <button
                          key={chip.query}
                          type="button"
                          onClick={() => setSearchQuery(chip.query)}
                          className="rounded-lg border border-border bg-secondary/50 px-2 py-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground"
                        >
                          {t(chip.labelKey)}
                        </button>
                      ))}
                    </div>

                    {searchResults.length === 0 ? (
                      <p className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] text-muted-foreground">
                        {searchQuery.trim() ? t("map.noMatchingPlace") : t("map.searchHint")}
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
                              {localizePlaceKind(place.kind, t)}
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] font-bold text-primary">
                            {t("map.detailsArrow")}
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
                        {t("map.pickPlaceHint")}
                      </p>
                    )}

                    {destination && !activeRoute && (
                      <p className="rounded-xl border border-warn/30 bg-warn/10 p-2.5 text-[11px] text-warn">
                        {t("map.routeUnsafe", { name: destination.name })}
                      </p>
                    )}

                    {activeRoute && destination && (
                      <>
                        <div className="rounded-xl border border-border bg-secondary/40 p-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                                {t("map.destination")}
                              </p>
                              <h4 className="truncate text-sm font-bold text-foreground">
                                {destination.name}
                              </h4>
                              <p className="text-[11px] text-muted-foreground">
                                {t("map.onFootWalk", {
                                  km: (activeRoute.distanceM / 1000).toFixed(2),
                                  mins: activeRoute.walkMinutes,
                                })}
                              </p>
                            </div>
                            <div className="shrink-0 text-right">
                              <span
                                className={`text-xl font-bold ${scoreTone(activeRoute.safetyScore)}`}
                              >
                                {activeRoute.safetyScore}
                              </span>
                              <p className="text-[10px] text-muted-foreground">
                                {activeRoute.level === "safe"
                                  ? t("map.routeSafestAvailable")
                                  : activeRoute.level === "caution"
                                    ? t("map.routeUseCaution")
                                    : t("map.routeDangerous")}
                              </p>
                            </div>
                          </div>

                          {routeResult?.compromised && (
                            <p className="mt-2 rounded-lg border border-danger/30 bg-danger/10 p-2 text-[11px] leading-relaxed text-danger">
                              {t("map.routeCompromised")}
                            </p>
                          )}

                          {hazardWarnings.length > 0 && (
                            <p className="mt-2 rounded-lg border border-danger/30 bg-danger/10 p-2 text-[11px] leading-relaxed text-danger">
                              {t("map.intersectsZones", {
                                zones: hazardWarnings.map((warning) => warning.zone).join(", "),
                              })}
                            </p>
                          )}

                          {activeRoute.floodedRoads.length > 0 && (
                            <p className="mt-2 text-[10px] text-muted-foreground">
                              {t("map.floodedSegments", {
                                roads: activeRoute.floodedRoads.join(", "),
                              })}
                            </p>
                          )}
                          {activeRoute.unsafeBridges.length > 0 && (
                            <p className="mt-1 text-[10px] text-muted-foreground">
                              {t("map.unsafeBridges", {
                                bridges: activeRoute.unsafeBridges.join(", "),
                              })}
                            </p>
                          )}
                        </div>

                        {routes.length > 1 && (
                          <div className="space-y-1.5">
                            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                              {t("map.routeOptions")}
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
                                    {index === 0 ? t("map.safest") : t("map.altRoute", { index })}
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
                            onClick={() => mapRef?.focus(destination.lat, destination.lng, 15)}
                            className="flex-1 rounded-xl border border-border py-2 text-[11px] font-bold text-foreground"
                          >
                            {t("map.centreOnDestination")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDestination(null);
                              setRouteIndex(0);
                            }}
                            className="rounded-xl border border-border px-3 py-2 text-[11px] font-bold text-muted-foreground"
                          >
                            {t("common.clear")}
                          </button>
                        </div>

                        <p className="text-[10px] leading-relaxed text-muted-foreground">
                          {t("map.routeFooterEstimate", {
                            mins: Math.max(1, Math.round(activeRoute.distanceM / 75)),
                          })}
                        </p>
                      </>
                    )}
                  </div>
                )}

                {tab === "sensor" && (
                  <div className="space-y-2.5">
                    {sensorRegistry.missingRegistry && (
                      <div className="rounded-xl border border-warn/40 bg-warn/10 p-2.5 text-[11px] leading-relaxed text-warn">
                        <p className="font-bold">{t("map.registryNotInstalledTitle")}</p>
                        <p className="mt-1">
                          {t("map.registryNotInstalledBody", {
                            migration: SENSOR_REGISTRY_MIGRATION,
                          })}
                        </p>
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                        {t("map.registeredDevices")}
                      </p>
                      <span className="rounded-full border border-border bg-secondary/60 px-1.5 py-0.5 text-[9px] font-bold text-foreground/80">
                        {t("map.mappedCount", {
                          mapped: sensorMarkers.length,
                          total: registeredDevices.length,
                        })}
                      </span>
                    </div>

                    {sensorRegistry.error && !sensorRegistry.missingRegistry && (
                      <p className="rounded-xl border border-danger/30 bg-danger/10 p-2 text-[10px] leading-relaxed text-danger">
                        {t("map.registryLoadError", { error: sensorRegistry.error })}
                      </p>
                    )}

                    {registeredDevices.length === 0 && !sensorRegistry.loading && (
                      <p className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
                        {t("map.noRegisteredDevices")}
                      </p>
                    )}

                    <div className="rounded-xl border border-info/30 bg-info/5 p-2.5 text-[10px] leading-relaxed text-muted-foreground">
                      <p className="font-black uppercase tracking-wider text-info">
                        {t("settings.simEnvTitle")}
                      </p>
                      <p className="mt-0.5">{t("map.sensorTabSimNote")}</p>
                    </div>

                    {registeredDevices.map((device) => {
                      const latest = deviceTelemetry[device.device_id] ?? null;
                      const phase = devicePhase(latest, { online, now: Date.now() });
                      const reason = deviceUnmappedReason(device, t);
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
                                {device.is_active ? t("common.active") : t("common.inactive")}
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
                              : t("map.noCoordsNotPlotted")}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {t("sensorManager.locationUpdated", {
                              age: formatLocalizedAge(device.last_location_at, t),
                            })}
                          </p>
                          {device.is_demo_location && (
                            <p className="mt-0.5 text-[10px] font-semibold text-warn">
                              {t("sensor.demoLocationTitle")}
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
                                  15.5,
                                );
                                selectSensor(device.device_id);
                              }}
                              className="mt-1.5 w-full rounded-lg border border-border py-1.5 text-[10px] font-bold text-foreground"
                            >
                              {t("map.showOnMap")}
                            </button>
                          )}
                        </div>
                      );
                    })}

                    {readingOnlyDevices.length > 0 && (
                      <>
                        <p className="pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                          {t("map.readingOnlyTitle")}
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
                                {t("map.readingOnlyBody")}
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
                      {t("map.thresholdsFooter")}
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
