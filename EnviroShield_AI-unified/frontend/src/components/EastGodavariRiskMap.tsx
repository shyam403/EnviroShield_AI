import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import {
  AlertTriangle,
  Crosshair,
  Loader2,
  Map as MapIcon,
  Navigation,
  Phone,
  RefreshCw,
  Route as RouteIcon,
  ShieldAlert,
} from "lucide-react";

import type { EastGodavariMapCanvasProps, EastGodavariMapLayers } from "@/components/EastGodavariRiskMapCanvas";
import type { RouteOrigin } from "@/lib/east-godavari-routing";
import {
  formatRouteDistance,
  formatRouteDuration,
  planEvacuationRoutes,
} from "@/lib/east-godavari-routing";
import type { LocationsResponse, EvacuationResponse } from "@/lib/risk-prediction";
import type { PlannedRoute as PlannedRouteType } from "@/lib/east-godavari-routing";
import { facilityGlyph, facilityLabel, formatNumber, riskTone } from "@/lib/risk-ui";

type MapComponent = ComponentType<EastGodavariMapCanvasProps>;

export interface EastGodavariRiskMapProps {
  geodata: EvacuationResponse;
  locationsData: LocationsResponse | null;
  selectedLocationId: string | null;
  onSelectLocation: (locationId: string) => void;
  livePosition?: { lat: number; lng: number } | null | undefined;
  fallbackPosition?: { lat: number; lng: number } | null | undefined;
}

interface GpsOrigin {
  lat: number;
  lng: number;
  label: string;
  accuracyM: number | null;
}

const DEFAULT_LAYERS: EastGodavariMapLayers = {
  risk: true,
  hospitals: true,
  candidateSites: true,
  services: true,
  routes: true,
};

const FACILITY_COLORS: Record<string, string> = {
  hospital: "#2563eb",
  clinic: "#2563eb",
  school: "#d97706",
  community_centre: "#d97706",
  shelter: "#0f766e",
  police: "#475569",
  fire_station: "#b91c1c",
};

function layerVisible(facility: EvacuationResponse["facilities"][number], layers: EastGodavariMapLayers): boolean {
  if (facility.kind === "hospital" || facility.kind === "clinic") return layers.hospitals;
  if (facility.evacuation_candidate) return layers.candidateSites;
  return layers.services;
}

