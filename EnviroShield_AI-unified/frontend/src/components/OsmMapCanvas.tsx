/**
 * Leaflet + OpenStreetMap street map for the Disaster map screen.
 *
 * This module is loaded on demand from `StreetMap.tsx` inside a browser-only
 * effect. Leaflet touches `window` and `document` when it loads, so it must
 * never be evaluated during server rendering.
 *
 * The map shows OpenStreetMap tiles plus the same overlay data as the offline
 * SVG map: bundled demonstration places and hazard zones, owner-published
 * sensor-device coordinates with their latest readings, road closures and safe
 * routes. Nothing here invents a coordinate or a reading; a sensor marker only
 * exists when the registry has a real latitude/longitude for an active device,
 * and simulated devices are labelled as demonstration data.
 *
 * Map tiles need internet access. If they fail, the map keeps its markers and
 * shows a fallback notice so the dashboard keeps working.
 */

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import * as L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  CircleMarker,
  MapContainer,
  Marker,
  Polygon,
  Polyline,
  Popup,
  TileLayer,
  ZoomControl,
  useMap,
  useMapEvents,
} from "react-leaflet";

import type { HazardLayers, MapCanvasHandle, SensorMapMarker } from "@/components/MapCanvas";
import { DeviceTypeBadge, RISK_BADGE, SensorReadingGrid } from "@/components/SensorReadings";
import { BOUNDS, type Place, type Zone } from "@/data/city";
import { useI18n } from "@/lib/i18n";
import { formatLocalizedAge, localizePlaceKind, localizeRiskLevel } from "@/lib/i18n-core";
import type { Route } from "@/lib/routing";
import type { RoadClosure } from "@/lib/sync";

const OSM_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
const TILE_WARNING_DELAY_MS = 8000;

const SENSOR_COLOR: Record<string, string> = {
  NORMAL: "var(--safe)",
  LOW: "var(--safe)",
  MODERATE: "var(--risk-yellow)",
  HIGH: "var(--danger)",
  CRITICAL: "var(--danger)",
};

const PLACE_GLYPH: Record<Place["kind"], string> = {
  shelter: "S",
  hospital: "H",
  police: "P",
  relief: "R",
  safe_zone: "\u25B2",
  school: "\u25A0",
  community_centre: "C",
  fire_station: "F",
  government: "G",
  landmark: "\u25CF",
};

const RISK_LABEL: Record<Zone["risk"], string> = {
  red: "High risk",
  yellow: "Moderate risk",
  green: "Safer ground",
  grey: "Unknown / outside",
};

const DISTRICT_CENTER: [number, number] = [
  (BOUNDS.minLat + BOUNDS.maxLat) / 2,
  (BOUNDS.minLng + BOUNDS.maxLng) / 2,
];

export interface OsmMapProps {
  zones: Zone[];
  places: Place[];
  closures: RoadClosure[];
  layers: HazardLayers;
  route: Route | null;
  alternatives: Route[];
  user: { lat: number; lng: number } | null;
  userStale: boolean;
  manualPin: { lat: number; lng: number } | null;
  pickMode: boolean;
  selectedPlaceId: string | null;
  selectedZoneId: string | null;
  selectedClosureId: string | null;
  sensors: SensorMapMarker[];
  selectedSensorId: string | null;
  onPickPoint: (lat: number, lng: number) => void;
  onSelectPlace: (place: Place) => void;
  onSelectZone: (zone: Zone) => void;
  onSelectClosure: (closure: RoadClosure) => void;
  onSelectSensor: (deviceId: string) => void;
  handleRef?: Ref<MapCanvasHandle>;
}

function districtBounds() {
  return L.latLngBounds([BOUNDS.minLat, BOUNDS.minLng], [BOUNDS.maxLat, BOUNDS.maxLng]);
}

/** Maps the offline map's zoom factor to a Leaflet zoom level. */
function zoomFromK(k: number) {
  return Math.min(17, Math.max(11, Math.round(12.5 + Math.log2(Math.max(k, 0.75)) * 1.3)));
}

