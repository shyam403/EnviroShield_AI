/**
 * Leaflet canvas for the East Godavari risk map.
 *
 * Loaded on demand by EastGodavariRiskMap.tsx inside a browser-only effect so
 * Leaflet never runs during server rendering. Town risk markers are town-level
 * estimates, not inundation boundaries. Facilities come from OpenStreetMap and
 * routes come from the bundled OSRM town/facility graph.
 */
import { useEffect, useMemo, useState } from "react";
import * as L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  CircleMarker,
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  Tooltip,
  ZoomControl,
  useMap,
} from "react-leaflet";

import type { PlannedRoute } from "@/lib/east-godavari-routing";
import { formatRouteDistance, formatRouteDuration } from "@/lib/east-godavari-routing";
import type {
  EvacuationFacility,
  EvacuationResponse,
  LocationsResponse,
  RiskLevel,
} from "@/lib/risk-prediction";
import { facilityGlyph, facilityLabel, riskTone } from "@/lib/risk-ui";

const OSM_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

export interface EastGodavariMapLayers {
  risk: boolean;
  hospitals: boolean;
  candidateSites: boolean;
  services: boolean;
  routes: boolean;
}

export interface EastGodavariMapCanvasProps {
  geodata: EvacuationResponse;
  locationsData: LocationsResponse | null;
  selectedLocationId: string | null;
  activeRoute: PlannedRoute | null;
  alternativeRoute: PlannedRoute | null;
  layers: EastGodavariMapLayers;
  onSelectLocation: (locationId: string) => void;
}

function FitDistrictBounds({ geodata }: { geodata: EvacuationResponse }) {
  const map = useMap();
  useEffect(() => {
    const bounds = geodata.bounds;
    map.fitBounds(
      [
        [bounds.min_lat, bounds.min_lng],
        [bounds.max_lat, bounds.max_lng],
      ],
      { padding: [24, 24] },
    );
  }, [geodata, map]);
  return null;
}

function facilityLayerVisible(facility: EvacuationFacility, layers: EastGodavariMapLayers): boolean {
  if (facility.kind === "hospital" || facility.kind === "clinic") return layers.hospitals;
  if (facility.evacuation_candidate) return layers.candidateSites;
  return layers.services;
}

const FACILITY_COLORS: Record<string, string> = {
  hospital: "#2563eb",
  clinic: "#2563eb",
  school: "#d97706",
  community_centre: "#d97706",
  shelter: "#0f766e",
  police: "#475569",
  fire_station: "#b91c1c",
};