function OfflineSchematic({
  geodata,
  locationsData,
  selectedLocationId,
  activeRoute,
  alternativeRoute,
  layers,
  onSelectLocation,
}: {
  geodata: EvacuationResponse;
  locationsData: LocationsResponse | null;
  selectedLocationId: string | null;
  activeRoute: PlannedRouteType | null;
  alternativeRoute: PlannedRouteType | null;
  layers: EastGodavariMapLayers;
  onSelectLocation: (locationId: string) => void;
}) {
  const width = 920;
  const height = 660;
  const pad = 54;
  const bounds = geodata.bounds;
  const project = (lat: number, lng: number): [number, number] => {
    const x = pad + ((lng - bounds.min_lng) / (bounds.max_lng - bounds.min_lng)) * (width - pad * 2);
    const y = pad + ((bounds.max_lat - lat) / (bounds.max_lat - bounds.min_lat)) * (height - pad * 2);
    return [x, y];
  };
  const riskById = new Map((locationsData?.locations ?? []).map((item) => [item.id, item]));
  const townNodes = geodata.nodes.filter((node) => node.kind === "town");
  const visibleFacilities = geodata.facilities.filter((facility) => layerVisible(facility, layers));
  const polylinePoints = (geometry: Array<[number, number]>) =>
    geometry.map(([lat, lng]) => project(lat, lng).join(",")).join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-full w-full bg-[#0f1c25] text-slate-100"
      role="img"
      aria-label="Offline schematic map of East Godavari towns, facilities and evacuation routes"
    >
      <defs>
        <pattern id="eg-grid" width="46" height="46" patternUnits="userSpaceOnUse">
          <path d="M 46 0 L 0 0 0 46" fill="none" stroke="rgba(148,163,184,0.12)" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width={width} height={height} fill="url(#eg-grid)" />
      <text x={24} y={30} fill="#cbd5e1" fontSize="13" fontWeight="700">
        East Godavari offline schematic — bundled town, facility and OSRM route geometry
      </text>
      <text x={24} y={48} fill="#94a3b8" fontSize="10.5">
        Not to scale. Town circles show model risk, not inundation boundaries. No map tiles are used offline.
      </text>

      {geodata.edges.map((edge) => (
        <polyline
          key={edge.id}
          points={polylinePoints(edge.geometry)}
          fill="none"
          stroke="rgba(148,163,184,0.28)"
          strokeWidth={1.4}
        />
      ))}

      {layers.routes && alternativeRoute && alternativeRoute.geometry.length > 1 && (
        <polyline
          points={polylinePoints(alternativeRoute.geometry)}
          fill="none"
          stroke="#94a3b8"
          strokeWidth={4}
          strokeDasharray="9 8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {layers.routes && activeRoute && activeRoute.geometry.length > 1 && (
        <polyline
          points={polylinePoints(activeRoute.geometry)}
          fill="none"
          stroke="#2dd4bf"
          strokeWidth={6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}

      {visibleFacilities.map((facility) => {
        const [x, y] = project(facility.lat, facility.lng);
        const color = FACILITY_COLORS[facility.kind] ?? "#64748b";
        return (
          <g key={facility.id}>
            <title>{`${facility.name} (${facilityLabel(facility.kind)})`}</title>
            <rect x={x - 7} y={y - 7} width={14} height={14} rx={4} fill={color} stroke="#f8fafc" strokeWidth={1.2} />
            <text x={x} y={y + 3.5} textAnchor="middle" fontSize="8" fontWeight="800" fill="#ffffff">
              {facilityGlyph(facility.kind)}
            </text>
          </g>
        );
      })}

      {layers.risk &&
        townNodes.map((node) => {
          const location = riskById.get(node.town_id);
          const tone = riskTone(location?.today?.risk_level ?? null);
          const [x, y] = project(node.lat, node.lng);
          const selected = selectedLocationId === node.town_id;
          return (
            <g
              key={node.id}
              onClick={() => onSelectLocation(node.town_id)}
              className="cursor-pointer"
              role="button"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") onSelectLocation(node.town_id);
              }}
            >
              <title>
                {`${node.name}: ${location?.today ? `${location.today.risk_level} risk (${location.today.probability_percent.toFixed(1)}%)` : "live forecast unavailable"}`}
              </title>
              {selected && <circle cx={x} cy={y} r={17} fill="none" stroke="#f8fafc" strokeWidth={1.5} opacity={0.75} />}
              <circle cx={x} cy={y} r={10} fill={tone.hex} stroke="#f8fafc" strokeWidth={2} />
              <text x={x} y={y - 15} textAnchor="middle" fontSize="11.5" fontWeight="700" fill="#f8fafc">
                {node.name}
              </text>
              <text x={x} y={y + 25} textAnchor="middle" fontSize="9.5" fill="#cbd5e1">
                {location?.today
                  ? `${location.today.risk_level} · ${location.today.probability_percent.toFixed(1)}%`
                  : "Forecast unavailable"}
              </text>
            </g>
          );
        })}
    </svg>
  );
}