function sensorIcon(
  level: SensorMapMarker["level"],
  simulated: boolean,
  active: boolean,
  selected: boolean,
) {
  const color = level
    ? (SENSOR_COLOR[level] ?? "var(--muted-foreground)")
    : "var(--muted-foreground)";
  const classes = [
    "osm-pin",
    simulated ? "osm-pin-simulated" : "",
    selected ? "osm-pin-selected" : "",
    active ? "" : "osm-pin-inactive",
  ]
    .filter(Boolean)
    .join(" ");
  return L.divIcon({
    className: "osm-div-icon",
    html: `<span class="${classes}" style="--pin:${color}"><span class="osm-pin-glyph">S</span></span>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    popupAnchor: [0, -14],
  });
}

function placeIcon(place: Place, selected: boolean) {
  const classes = [
    "osm-place",
    selected ? "osm-place-selected" : "",
    place.isOpen === false ? "osm-place-closed" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return L.divIcon({
    className: "osm-div-icon",
    html: `<span class="${classes}">${PLACE_GLYPH[place.kind]}</span>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -12],
  });
}

function closureIcon(closure: RoadClosure, selected: boolean) {
  const classes = [
    "osm-closure",
    closure.passable ? "osm-closure-passable" : "",
    selected ? "osm-closure-selected" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return L.divIcon({
    className: "osm-div-icon",
    html: `<span class="${classes}"><span>!</span></span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
    popupAnchor: [0, -12],
  });
}

function userIcon(stale: boolean) {
  return L.divIcon({
    className: "osm-div-icon",
    html: `<span class="osm-user-dot${stale ? " osm-user-dot-stale" : ""}"></span>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

function SensorMarker({
  sensor,
  selected,
  onSelectSensor,
}: {
  sensor: SensorMapMarker;
  selected: boolean;
  onSelectSensor: (deviceId: string) => void;
}) {
  const { t } = useI18n();
  const icon = useMemo(
    () => sensorIcon(sensor.level, sensor.simulated, sensor.active, selected),
    [sensor.level, sensor.simulated, sensor.active, selected],
  );
  const telemetry = sensor.telemetry ?? null;
  return (
    <Marker
      position={[sensor.lat, sensor.lng] as [number, number]}
      icon={icon}
      zIndexOffset={selected ? 1000 : 0}
    >
      <Popup
        minWidth={210}
        maxWidth={270}
        autoPan
        autoPanPaddingTopLeft={[12, 150]}
        autoPanPaddingBottomRight={[12, 40]}
      >
        <div className="space-y-2 text-[11px] text-foreground">
          <div>
            <p className="text-[9px] font-black uppercase tracking-[0.12em] text-muted-foreground">
              {sensor.simulated ? t("map.popupSimSensor") : t("map.popupPhysSensor")}
            </p>
            <p className="text-sm font-bold leading-tight">{sensor.name}</p>
            <p className="font-mono text-[10px] text-muted-foreground">{sensor.id}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <DeviceTypeBadge deviceType={sensor.simulated ? "simulated" : "physical"} />
            {sensor.level ? (
              <span
                className={`rounded border px-1.5 py-0.5 text-[9px] font-black ${RISK_BADGE[sensor.level]}`}
              >
                {localizeRiskLevel(sensor.level, t)}
              </span>
            ) : (
              <span className="rounded border border-border px-1.5 py-0.5 text-[9px] font-bold text-muted-foreground">
                {t("common.noDataCaps")}
              </span>
            )}
            {!sensor.active && (
              <span className="rounded border border-border px-1.5 py-0.5 text-[9px] font-bold text-muted-foreground">
                {t("common.inactive").toUpperCase()}
              </span>
            )}
          </div>
          <SensorReadingGrid telemetry={telemetry} />
          {telemetry && (
            <p className="text-[9px] leading-relaxed text-muted-foreground">
              {t("map.popupLatestRow", { age: formatLocalizedAge(telemetry.created_at, t) })}
            </p>
          )}
          {sensor.simulated && (
            <p className="rounded-lg border border-info/40 bg-info/10 px-2 py-1.5 text-[10px] leading-relaxed text-info">
              {t("map.popupSimNotice")}
            </p>
          )}
          <button
            type="button"
            onClick={() => onSelectSensor(sensor.id)}
            className="w-full rounded-lg bg-primary px-2 py-1.5 text-[10px] font-black uppercase tracking-wider text-primary-foreground"
          >
            {t("map.openDetailsPanel")}
          </button>
        </div>
      </Popup>
    </Marker>
  );
}

function PlaceMarker({
  place,
  selected,
  onSelectPlace,
}: {
  place: Place;
  selected: boolean;
  onSelectPlace: (place: Place) => void;
}) {
  const { t } = useI18n();
  const icon = useMemo(() => placeIcon(place, selected), [place, selected]);
  return (
    <Marker position={[place.lat, place.lng] as [number, number]} icon={icon}>
      <Popup
        minWidth={190}
        maxWidth={250}
        autoPan
        autoPanPaddingTopLeft={[12, 150]}
        autoPanPaddingBottomRight={[12, 40]}
      >
        <div className="space-y-2 text-[11px] text-foreground">
          <div>
            <p className="text-[9px] font-black uppercase tracking-[0.12em] text-muted-foreground">
              {localizePlaceKind(place.kind, t)}
            </p>
            <p className="text-sm font-bold leading-tight">{place.name}</p>
          </div>
          <p className="text-[10px] text-muted-foreground">
            {place.isOpen === false
              ? t("map.popupReportedClosed")
              : place.isOpen === true
                ? t("map.popupReportedOpen")
                : t("map.popupStatusNotReported")}
            {place.capacity != null
              ? ` ${t("map.popupCapacitySuffix", {
                  occ: place.occupancy ?? "—",
                  cap: place.capacity,
                })}`
              : ""}
          </p>
          <p className="rounded-lg border border-border bg-secondary/50 px-2 py-1.5 text-[10px] leading-relaxed text-muted-foreground">
            {t("map.popupDemoPlace")}
          </p>
          <button
            type="button"
            onClick={() => onSelectPlace(place)}
            className="w-full rounded-lg bg-primary px-2 py-1.5 text-[10px] font-black uppercase tracking-wider text-primary-foreground"
          >
            {t("map.openDetailsPanel")}
          </button>
        </div>
      </Popup>
    </Marker>
  );
}

function ClosureMarker({
  closure,
  selected,
  onSelectClosure,
}: {
  closure: RoadClosure;
  selected: boolean;
  onSelectClosure: (closure: RoadClosure) => void;
}) {
  const { t } = useI18n();
  const icon = useMemo(() => closureIcon(closure, selected), [closure, selected]);
  return (
    <Marker position={[closure.lat, closure.lng] as [number, number]} icon={icon}>
      <Popup
        minWidth={190}
        maxWidth={250}
        autoPan
        autoPanPaddingTopLeft={[12, 150]}
        autoPanPaddingBottomRight={[12, 40]}
      >
        <div className="space-y-2 text-[11px] text-foreground">
          <div>
            <p className="text-[9px] font-black uppercase tracking-[0.12em] text-muted-foreground">
              {t("map.popupRoadClosure")} ·{" "}
              {closure.passable ? t("alerts.passable") : t("alerts.blocked")}
            </p>
            <p className="text-sm font-bold leading-tight">{closure.road_name}</p>
          </div>
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            {closure.reason || t("map.noReasonRecorded")}
          </p>
          <p className="text-[9px] text-muted-foreground">
            {t("common.source")}: {closure.source}
          </p>
          <button
            type="button"
            onClick={() => onSelectClosure(closure)}
            className="w-full rounded-lg bg-primary px-2 py-1.5 text-[10px] font-black uppercase tracking-wider text-primary-foreground"
          >
            {t("map.openDetailsPanel")}
          </button>
        </div>
      </Popup>
    </Marker>
  );
}

function MapBridge({
  handleRef,
  markerPoints,
  pickMode,
}: {
  handleRef?: Ref<MapCanvasHandle> | undefined;
  markerPoints: [number, number][];
  pickMode: boolean;
}) {
  const map = useMap();
  // Parents may pass a fresh array on each render; keep the latest value in a
  // ref so the imperative handle identity never depends on array identity.
  const markerPointsRef = useRef(markerPoints);
  markerPointsRef.current = markerPoints;

  useEffect(() => {
    const container = map.getContainer();
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  useEffect(() => {
    map.getContainer().style.cursor = pickMode ? "crosshair" : "";
  }, [map, pickMode]);

  useEffect(() => {
    // Frame the whole demonstration district on first open.
    map.fitBounds(districtBounds(), { padding: [20, 20], animate: false });
  }, [map]);

  useImperativeHandle(
    handleRef,
    () => ({
      focus: (lat: number, lng: number, k = 3.2) => {
        map.setView([lat, lng], zoomFromK(k), { animate: false });
      },
      fitPoints: (points) => {
        if (!points.length) return;
        const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number]));
        map.fitBounds(bounds.pad(0.15), { padding: [40, 40], maxZoom: 16, animate: false });
      },
      reset: () => {
        map.fitBounds(districtBounds(), { padding: [20, 20], animate: false });
      },
      zoomIn: () => {
        map.zoomIn();
      },
      zoomOut: () => {
        map.zoomOut();
      },
      fitMarkers: () => {
        const points = markerPointsRef.current;
        if (!points.length) {
          map.fitBounds(districtBounds(), { padding: [20, 20], animate: false });
          return;
        }
        map.fitBounds(L.latLngBounds(points), {
          padding: [50, 50],
          maxZoom: 16,
          animate: false,
        });
      },
    }),
    [map],
  );

  return null;
}

function PickHandler({
  pickMode,
  onPickPoint,
}: {
  pickMode: boolean;
  onPickPoint: (lat: number, lng: number) => void;
}) {
  useMapEvents({
    click(event) {
      if (pickMode) onPickPoint(event.latlng.lat, event.latlng.lng);
    },
  });
  return null;
}

export default function OsmMapCanvas({
  zones,
  places,
  closures,
  layers,
  route,
  alternatives,
  user,
  userStale,
  manualPin,
  pickMode,
  selectedPlaceId,
  selectedZoneId,
  selectedClosureId,
  sensors,
  selectedSensorId,
  onPickPoint,
  onSelectPlace,
  onSelectZone,
  onSelectClosure,
  onSelectSensor,
  handleRef,
}: OsmMapProps) {
  const { t } = useI18n();
  const [tilesLoaded, setTilesLoaded] = useState(false);
  const [tileErrors, setTileErrors] = useState(0);
  const [tileSlow, setTileSlow] = useState(false);
  const [tileAttempt, setTileAttempt] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setTilesLoaded(false);
    setTileErrors(0);
    setTileSlow(false);
    const timer = window.setTimeout(() => {
      if (mountedRef.current) setTileSlow(true);
    }, TILE_WARNING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [tileAttempt]);

  useEffect(() => {
    if (tilesLoaded) setTileSlow(false);
  }, [tilesLoaded]);

  // Markers and user position only; hazard-zone polygons cover the whole
  // district, so they are not used for "fit to markers".
  const markerPoints = useMemo(() => {
    const points: [number, number][] = [];
    if (layers.sensors) {
      sensors.forEach((sensor) => {
        if (Number.isFinite(sensor.lat) && Number.isFinite(sensor.lng)) {
          points.push([sensor.lat, sensor.lng]);
        }
      });
    }
    if (layers.shelters) {
      places.forEach((place) => {
        if (Number.isFinite(place.lat) && Number.isFinite(place.lng)) {
          points.push([place.lat, place.lng]);
        }
      });
    }
    if (layers.closures) {
      closures.forEach((closure) => {
        if (Number.isFinite(closure.lat) && Number.isFinite(closure.lng)) {
          points.push([closure.lat, closure.lng]);
        }
      });
    }
    if (user) points.push([user.lat, user.lng]);
    if (manualPin) points.push([manualPin.lat, manualPin.lng]);
    return points;
  }, [layers, sensors, places, closures, user, manualPin]);

  const tileWarning = !tilesLoaded && (tileSlow || tileErrors >= 3);
  const userTuple: [number, number] | null = user ? [user.lat, user.lng] : null;

  return (
    <div className={`osm-map absolute inset-0 h-full w-full ${pickMode ? "osm-pick-mode" : ""}`}>
      <MapContainer
        center={DISTRICT_CENTER}
        zoom={12}
        minZoom={10}
        maxZoom={18}
        zoomControl={false}
        attributionControl
        scrollWheelZoom
        // Instant zoom instead of CSS zoom animation: animation can stall on
        // low-end WebViews and in browsers that block transitions, which would
        // leave the zoom buttons unresponsive.
        zoomAnimation={false}
        fadeAnimation={false}
        markerZoomAnimation={false}
        className="h-full w-full"
        style={{ height: "100%", width: "100%" }}
      >
        <ZoomControl position="topleft" />
        <TileLayer
          key={tileAttempt}
          url={OSM_TILE_URL}
          attribution={OSM_ATTRIBUTION}
          maxZoom={19}
          eventHandlers={{
            tileload: () => setTilesLoaded(true),
            tileerror: () => setTileErrors((count) => Math.min(count + 1, 500)),
          }}
        />
        <MapBridge handleRef={handleRef} markerPoints={markerPoints} pickMode={pickMode} />
        <PickHandler pickMode={pickMode} onPickPoint={onPickPoint} />

        {/* Flood hazard zones */}
        {layers.flood &&
          zones.map((zone) => {
            const selected = zone.id === selectedZoneId;
            return (
              <Polygon
                key={zone.id}
                positions={zone.polygon}
                pathOptions={{
                  className: `osm-zone osm-zone-${zone.risk}`,
                  weight: selected ? 3 : 1.8,
                  opacity: selected ? 1 : 0.8,
                  fillOpacity: selected ? 0.3 : 0.18,
                  ...(zone.risk === "green" ? {} : { dashArray: "6 4" }),
                }}
              >
                <Popup
                  minWidth={190}
                  maxWidth={250}
                  autoPan
                  autoPanPaddingTopLeft={[12, 150]}
                  autoPanPaddingBottomRight={[12, 40]}
                >
                  <div className="space-y-2 text-[11px] text-foreground">
                    <div>
                      <p className="text-[9px] font-black uppercase tracking-[0.12em] text-muted-foreground">
                        {t("map.popupZoneSuffix", {
                          risk:
                            zone.risk === "red"
                              ? t("map.popupZoneRiskHigh")
                              : zone.risk === "yellow"
                                ? t("map.popupZoneRiskMedium")
                                : t("map.popupZoneRiskLow"),
                        })}
                      </p>
                      <p className="text-sm font-bold leading-tight">{zone.name}</p>
                    </div>
                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      {zone.reason || t("map.noReasonRecorded")}
                    </p>
                    <p className="text-[9px] leading-relaxed text-muted-foreground">
                      {t("map.popupZoneDisclaimer", { source: zone.source })}
                    </p>
                    <button
                      type="button"
                      onClick={() => onSelectZone(zone)}
                      className="w-full rounded-lg bg-primary px-2 py-1.5 text-[10px] font-black uppercase tracking-wider text-primary-foreground"
                    >
                      {t("map.openDetailsPanel")}
                    </button>
                  </div>
                </Popup>
              </Polygon>
            );
          })}

        {/* Safe routes */}
        {alternatives.map((alternative) => (
          <Polyline
            key={alternative.id}
            positions={alternative.nodes.map((node): [number, number] => [node.lat, node.lng])}
            pathOptions={{
              className: "osm-route-alt",
              weight: 4,
              opacity: 0.6,
              dashArray: "8 6",
            }}
          />
        ))}
        {route && (
          <Polyline
            positions={route.nodes.map((node): [number, number] => [node.lat, node.lng])}
            pathOptions={{ className: "osm-route", weight: 5, opacity: 0.95 }}
          />
        )}

        {/* Shelters, hospitals, safe zones and other demonstration places */}
        {layers.shelters &&
          places.map((place) => (
            <PlaceMarker
              key={place.id}
              place={place}
              selected={place.id === selectedPlaceId}
              onSelectPlace={onSelectPlace}
            />
          ))}

        {/* Reported road closures */}
        {layers.closures &&
          closures.map((closure) => (
            <ClosureMarker
              key={closure.id}
              closure={closure}
              selected={closure.id === selectedClosureId}
              onSelectClosure={onSelectClosure}
            />
          ))}

        {/* Registered sensor devices with published coordinates */}
        {layers.sensors &&
          sensors.map((sensor) => (
            <SensorMarker
              key={sensor.id}
              sensor={sensor}
              selected={sensor.id === selectedSensorId}
              onSelectSensor={onSelectSensor}
            />
          ))}

        {/* Manually chosen position */}
        {manualPin && (
          <CircleMarker
            center={[manualPin.lat, manualPin.lng] as [number, number]}
            radius={7}
            pathOptions={{ className: "osm-manual-pin", weight: 2, opacity: 1, fillOpacity: 1 }}
          />
        )}

        {/* Device position (never shown unless inside the district) */}
        {userTuple && (
          <Marker position={userTuple} icon={userIcon(userStale)} interactive={false} />
        )}
      </MapContainer>

      {!tilesLoaded && !tileWarning && (
        <div className="pointer-events-none absolute left-1/2 top-40 z-[1001] -translate-x-1/2 rounded-full border border-border bg-card/95 px-2.5 py-1 text-[10px] font-bold text-muted-foreground shadow-lg backdrop-blur">
          {t("map.tilesLoading")}
        </div>
      )}

      {tileWarning && (
        <div className="absolute left-1/2 top-36 z-[1001] w-[min(23rem,calc(100%-1.5rem))] -translate-x-1/2 rounded-xl border border-warn/40 bg-card/95 p-2.5 text-[11px] text-foreground shadow-xl backdrop-blur">
          <p className="font-bold text-warn">{t("map.tilesErrorTitle")}</p>
          <p className="mt-0.5 leading-relaxed text-muted-foreground">{t("map.tilesErrorBody")}</p>
          <button
            type="button"
            onClick={() => setTileAttempt((count) => count + 1)}
            className="mt-1.5 rounded-lg border border-border px-2 py-1 text-[10px] font-bold text-foreground hover:bg-secondary"
          >
            {t("map.retryTiles")}
          </button>
        </div>
      )}
    </div>
  );
}