function facilityIcon(facility: EvacuationFacility): L.DivIcon {
  const color = FACILITY_COLORS[facility.kind] ?? "#475569";
  return L.divIcon({
    className: "east-godavari-facility-marker",
    html: `<span style="display:flex;height:24px;width:24px;align-items:center;justify-content:center;border-radius:8px;background:${color};color:#fff;font-size:11px;font-weight:800;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35)">${facilityGlyph(facility.kind)}</span>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -12],
  });
}

export default function EastGodavariRiskMapCanvas({
  geodata,
  locationsData,
  selectedLocationId,
  activeRoute,
  alternativeRoute,
  layers,
  onSelectLocation,
}: EastGodavariMapCanvasProps) {
  const [tileError, setTileError] = useState(false);
  const [tileAttempt, setTileAttempt] = useState(0);
  const riskById = useMemo(
    () => new Map((locationsData?.locations ?? []).map((item) => [item.id, item])),
    [locationsData],
  );
  const bounds = geodata.bounds;
  const center: [number, number] = [
    (bounds.min_lat + bounds.max_lat) / 2,
    (bounds.min_lng + bounds.max_lng) / 2,
  ];
  const boundsExpression: [[number, number], [number, number]] = [
    [bounds.min_lat, bounds.min_lng],
    [bounds.max_lat, bounds.max_lng],
  ];
  const townNodes = geodata.nodes.filter((node) => node.kind === "town");
  const visibleFacilities = geodata.facilities.filter((facility) => facilityLayerVisible(facility, layers));
  const activeGeometry = (activeRoute?.geometry ?? []).map(([lat, lng]) => [lat, lng] as [number, number]);
  const alternativeGeometry = (alternativeRoute?.geometry ?? []).map(([lat, lng]) => [lat, lng] as [number, number]);

  return (
    <div className="relative h-full w-full">
      <MapContainer
        center={center}
        zoom={9}
        bounds={boundsExpression}
        boundsOptions={{ padding: [24, 24] }}
        scrollWheelZoom
        zoomControl={false}
        className="h-full w-full bg-[#dbe7ea]"
        style={{ minHeight: 380 }}
      >
        <ZoomControl position="topleft" />
        <FitDistrictBounds geodata={geodata} />
        <TileLayer
          key={tileAttempt}
          url={OSM_TILE_URL}
          attribution={OSM_ATTRIBUTION}
          eventHandlers={{
            tileerror: () => setTileError(true),
          }}
        />

        {layers.routes && alternativeGeometry.length > 1 && (
          <Polyline
            positions={alternativeGeometry}
            pathOptions={{ color: "#64748b", weight: 4, opacity: 0.65, dashArray: "8 8" }}
          />
        )}
        {layers.routes && activeGeometry.length > 1 && (
          <Polyline
            positions={activeGeometry}
            pathOptions={{ color: "#0f766e", weight: 6, opacity: 0.9 }}
          />
        )}

        {layers.risk &&
          townNodes.map((node) => {
            const location = riskById.get(node.town_id);
            const level: RiskLevel | null = location?.today?.risk_level ?? null;
            const tone = riskTone(level);
            const selected = selectedLocationId === node.town_id;
            const probability = location?.today?.probability_percent;
            return (
              <CircleMarker
                key={node.id}
                center={[node.lat, node.lng]}
                radius={selected ? 12 : 9}
                pathOptions={{
                  color: selected ? "#111827" : "#ffffff",
                  weight: selected ? 4 : 2,
                  fillColor: level ? tone.hex : "#6b7280",
                  fillOpacity: 0.92,
                }}
                eventHandlers={{
                  click: () => onSelectLocation(node.town_id),
                }}
              >
                <Tooltip direction="top" offset={[0, -8]} opacity={0.96}>
                  <span className="text-[11px] font-bold">
                    {node.name}: {level ? `${level}${probability != null ? ` (${probability.toFixed(1)}%)` : ""}` : "Data unavailable"}
                  </span>
                </Tooltip>
                <Popup>
                  <div style={{ minWidth: 190 }}>
                    <div style={{ fontWeight: 800, fontSize: 13 }}>{node.name}</div>
                    <div style={{ fontSize: 11, color: "#475569" }}>{location?.current_district ?? ""}</div>
                    <div style={{ marginTop: 6, fontSize: 12, fontWeight: 700, color: level ? tone.hex : "#6b7280" }}>
                      {level ? `${level} risk${probability != null ? ` · ${probability.toFixed(1)}%` : ""}` : "Live forecast unavailable"}
                    </div>
                    <div style={{ marginTop: 4, fontSize: 10.5, color: "#475569", lineHeight: 1.45 }}>
                      Town-level model estimate from town forecast inputs. This marker is not an inundation boundary.
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectLocation(node.town_id)}
                      style={{
                        marginTop: 8,
                        borderRadius: 8,
                        background: "#0f766e",
                        color: "#fff",
                        padding: "5px 9px",
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    >
                      Open town details
                    </button>
                  </div>
                </Popup>
              </CircleMarker>
            );
          })}

        {visibleFacilities.map((facility) => {
          const selectedTown = facility.town_id === selectedLocationId;
          return (
            <Marker
              key={facility.id}
              position={[facility.lat, facility.lng]}
              icon={facilityIcon(facility)}
              opacity={selectedTown ? 1 : 0.88}
            >
              <Popup>
                <div style={{ minWidth: 210 }}>
                  <div style={{ fontWeight: 800, fontSize: 12.5 }}>{facility.name}</div>
                  <div style={{ fontSize: 11, color: "#475569", marginTop: 2 }}>
                    {facilityLabel(facility.kind)}
                    {facility.evacuation_candidate ? " · candidate evacuation site" : " · emergency service"}
                  </div>
                  <div style={{ fontSize: 10.5, color: "#475569", marginTop: 5, lineHeight: 1.45 }}>
                    {facility.availability_note}
                  </div>
                  <div style={{ fontSize: 10, color: "#64748b", marginTop: 5 }}>
                    OSM: {facility.source_type} · about {formatRouteDistance(facility.distance_from_town_m)} from town centre
                  </div>
                  <a
                    href={facility.source_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: "inline-block", marginTop: 6, fontSize: 10.5, color: "#0f766e", fontWeight: 700 }}
                  >
                    OpenStreetMap record ↗
                  </a>
                </div>
              </Popup>
            </Marker>
          );
        })}
      </MapContainer>

      {tileError && (
        <div className="absolute inset-x-3 bottom-3 z-[500] flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn/40 bg-card/95 px-3 py-2 text-[11px] text-foreground shadow-lg">
          <span>Street map tiles did not load. Markers and routes still work; switch to Offline schematic.</span>
          <button
            type="button"
            onClick={() => {
              setTileError(false);
              setTileAttempt((value) => value + 1);
            }}
            className="rounded-lg border border-border bg-secondary px-2.5 py-1 text-[10.5px] font-bold hover:bg-background"
          >
            Retry tiles
          </button>
        </div>
      )}

      {activeRoute && layers.routes && (
        <div className="pointer-events-none absolute left-3 top-14 z-[500] max-w-[230px] rounded-xl border border-border bg-card/95 px-3 py-2 text-[10.5px] leading-snug text-foreground shadow-md">
          <p className="font-bold">Active route</p>
          <p className="font-semibold text-safe">{activeRoute.destinationName}</p>
          <p className="text-muted-foreground">
            {formatRouteDistance(activeRoute.distanceM)} · {formatRouteDuration(activeRoute.durationS)} · risk-weighted
          </p>
        </div>
      )}
    </div>
  );
}