function RouteCard({
  route,
  selected,
  onSelect,
}: {
  route: PlannedRouteType;
  selected: boolean;
  onSelect: () => void;
}) {
  const tone = riskTone(route.maxRiskLevel);
  const roadLabels = route.edges
    .map((edge) => (edge.road_names.length ? edge.road_names.slice(0, 3).join(" / ") : "Unnamed road segment"))
    .filter((value, index, array) => array.indexOf(value) === index)
    .slice(0, 6);

  return (
    <article
      className={`rounded-2xl border p-3 transition ${
        selected ? "border-primary/70 bg-primary/10 shadow-sm" : "border-border bg-background/60 hover:bg-secondary/60"
      }`}
    >
      <button type="button" onClick={onSelect} className="w-full text-left" aria-pressed={selected}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-xs font-bold text-foreground">{route.destinationName}</p>
            <p className="mt-0.5 text-[10.5px] text-muted-foreground">
              {facilityLabel(route.destinationKind)}
              {route.destinationCandidate ? " · candidate evacuation site" : " · emergency service"}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            {route.isAlternative && (
              <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                Alternative path
              </span>
            )}
            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${tone.badge}`}>
              {route.maxRiskLevel ? `${route.maxRiskLevel} crossing` : "Risk n/a"}
            </span>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-semibold text-foreground">
          <span>{formatRouteDistance(route.distanceM)}</span>
          <span className="text-muted-foreground">·</span>
          <span>{formatRouteDuration(route.durationS)}</span>
          <span className="text-muted-foreground">·</span>
          <span className="text-muted-foreground">
            {route.nodes.length} network points · {route.edges.length} road edges
          </span>
        </div>
      </button>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {route.riskLevels.map((item) => (
          <span
            key={item.locationId}
            className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold ${riskTone(item.level).badge}`}
          >
            {item.name}: {item.level} {item.probabilityPercent.toFixed(1)}%
          </span>
        ))}
      </div>

      {route.warnings.length > 0 && (
        <details className="mt-2 text-[10.5px] text-muted-foreground">
          <summary className="cursor-pointer select-none font-semibold text-warn">
            {route.warnings.length} route warning{route.warnings.length === 1 ? "" : "s"}
          </summary>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 leading-relaxed">
            {route.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </details>
      )}

      <details className="mt-1.5 text-[10.5px] text-muted-foreground">
        <summary className="cursor-pointer select-none font-semibold text-foreground">Route segments</summary>
        <ol className="mt-1.5 space-y-1">
          {route.edges.map((edge, index) => (
            <li key={`${route.id}-${edge.id}-${index}`} className="flex justify-between gap-2">
              <span className="min-w-0">
                {index + 1}. {edge.road_names.length ? edge.road_names.slice(0, 2).join(" / ") : "Road segment without name"}
                {edge.indicative_only ? " (indicative line)" : ""}
              </span>
              <span className="shrink-0 font-semibold text-foreground">{formatRouteDistance(edge.distance_m)}</span>
            </li>
          ))}
        </ol>
        {roadLabels.length > 0 && (
          <p className="mt-1.5 text-[10px] text-muted-foreground/80">
            OSRM road names on this route: {roadLabels.join(" · ")}
          </p>
        )}
      </details>
    </article>
  );
}

export default function EastGodavariRiskMap({
  geodata,
  locationsData,
  selectedLocationId,
  onSelectLocation,
  livePosition,
  fallbackPosition,
}: EastGodavariRiskMapProps) {
  const [mapView, setMapView] = useState<"street" | "offline">("street");
  const [MapComponent, setMapComponent] = useState<MapComponent | null>(null);
  const [mapLoadFailed, setMapLoadFailed] = useState(false);
  const [mapAttempt, setMapAttempt] = useState(0);
  const [layers, setLayers] = useState<EastGodavariMapLayers>(DEFAULT_LAYERS);
  const [originMode, setOriginMode] = useState<"town" | "gps">("town");
  const [originTownId, setOriginTownId] = useState<string>(selectedLocationId ?? "rajamahendravaram");
  const [gpsOrigin, setGpsOrigin] = useState<GpsOrigin | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [activeRouteId, setActiveRouteId] = useState<string | null>(null);
  const originTouched = useRef(false);

  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setMapView("offline");
    }
  }, []);

  useEffect(() => {
    if (mapView !== "street") return;
    let cancelled = false;
    setMapLoadFailed(false);
    import("@/components/EastGodavariRiskMapCanvas")
      .then((module) => {
        if (!cancelled) setMapComponent(() => module.default);
      })
      .catch(() => {
        if (!cancelled) {
          setMapLoadFailed(true);
          setMapView("offline");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mapView, mapAttempt]);

  useEffect(() => {
    if (originTouched.current) return;
    if (selectedLocationId) setOriginTownId(selectedLocationId);
  }, [selectedLocationId]);

  const selectedLocation = locationsData?.locations.find((item) => item.id === selectedLocationId) ?? null;
  const selectedTownName = selectedLocation?.name ?? "selected town";

  const originInput: RouteOrigin = useMemo(() => {
    if (originMode === "gps" && gpsOrigin) {
      return {
        lat: gpsOrigin.lat,
        lng: gpsOrigin.lng,
        label: gpsOrigin.label,
        accuracyM: gpsOrigin.accuracyM,
        source: "gps",
      };
    }
    return {
      nodeId: `town:${originTownId}`,
      label: geodata.towns.find((town) => town.location_id === originTownId)?.name ?? originTownId,
      source: "town",
    };
  }, [originMode, gpsOrigin, originTownId, geodata.towns]);

  const routePlan = useMemo(
    () => planEvacuationRoutes(geodata, locationsData, originInput),
    [geodata, locationsData, originInput],
  );
  const routeKey = routePlan.routes.map((route) => route.id).join("|");

  useEffect(() => {
    setActiveRouteId(routePlan.routes[0]?.id ?? null);
  }, [routeKey]);

  const activeRoute = routePlan.routes.find((route) => route.id === activeRouteId) ?? routePlan.routes[0] ?? null;
  const alternativeRoute =
    activeRoute && activeRoute.isAlternative
      ? null
      : routePlan.routes.find(
          (route) => route.isAlternative && route.destinationId === activeRoute?.destinationId,
        ) ?? null;

  const originCandidates = useMemo(() => {
    if (!routePlan.origin) return [];
    const townId = routePlan.origin.node.town_id;
    return geodata.facilities.filter((facility) => facility.town_id === townId && facility.evacuation_candidate);
  }, [geodata.facilities, routePlan.origin]);

  const applyDeviceLocation = () => {
    setOriginMode("gps");
    setGpsError(null);
    if (livePosition) {
      setGpsOrigin({ lat: livePosition.lat, lng: livePosition.lng, label: "Live device GPS", accuracyM: null });
      return;
    }
    if (fallbackPosition) {
      setGpsOrigin({
        lat: fallbackPosition.lat,
        lng: fallbackPosition.lng,
        label: "Last known device location",
        accuracyM: null,
      });
      return;
    }
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsOrigin(null);
      setGpsError("This device does not provide a GPS location. Choose a town centre instead.");
      return;
    }
    setGpsBusy(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGpsBusy(false);
        setGpsOrigin({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          label: "Live device GPS",
          accuracyM: position.coords.accuracy ?? null,
        });
      },
      (error) => {
        setGpsBusy(false);
        setGpsOrigin(null);
        setGpsError(
          error.code === error.PERMISSION_DENIED
            ? "Location permission was denied. Allow location access or choose a town centre."
            : "A GPS fix is not available right now. Choose a town centre instead.",
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  };

  const toggleLayer = (key: keyof EastGodavariMapLayers) => {
    setLayers((current) => ({ ...current, [key]: !current[key] }));
  };

  const canvasProps: EastGodavariMapCanvasProps = {
    geodata,
    locationsData,
    selectedLocationId,
    activeRoute,
    alternativeRoute,
    layers,
    onSelectLocation,
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border bg-secondary/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
        <span className="font-bold text-foreground">Map scope: </span>
        Town circles show the current model estimate for each town. They are not predicted inundation boundaries.
        Facilities come from OpenStreetMap; routes use the bundled OSRM town/facility graph.{" "}
        {geodata.attribution["facilities"] as string}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(330px,0.95fr)]">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card p-2.5">
            <div className="flex items-center gap-1.5 rounded-xl bg-secondary p-1">
              <button
                type="button"
                onClick={() => setMapView("street")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-bold transition ${
                  mapView === "street" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <MapIcon className="h-3.5 w-3.5" aria-hidden="true" /> Street map
              </button>
              <button
                type="button"
                onClick={() => setMapView("offline")}
                className={`rounded-lg px-3 py-1.5 text-[11px] font-bold transition ${
                  mapView === "offline" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Offline schematic
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["risk", "Town risk"],
                  ["hospitals", "Hospitals"],
                  ["candidateSites", "Candidate sites"],
                  ["services", "Police / fire"],
                  ["routes", "Route"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => toggleLayer(key)}
                  aria-pressed={layers[key]}
                  className={`rounded-full border px-2.5 py-1 text-[10px] font-bold transition ${
                    layers[key]
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border bg-background text-muted-foreground hover:bg-secondary"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="relative h-[480px] overflow-hidden rounded-3xl border border-border bg-card shadow-sm">
            {mapView === "offline" ? (
              <OfflineSchematic
                geodata={geodata}
                locationsData={locationsData}
                selectedLocationId={selectedLocationId}
                activeRoute={activeRoute}
                alternativeRoute={alternativeRoute}
                layers={layers}
                onSelectLocation={onSelectLocation}
              />
            ) : mapLoadFailed ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <MapIcon className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-bold text-foreground">Street map could not load</p>
                <p className="max-w-xs text-xs text-muted-foreground">
                  Switch to the offline schematic, which needs no map tiles, or retry the street map.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setMapLoadFailed(false);
                    setMapAttempt((value) => value + 1);
                  }}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-[11px] font-bold hover:bg-secondary"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Retry
                </button>
              </div>
            ) : MapComponent ? (
              <MapComponent {...canvasProps} />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center" role="status">
                <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
                <p className="text-xs font-semibold text-muted-foreground">
                  Loading street map (Leaflet + OpenStreetMap)…
                </p>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10.5px] text-muted-foreground">
            {(["Low", "Moderate", "High", "Critical"] as const).map((level) => (
              <span key={level} className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: riskTone(level).hex }} />
                {level}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-blue-600" /> Hospital
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-amber-600" /> School / community candidate
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-5 bg-teal-600" /> Active route
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-5 border-t-2 border-dashed border-slate-500" /> Alternative path
            </span>
            <span className="ml-auto">Street tiles © OpenStreetMap contributors · need internet</span>
          </div>
        </div>

        <aside className="space-y-3 rounded-3xl border border-border bg-card p-4 shadow-sm">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-safe">Offline-first guidance</p>
              <h3 className="mt-0.5 text-base font-bold text-foreground">Evacuation planner</h3>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Ranked by predicted town risk and travel time on the bundled road graph.
              </p>
            </div>
            <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-[9.5px] font-bold text-muted-foreground">
              Offline graph
            </span>
          </div>

          <div className="space-y-2 rounded-2xl border border-border bg-background/60 p-3">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setOriginMode("town");
                  setGpsError(null);
                }}
                className={`flex-1 rounded-xl px-3 py-1.5 text-[11px] font-bold transition ${
                  originMode === "town" ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground hover:text-foreground"
                }`}
              >
                Town centre
              </button>
              <button
                type="button"
                onClick={applyDeviceLocation}
                disabled={gpsBusy}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-[11px] font-bold transition disabled:opacity-60 ${
                  originMode === "gps" ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground hover:text-foreground"
                }`}
              >
                {gpsBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />}
                Use device GPS
              </button>
            </div>

            {originMode === "town" ? (
              <>
                <label className="block">
                  <span className="text-[10.5px] font-semibold text-muted-foreground">Start town</span>
                  <select
                    value={originTownId}
                    onChange={(event) => {
                      originTouched.current = true;
                      setOriginTownId(event.target.value);
                    }}
                    className="mt-1 w-full rounded-xl border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground outline-none focus:border-primary"
                  >
                    {geodata.towns.map((town) => (
                      <option key={town.location_id} value={town.location_id}>
                        {town.name}
                      </option>
                    ))}
                  </select>
                </label>
                {selectedLocationId && selectedLocationId !== originTownId && (
                  <button
                    type="button"
                    onClick={() => {
                      originTouched.current = true;
                      setOriginTownId(selectedLocationId);
                    }}
                    className="text-[10.5px] font-bold text-primary hover:underline"
                  >
                    Use selected town ({selectedTownName})
                  </button>
                )}
              </>
            ) : (
              <div className="text-[10.5px] leading-relaxed text-muted-foreground">
                {gpsOrigin ? (
                  <>
                    <span className="font-bold text-foreground">{gpsOrigin.label}</span> ·{" "}
                    {gpsOrigin.lat.toFixed(4)}°N, {gpsOrigin.lng.toFixed(4)}°E
                    {gpsOrigin.accuracyM != null ? ` · ±${Math.round(gpsOrigin.accuracyM)} m` : ""}
                  </>
                ) : gpsError ? (
                  <span className="text-danger">{gpsError}</span>
                ) : (
                  "Waiting for a GPS fix."
                )}
                {gpsOrigin && (
                  <button type="button" onClick={applyDeviceLocation} className="ml-2 font-bold text-primary hover:underline">
                    Refresh fix
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-warn/40 bg-warn/10 p-3 text-[10.5px] leading-relaxed text-foreground">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
              <div>
                <p className="font-bold">Road safety information unavailable</p>
                <p className="mt-0.5 text-muted-foreground">{routePlan.roadSafetyMessage}</p>
              </div>
            </div>
          </div>

          {routePlan.error && (
            <div className="rounded-2xl border border-danger/40 bg-danger/10 p-3 text-[11px] leading-relaxed text-foreground" role="alert">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
                <div>
                  <p className="font-bold">No route available</p>
                  <p className="mt-0.5 text-muted-foreground">{routePlan.error}</p>
                </div>
              </div>
            </div>
          )}

          {routePlan.origin && (
            <div className="flex items-start gap-2 rounded-2xl border border-border bg-background/60 p-3 text-[10.5px] leading-relaxed text-muted-foreground">
              <Navigation className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
              <div>
                <p>
                  <span className="font-bold text-foreground">Start point: </span>
                  {routePlan.origin.label}
                  {routePlan.origin.snapped ? " (nearest network point)" : " town centre"}
                </p>
                {routePlan.origin.note && <p className="mt-0.5">{routePlan.origin.note}</p>}
                {originCandidates.length === 0 && (
                  <p className="mt-1 text-warn">
                    No OpenStreetMap candidate evacuation site is bundled in this town. Routes below use the nearest mapped
                    medical facilities, which are not designated flood shelters. Call 1077 for the nearest official camp.
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-foreground">
                Suggested routes {routePlan.routes.length > 0 ? `(${routePlan.routes.length})` : ""}
              </h4>
              {routePlan.routes.length > 0 && (
                <span className="text-[10px] text-muted-foreground">Tap a route to show it on the map</span>
              )}
            </div>
            {routePlan.routes.length === 0 && !routePlan.error && (
              <p className="rounded-2xl border border-border bg-background/60 p-3 text-[11px] text-muted-foreground">
                Choose a start town or use device GPS to plan routes.
              </p>
            )}
            {routePlan.routes.map((route) => (
              <RouteCard
                key={route.id}
                route={route}
                selected={route.id === activeRoute?.id}
                onSelect={() => setActiveRouteId(route.id)}
              />
            ))}
          </div>

          <div className="border-t border-border pt-3">
            <p className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground">Emergency contacts</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {geodata.emergency_contacts.map((contact) => (
                <a
                  key={contact.number}
                  href={`tel:${contact.number}`}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-secondary px-2.5 py-1.5 text-[10.5px] font-bold text-foreground hover:bg-background"
                >
                  <Phone className="h-3 w-3 text-danger" aria-hidden="true" />
                  {contact.number} · {contact.label}
                </a>
              ))}
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground/80">{geodata.safety_disclaimer}</p>
          </div>

          {activeRoute && (
            <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <RouteIcon className="h-3 w-3" aria-hidden="true" />
              Active: {activeRoute.destinationName} · {formatNumber(activeRoute.distanceM / 1000, 1)} km ·{" "}
              {formatRouteDuration(activeRoute.durationS)}
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
