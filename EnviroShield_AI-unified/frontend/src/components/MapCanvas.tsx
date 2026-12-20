/**
 * Unified 2D / 3D map canvas for the real Kakinada dataset (MapLibre GL).
 *
 * - All hazard/road/water/building overlays come from the bundled GeoJSON and
 *   render identically in 2D and 3D (the 2D/3D switch only changes camera
 *   pitch/tilt and terrain/building extrusion; it never changes coordinates or
 *   classification).
 * - Online OpenStreetMap raster tiles are shown only while `online`; offline the
 *   bundled vector data, bundled DEM tiles and modeled zones still render.
 * - Elevation terrain uses bundled Terrarium DEM tiles from `/geo/dem`.
 * - Colored polygon boundaries are drawn in layers *after* the 3D buildings and
 *   with an opaque casing so they stay visible above terrain/buildings.
 * - Labels are DOM markers (no glyph server needed → works offline).
 */

import { useEffect, useImperativeHandle, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

import {
  BASE_ZONES,
  BOUNDS,
  CITY,
  CITY_CENTER,
  RISK_COLORS,
  ROAD_COLORS,
  buildingsGeoJson,
  isInsideOfflineMap,
  roadsGeoJson,
  studyAreaGeoJson,
  waterGeoJson,
  zonesGeoJson,
  zonesLabelGeoJson,
  type Building,
  type GeoCollection,
  type Place,
  type RoadEdge,
  type Zone,
} from "@/data/city";
import type { TelemetryPhase } from "@/lib/cloud-telemetry";
import type { Route } from "@/lib/routing";
import type { SensorTelemetry } from "@/lib/sync";

/* -------------------------------------------------------
 * Public contracts
 * ----------------------------------------------------- */

export interface MapLayers {
  zoneBoundaries: boolean;
  zoneColors: boolean;
  roads: boolean;
  buildings: boolean;
  terrain: boolean;
  water: boolean;
  safeLocations: boolean;
  evacuationCentres: boolean;
  floodedRoads: boolean;
  gpsLocation: boolean;
}

export type MapViewMode = "2d" | "3d";
export type MapEngine = "maplibre" | "google";

export interface MapCanvasHandle {
  focus: (lat: number, lng: number, zoom?: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  fitPoints: (points: { lat: number; lng: number }[]) => void;
  fitMarkers?: () => void;
  reset: () => void;
}

export interface MapSensorMarker {
  id: string;
  name: string;
  lat: number;
  lng: number;
  level: string | null;
  active: boolean;
  simulated: boolean;
}

/** Compatibility types for OsmMapCanvas. */
export interface HazardLayers {
  flood: boolean;
  shelters: boolean;
  closures: boolean;
  sensors: boolean;
}

export interface SensorMapMarker extends MapSensorMarker {
  level: "NORMAL" | "LOW" | "MODERATE" | "HIGH" | "CRITICAL" | null;
  telemetry?: SensorTelemetry | null;
  phase?: TelemetryPhase;
}

export const DEFAULT_MAP_LAYERS: MapLayers = {
  zoneBoundaries: true,
  zoneColors: true,
  roads: true,
  buildings: true,
  terrain: true,
  water: true,
  safeLocations: true,
  evacuationCentres: true,
  floodedRoads: true,
  gpsLocation: true,
};

export interface MapCanvasProps {
  zones: Zone[];
  edges: RoadEdge[];
  places: Place[];
  buildings: Building[];
  layers: MapLayers;
  viewMode: MapViewMode;
  online: boolean;
  route: Route | null;
  alternatives: Route[];
  destinationPlaceId?: string | null;
  user: { lat: number; lng: number } | null;
  userStale: boolean;
  manualPin: { lat: number; lng: number } | null;
  pickMode: boolean;
  selectedPlaceId: string | null;
  selectedZoneId: string | null;
  selectedRoadId: string | null;
  sensors: MapSensorMarker[];
  selectedSensorId: string | null;
  onPickPoint: (lat: number, lng: number) => void;
  onSelectPlace: (placeId: string) => void;
  onSelectZone: (zoneId: string) => void;
  onSelectRoad: (edgeId: string) => void;
  onSelectSensor: (deviceId: string) => void;
  handleRef: (handle: MapCanvasHandle | null) => void;
}

/* -------------------------------------------------------
 * Constants & style helpers
 * ----------------------------------------------------- */

const EMPTY_FC: GeoCollection = { type: "FeatureCollection", features: [] };

type SourceData = Parameters<GeoJSONSource["setData"]>[0];

/** Our GeoCollection is plain GeoJSON; MapLibre types are structurally narrower. */
const asGeoData = (fc: GeoCollection): SourceData => fc as unknown as SourceData;

/** Route `edge.geometry` is [lat, lng] from `a` to `b`; assemble [lng, lat]. */
export function routeToLine(route: Route): [number, number][] {
  const coords: [number, number][] = [];
  for (const segment of route.segments) {
    const geometry = segment.edge.geometry;
    const forward = segment.from.id === segment.edge.a;
    const pts = forward ? geometry : [...geometry].reverse();
    for (const [lat, lng] of pts) {
      const prev = coords[coords.length - 1];
      if (prev && prev[0] === lng && prev[1] === lat) continue;
      coords.push([lng, lat]);
    }
  }
  return coords;
}

function routeGeoJson(route: Route | null): GeoCollection {
  if (!route) return EMPTY_FC;
  const coordinates = routeToLine(route);
  if (coordinates.length < 2) return EMPTY_FC;
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: route.id,
        properties: {
          id: route.id,
          strategy: route.strategy,
          compromised: route.segments.some(
            (segment) => segment.edge.flooded || segment.edge.unsafe,
          ),
        },
        geometry: { type: "LineString", coordinates },
      },
    ],
  };
}

function routesGeoJson(routes: Route[]): GeoCollection {
  const features = routes.flatMap((route) => routeGeoJson(route).features);
  return { type: "FeatureCollection", features };
}

function placesGeoJson(places: Place[], group: "safe" | "evac"): GeoCollection {
  const features = places
    .filter((place) => {
      const isEvac =
        place.nameGroup === "evacuation_centre" ||
        place.nameGroup === "shelter" ||
        place.isVerifiedShelter;
      return group === "evac" ? isEvac : !isEvac;
    })
    .map((place) => ({
      type: "Feature" as const,
      id: place.id,
      properties: {
        id: place.id,
        name: place.name,
        kind: place.kind,
        verified: place.isVerifiedShelter,
        potential: place.isPotentialEvacuationLocation,
      },
      geometry: {
        type: "Point" as const,
        coordinates: [place.lng, place.lat],
      },
    }));
  return { type: "FeatureCollection", features };
}

const widthAt = (base: number) => [
  "interpolate",
  ["linear"],
  ["zoom"],
  10,
  +(base * 0.45).toFixed(2),
  13,
  +(base * 0.8).toFixed(2),
  16,
  +(base * 1.25).toFixed(2),
  19,
  +(base * 2).toFixed(2),
];

const ZONE_COLOR_EXPR = [
  "match",
  ["get", "risk"],
  "red",
  RISK_COLORS.red,
  "yellow",
  RISK_COLORS.yellow,
  "green",
  RISK_COLORS.green,
  RISK_COLORS.grey,
];

const NONE_ID = "___none___";

function buildStyle(online: boolean): StyleSpecification {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const roadLineLayout = { "line-cap": "round", "line-join": "round" } as const;
  const style = {
    version: 8,
    name: "EnviroShield Kakinada 2D/3D",
    center: [CITY_CENTER.lng, CITY_CENTER.lat],
    zoom: 11.6,
    sources: {
      "osm-raster": {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        maxzoom: 19,
        attribution: "© OpenStreetMap contributors",
      },
      dem: {
        type: "raster-dem",
        tiles: [`${origin}/geo/dem/{z}/{x}/{y}.png`],
        tileSize: 256,
        minzoom: 10,
        maxzoom: 12,
        encoding: "terrarium",
        bounds: [82.09, 16.89, 82.35, 17.14],
      },
      zones: { type: "geojson", data: EMPTY_FC },
      "water-lines": { type: "geojson", data: EMPTY_FC },
      "water-polygons": { type: "geojson", data: EMPTY_FC },
      buildings: { type: "geojson", data: EMPTY_FC },
      roads: { type: "geojson", data: EMPTY_FC },
      "places-safe": {
        type: "geojson",
        data: EMPTY_FC,
        cluster: true,
        clusterRadius: 46,
        clusterMaxZoom: 14,
      },
      "places-evac": {
        type: "geojson",
        data: EMPTY_FC,
        cluster: true,
        clusterRadius: 46,
        clusterMaxZoom: 14,
      },
      "study-area": { type: "geojson", data: EMPTY_FC },
      "route-alt": { type: "geojson", data: EMPTY_FC },
      "route-active": { type: "geojson", data: EMPTY_FC },
    },
    layers: [
      {
        id: "background",
        type: "background",
        paint: { "background-color": "#0b1220" },
      },
      {
        id: "osm-raster",
        type: "raster",
        source: "osm-raster",
        layout: { visibility: online ? "visible" : "none" },
        paint: {
          "raster-opacity": 0.9,
          "raster-saturation": -0.25,
          "raster-contrast": -0.04,
          "raster-brightness-max": 0.94,
        },
      },
      {
        id: "hillshade",
        type: "hillshade",
        source: "dem",
        layout: { visibility: "none" },
        paint: {
          "hillshade-exaggeration": 0.55,
          "hillshade-shadow-color": "#0b1220",
          "hillshade-highlight-color": "#f8fafc",
          "hillshade-accent-color": "#334155",
        },
      },
      {
        id: "water-polygons",
        type: "fill",
        source: "water-polygons",
        paint: { "fill-color": "#1E88E5", "fill-opacity": 0.34 },
      },
      {
        id: "water-lines",
        type: "line",
        source: "water-lines",
        layout: roadLineLayout,
        paint: {
          "line-color": "#29B6F6",
          "line-width": widthAt(1.8),
          "line-opacity": 0.9,
        },
      },
      {
        id: "zone-fill",
        type: "fill",
        source: "zones",
        paint: {
          "fill-color": ZONE_COLOR_EXPR,
          "fill-opacity": ["case", ["==", ["get", "risk"], "grey"], 0.06, 0.16],
        },
      },
      {
        id: "buildings-2d",
        type: "fill",
        source: "buildings",
        layout: { visibility: "none" },
        paint: {
          "fill-color": "#94A3B8",
          "fill-opacity": 0.22,
          "fill-outline-color": "#CBD5E1",
        },
      },
      {
        id: "buildings-3d",
        type: "fill-extrusion",
        source: "buildings",
        layout: { visibility: "none" },
        paint: {
          "fill-extrusion-color": [
            "interpolate",
            ["linear"],
            ["get", "height"],
            3,
            "#64748B",
            12,
            "#94A3B8",
            40,
            "#CBD5E1",
          ],
          "fill-extrusion-height": ["get", "height"],
          "fill-extrusion-base": 0,
          "fill-extrusion-opacity": 0.5,
          "fill-extrusion-vertical-gradient": true,
        },
      },
      {
        id: "study-area-line",
        type: "line",
        source: "study-area",
        layout: roadLineLayout,
        paint: {
          "line-color": "#E2E8F0",
          "line-width": 1.2,
          "line-opacity": 0.45,
          "line-dasharray": [3, 2],
        },
      },
      // Colored polygon boundaries are intentionally placed after buildings and
      // with opaque lines so 3D terrain/buildings cannot hide them.
      {
        id: "zone-line-casing",
        type: "line",
        source: "zones",
        layout: roadLineLayout,
        paint: {
          "line-color": "#000000",
          "line-width": widthAt(5.2),
          "line-opacity": 0.45,
        },
      },
      {
        id: "zone-line",
        type: "line",
        source: "zones",
        layout: roadLineLayout,
        paint: {
          "line-color": ZONE_COLOR_EXPR,
          "line-width": widthAt(3.0),
          "line-opacity": 1,
        },
      },
      {
        id: "zone-line-selected-casing",
        type: "line",
        source: "zones",
        filter: ["==", ["get", "id"], NONE_ID],
        layout: roadLineLayout,
        paint: {
          "line-color": "#FFFFFF",
          "line-width": widthAt(9.0),
          "line-opacity": 0.92,
        },
      },
      {
        id: "zone-line-selected",
        type: "line",
        source: "zones",
        filter: ["==", ["get", "id"], NONE_ID],
        layout: roadLineLayout,
        paint: {
          "line-color": ZONE_COLOR_EXPR,
          "line-width": widthAt(5.8),
          "line-opacity": 1,
        },
      },
      {
        id: "roads-residential",
        type: "line",
        source: "roads",
        filter: ["==", ["get", "category"], "residential"],
        layout: roadLineLayout,
        paint: {
          "line-color": ROAD_COLORS.residential,
          "line-width": widthAt(1.6),
          "line-opacity": 0.9,
        },
      },
      {
        id: "roads-secondary",
        type: "line",
        source: "roads",
        filter: ["==", ["get", "category"], "secondary"],
        layout: roadLineLayout,
        paint: {
          "line-color": ROAD_COLORS.secondary,
          "line-width": widthAt(2.4),
          "line-opacity": 0.95,
        },
      },
      {
        id: "roads-main",
        type: "line",
        source: "roads",
        filter: ["==", ["get", "category"], "main"],
        layout: roadLineLayout,
        paint: {
          "line-color": ROAD_COLORS.main,
          "line-width": widthAt(3.2),
          "line-opacity": 0.98,
        },
      },
      {
        id: "roads-bridge",
        type: "line",
        source: "roads",
        filter: ["==", ["get", "bridge"], true],
        layout: roadLineLayout,
        paint: {
          "line-color": ROAD_COLORS.bridge,
          "line-width": widthAt(4.0),
          "line-opacity": 1,
        },
      },
      {
        id: "roads-flooded",
        type: "line",
        source: "roads",
        filter: [
          "any",
          ["==", ["get", "flooded"], true],
          ["==", ["get", "unsafe"], true],
        ],
        layout: roadLineLayout,
        paint: {
          "line-color": ROAD_COLORS.flooded,
          "line-width": widthAt(4.2),
          "line-opacity": 0.95,
        },
      },
      {
        id: "roads-selected",
        type: "line",
        source: "roads",
        filter: ["==", ["get", "id"], NONE_ID],
        layout: roadLineLayout,
        paint: {
          "line-color": "#FFFFFF",
          "line-width": widthAt(6.6),
          "line-opacity": 0.95,
        },
      },
      {
        id: "safe-clusters",
        type: "circle",
        source: "places-safe",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#26C6DA",
          "circle-opacity": 0.82,
          "circle-radius": ["step", ["get", "point_count"], 14, 10, 20, 30, 28],
          "circle-stroke-color": "#0b1220",
          "circle-stroke-width": 1.5,
        },
      },
      {
        id: "evac-clusters",
        type: "circle",
        source: "places-evac",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#FFB300",
          "circle-opacity": 0.85,
          "circle-radius": ["step", ["get", "point_count"], 14, 10, 20, 30, 28],
          "circle-stroke-color": "#0b1220",
          "circle-stroke-width": 1.5,
        },
      },
      {
        id: "safe-points",
        type: "circle",
        source: "places-safe",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": "#26C6DA",
          "circle-opacity": 0.85,
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            3.2,
            13,
            5.5,
            16,
            8,
            19,
            12,
          ],
          "circle-stroke-color": "#0b1220",
          "circle-stroke-width": 1.4,
        },
      },
      {
        id: "evac-points",
        type: "circle",
        source: "places-evac",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": [
            "case",
            ["==", ["get", "verified"], true],
            "#00E676",
            "#FFB300",
          ],
          "circle-opacity": [
            "case",
            ["==", ["get", "verified"], true],
            0.95,
            0.4,
          ],
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            3.6,
            12,
            6,
            16,
            9,
            19,
            13,
          ],
          "circle-stroke-color": [
            "case",
            ["==", ["get", "verified"], true],
            "#064E3B",
            "#FFD54F",
          ],
          "circle-stroke-width": 1.8,
        },
      },
      {
        id: "places-destination",
        type: "circle",
        source: "places-evac",
        filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "id"], NONE_ID]],
        paint: {
          "circle-color": "rgba(0,0,0,0)",
          "circle-radius": 15,
          "circle-stroke-color": "#00E5FF",
          "circle-stroke-width": 3,
          "circle-stroke-opacity": 0.95,
        },
      },
      {
        id: "places-selected",
        type: "circle",
        source: "places-evac",
        filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "id"], NONE_ID]],
        paint: {
          "circle-color": "#FFFFFF",
          "circle-opacity": 0.1,
          "circle-radius": 12,
          "circle-stroke-color": "#FFFFFF",
          "circle-stroke-width": 2.2,
        },
      },
      {
        id: "places-selected-safe",
        type: "circle",
        source: "places-safe",
        filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "id"], NONE_ID]],
        paint: {
          "circle-color": "#FFFFFF",
          "circle-opacity": 0.1,
          "circle-radius": 12,
          "circle-stroke-color": "#FFFFFF",
          "circle-stroke-width": 2.2,
        },
      },
      {
        id: "route-alt",
        type: "line",
        source: "route-alt",
        layout: roadLineLayout,
        paint: {
          "line-color": "#CBD5E1",
          "line-width": widthAt(3.2),
          "line-opacity": 0.6,
          "line-dasharray": [1.5, 1.2],
        },
      },
      {
        id: "route-casing",
        type: "line",
        source: "route-active",
        layout: roadLineLayout,
        paint: {
          "line-color": "#000000",
          "line-width": widthAt(7.6),
          "line-opacity": 0.55,
        },
      },
      {
        id: "route-active",
        type: "line",
        source: "route-active",
        layout: roadLineLayout,
        paint: {
          "line-color": [
            "case",
            ["==", ["get", "compromised"], true],
            "#FF1744",
            "#00E5FF",
          ],
          "line-width": widthAt(5.0),
          "line-opacity": 1,
        },
      },
    ],
  };
  return style as unknown as StyleSpecification;
}

/* -------------------------------------------------------
 * DOM marker helpers
 * ----------------------------------------------------- */

const SENSOR_COLOR: Record<string, string> = {
  LOW: "#00E676",
  MEDIUM: "#FFB300",
  HIGH: "#FF9100",
  CRITICAL: "#FF1744",
};

function el(tag: "div", css: string, text?: string): HTMLDivElement;
function el(tag: "button", css: string, text?: string): HTMLButtonElement;
function el(tag: "div" | "button", css: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.style.cssText = css;
  if (text != null) node.textContent = text;
  return node;
}

/* -------------------------------------------------------
 * Component
 * ----------------------------------------------------- */

export default function MapCanvas(props: MapCanvasProps) {
  const {
    zones,
    edges,
    places,
    buildings,
    layers,
    viewMode,
    online,
    route,
    alternatives,
    destinationPlaceId = null,
    user,
    userStale,
    manualPin,
    pickMode,
    selectedPlaceId,
    selectedZoneId,
    selectedRoadId,
    sensors,
    selectedSensorId,
    onPickPoint,
    onSelectPlace,
    onSelectZone,
    onSelectRoad,
    onSelectSensor,
    handleRef,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const terrainOnRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  // Latest values for event handlers registered once at map creation.
  const latestRef = useRef({
    layers,
    pickMode,
    onPickPoint,
    onSelectPlace,
    onSelectZone,
    onSelectRoad,
    onSelectSensor,
  });
  latestRef.current = {
    layers,
    pickMode,
    onPickPoint,
    onSelectPlace,
    onSelectZone,
    onSelectRoad,
    onSelectSensor,
  };
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;

  /* ---------------- Create map once ---------------- */
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container,
        style: buildStyle(online),
        center: [CITY_CENTER.lng, CITY_CENTER.lat],
        zoom: 11.6,
        minZoom: 9.5,
        maxZoom: 18,
        maxPitch: 70,
        pitch: viewModeRef.current === "3d" ? 55 : 0,
        bearing: viewModeRef.current === "3d" ? -18 : 0,
        maxBounds: [
          [BOUNDS.minLng - 0.12, BOUNDS.minLat - 0.1],
          [BOUNDS.maxLng + 0.12, BOUNDS.maxLat + 0.1],
        ],
        attributionControl: false,
        dragRotate: viewModeRef.current === "3d",
        pitchWithRotate: viewModeRef.current === "3d",
        renderWorldCopies: false,
        fadeDuration: 0,
      });
    } catch {
      setFailed(true);
      return;
    }
    mapRef.current = map;

    if (viewModeRef.current !== "3d") {
      map.touchPitch.disable();
    }

    map.on("load", () => {
      if (mapRef.current !== map) return;

      // Initial data.
      const source = (id: string) => map.getSource(id) as GeoJSONSource | undefined;
      source("zones")?.setData(asGeoData(zonesGeoJson(zones)));
      source("roads")?.setData(asGeoData(roadsGeoJson(edges)));
      source("buildings")?.setData(asGeoData(buildingsGeoJson(buildings)));
      const water = waterGeoJson(CITY.water);
      source("water-polygons")?.setData(asGeoData(water.polygons));
      source("water-lines")?.setData(asGeoData(water.lines));
      source("study-area")?.setData(asGeoData(studyAreaGeoJson()));
      source("places-safe")?.setData(asGeoData(placesGeoJson(places, "safe")));
      source("places-evac")?.setData(asGeoData(placesGeoJson(places, "evac")));

      // Initial visibility (the online toggle effect already ran before load).
      map.setLayoutProperty("osm-raster", "visibility", online ? "visible" : "none");
      setReady(true);
    });

    map.on("error", () => {
      // Tile/network errors are non-fatal; bundled layers keep rendering.
    });

    const roadLayerIds = [
      "roads-main",
      "roads-secondary",
      "roads-residential",
      "roads-bridge",
      "roads-flooded",
    ];

    map.on("click", (event) => {
      const state = latestRef.current;
      if (state.pickMode) {
        state.onPickPoint(event.lngLat.lat, event.lngLat.lng);
        return;
      }
      const queryLayers: string[] = [];
      if (state.layers.safeLocations) queryLayers.push("safe-points", "safe-clusters");
      if (state.layers.evacuationCentres) queryLayers.push("evac-points", "evac-clusters");
      if (state.layers.roads) {
        queryLayers.push("roads-main", "roads-secondary", "roads-residential", "roads-bridge");
      }
      if (state.layers.floodedRoads) queryLayers.push("roads-flooded");
      if (state.layers.zoneColors) queryLayers.push("zone-fill");
      const existing = queryLayers.filter((id) => map.getLayer(id));
      if (existing.length === 0) return;
      const hits = map.queryRenderedFeatures(event.point, { layers: existing });
      if (hits.length === 0) return;

      // Priority: individual facilities → clusters → roads → zone fill.
      const placeHit = hits.find(
        (hit) => hit.layer.id === "safe-points" || hit.layer.id === "evac-points",
      );
      const placeId = placeHit?.properties?.["id"];
      if (placeId != null) {
        state.onSelectPlace(String(placeId));
        return;
      }
      const clusterHit = hits.find(
        (hit) => hit.layer.id === "safe-clusters" || hit.layer.id === "evac-clusters",
      );
      if (clusterHit) {
        map.easeTo({
          center: event.lngLat,
          zoom: Math.min(16.5, map.getZoom() + 2),
          duration: 500,
        });
        return;
      }
      const roadHit = hits.find((hit) => roadLayerIds.includes(hit.layer.id));
      const roadId = roadHit?.properties?.["id"];
      if (roadId != null) {
        state.onSelectRoad(String(roadId));
        return;
      }
      const zoneHit = hits.find((hit) => hit.layer.id === "zone-fill");
      const zoneId = zoneHit?.properties?.["id"];
      if (zoneId != null) state.onSelectZone(String(zoneId));
    });

    return () => {
      markersRef.current.forEach((marker) => marker.remove());
      markersRef.current = [];
      terrainOnRef.current = false;
      mapRef.current = null;
      map.remove();
    };
    // Map is created once; handlers read latest values via latestRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- Source data updates ---------------- */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource("zones") as GeoJSONSource | undefined)?.setData(
      asGeoData(zonesGeoJson(zones)),
    );
  }, [zones, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource("roads") as GeoJSONSource | undefined)?.setData(
      asGeoData(roadsGeoJson(edges)),
    );
  }, [edges, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource("buildings") as GeoJSONSource | undefined)?.setData(
      asGeoData(buildingsGeoJson(buildings)),
    );
  }, [buildings, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource("places-safe") as GeoJSONSource | undefined)?.setData(
      asGeoData(placesGeoJson(places, "safe")),
    );
    (map.getSource("places-evac") as GeoJSONSource | undefined)?.setData(
      asGeoData(placesGeoJson(places, "evac")),
    );
  }, [places, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const water = waterGeoJson(CITY.water);
    (map.getSource("water-polygons") as GeoJSONSource | undefined)?.setData(
      asGeoData(water.polygons),
    );
    (map.getSource("water-lines") as GeoJSONSource | undefined)?.setData(
      asGeoData(water.lines),
    );
    (map.getSource("study-area") as GeoJSONSource | undefined)?.setData(
      asGeoData(studyAreaGeoJson()),
    );
  }, [ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource("route-active") as GeoJSONSource | undefined)?.setData(
      asGeoData(routeGeoJson(route)),
    );
    (map.getSource("route-alt") as GeoJSONSource | undefined)?.setData(
      asGeoData(routesGeoJson(alternatives)),
    );
  }, [route, alternatives, ready]);

  /* ---------------- Layer visibility ---------------- */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
      }
    };
    const is3d = viewMode === "3d";

    setVis("osm-raster", online);
    setVis("hillshade", is3d && layers.terrain);

    const terrainShouldBeOn = is3d && layers.terrain;
    if (terrainShouldBeOn !== terrainOnRef.current) {
      map.setTerrain(terrainShouldBeOn ? { source: "dem", exaggeration: 1.6 } : null);
      terrainOnRef.current = terrainShouldBeOn;
    }

    setVis("water-polygons", layers.water);
    setVis("water-lines", layers.water);
    setVis("zone-fill", layers.zoneColors);
    setVis("zone-line-casing", layers.zoneBoundaries);
    setVis("zone-line", layers.zoneBoundaries);
    setVis("zone-line-selected-casing", layers.zoneBoundaries);
    setVis("zone-line-selected", layers.zoneBoundaries);
    setVis("study-area-line", layers.zoneBoundaries);
    setVis("buildings-2d", layers.buildings && !is3d);
    setVis("buildings-3d", layers.buildings && is3d);
    setVis("roads-residential", layers.roads);
    setVis("roads-secondary", layers.roads);
    setVis("roads-main", layers.roads);
    setVis("roads-bridge", layers.roads);
    setVis("roads-flooded", layers.floodedRoads);
    setVis("safe-clusters", layers.safeLocations);
    setVis("safe-points", layers.safeLocations);
    setVis("evac-clusters", layers.evacuationCentres);
    setVis("evac-points", layers.evacuationCentres);
  }, [layers, viewMode, online, ready]);

  /* ---------------- 2D / 3D camera ---------------- */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (viewMode === "3d") {
      map.dragRotate.enable();
      map.touchPitch.enable();
      map.easeTo({
        pitch: 55,
        bearing: map.getBearing() === 0 ? -18 : map.getBearing(),
        duration: 700,
      });
    } else {
      map.dragRotate.disable();
      map.touchPitch.disable();
      map.easeTo({ pitch: 0, bearing: 0, duration: 700 });
    }
  }, [viewMode, ready]);

  /* ---------------- Cursor for pick mode ---------------- */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.getCanvas().style.cursor = pickMode ? "crosshair" : "";
  }, [pickMode, ready]);

  /* ---------------- Selection filters ---------------- */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const filter = ["==", ["get", "id"], selectedZoneId ?? NONE_ID];
    for (const id of ["zone-line-selected-casing", "zone-line-selected"]) {
      if (map.getLayer(id)) map.setFilter(id, filter as never);
    }
  }, [selectedZoneId, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const filter = ["==", ["get", "id"], selectedRoadId ?? NONE_ID];
    if (map.getLayer("roads-selected")) map.setFilter("roads-selected", filter as never);
  }, [selectedRoadId, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const selectedEvac = [
      "all",
      ["!", ["has", "point_count"]],
      ["==", ["get", "id"], selectedPlaceId ?? NONE_ID],
    ];
    const destinationEvac = [
      "all",
      ["!", ["has", "point_count"]],
      ["==", ["get", "id"], destinationPlaceId ?? NONE_ID],
    ];
    if (map.getLayer("places-selected")) map.setFilter("places-selected", selectedEvac as never);
    if (map.getLayer("places-selected-safe")) {
      map.setFilter("places-selected-safe", [
        "all",
        ["!", ["has", "point_count"]],
        ["==", ["get", "id"], selectedPlaceId ?? NONE_ID],
      ] as never);
    }
    if (map.getLayer("places-destination")) {
      map.setFilter("places-destination", destinationEvac as never);
    }
  }, [selectedPlaceId, destinationPlaceId, ready]);

  /* ---------------- DOM markers (labels, sensors, GPS) ---------------- */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = [];
    const owned: maplibregl.Marker[] = [];
    const add = (marker: maplibregl.Marker) => {
      marker.addTo(map);
      owned.push(marker);
    };

    // Zone labels (always visible, selected zone highlighted).
    for (const feature of zonesLabelGeoJson(zones).features) {
      const props = feature.properties as {
        id?: string;
        label?: string;
        risk?: string;
        color?: string;
      };
      const coords = feature.geometry.coordinates as [number, number];
      const zoneId = props.id ?? "";
      const color = props.color ?? "#9E9E9E";
      const selected = zoneId === selectedZoneId;
      const label = el(
        "button",
        [
          "pointer-events:auto",
          "cursor:pointer",
          "white-space:nowrap",
          "border-radius:9999px",
          "padding:2px 6px",
          "font:800 9px/1.15 ui-sans-serif,system-ui,sans-serif",
          "letter-spacing:0.02em",
          "box-shadow:0 2px 8px rgba(0,0,0,0.55)",
          `border:${selected ? 2 : 1.2}px solid ${color}`,
          `color:${selected ? "#0b1220" : color}`,
          `background:${selected ? color : "rgba(8,15,28,0.88)"}`,
          selected ? "transform:scale(1.08)" : "",
          "user-select:none",
        ].join(";"),
        props.label ?? "",
      );
      label.type = "button";
      label.title = `${props.label ?? ""} — modeled flood-exposure zone (not an official hazard boundary)`;
      label.setAttribute("aria-label", props.label ?? "Zone label");
      label.addEventListener("click", (event) => {
        event.stopPropagation();
        latestRef.current.onSelectZone(zoneId);
      });
      const marker = new maplibregl.Marker({ element: label, anchor: "center" })
        .setLngLat(coords)
        .setOffset([0, 0]);
      add(marker);
    }

    // Registered sensors (operational overlay, always shown).
    for (const sensor of sensors) {
      const selected = sensor.id === selectedSensorId;
      const color = SENSOR_COLOR[sensor.level ?? ""] ?? "#94A3B8";
      const node = el(
        "button",
        [
          "pointer-events:auto",
          "display:flex",
          "align-items:center",
          "justify-content:center",
          "width:26px",
          "height:26px",
          "border-radius:9999px",
          `border:2px ${sensor.simulated ? "dashed" : "solid"} ${color}`,
          "background:rgba(8,15,28,0.9)",
          `box-shadow:${selected ? "0 0 0 3px #ffffff, 0 2px 10px rgba(0,0,0,0.6)" : "0 2px 8px rgba(0,0,0,0.5)"}`,
          "color:#f8fafc",
          "font:900 11px/1 ui-sans-serif,system-ui,sans-serif",
          "cursor:pointer",
          sensor.active ? "" : "opacity:0.5",
        ].join(";"),
        sensor.simulated ? "S" : "P",
      );
      node.type = "button";
      node.title = `${sensor.name} (${sensor.simulated ? "simulated device" : "physical sensor"}${sensor.active ? "" : ", inactive"})`;
      node.setAttribute("aria-label", sensor.name);
      node.addEventListener("click", (event) => {
        event.stopPropagation();
        latestRef.current.onSelectSensor(sensor.id);
      });
      add(new maplibregl.Marker({ element: node, anchor: "center" }).setLngLat([sensor.lng, sensor.lat]));
    }

    // Live / last-known GPS position.
    if (user && layers.gpsLocation) {
      const inside = isInsideOfflineMap(user);
      if (inside) {
        const gps = el(
          "div",
          [
            "width:18px",
            "height:18px",
            "border-radius:9999px",
            `background:${userStale ? "#FFB300" : "#2196F3"}`,
            `border:3px solid ${userStale ? "#78350F" : "#ffffff"}`,
            `box-shadow:0 0 0 6px ${userStale ? "rgba(255,179,0,0.22)" : "rgba(33,150,243,0.25)"}, 0 2px 10px rgba(0,0,0,0.5)`,
          ].join(";"),
        );
        gps.title = userStale ? "Last known position (stale)" : "Current position";
        add(new maplibregl.Marker({ element: gps, anchor: "center" }).setLngLat([user.lng, user.lat]));
      }
    }

    // Manually selected position.
    if (manualPin) {
      const pin = el(
        "div",
        [
          "display:flex",
          "align-items:center",
          "justify-content:center",
          "width:24px",
          "height:24px",
          "border-radius:9999px",
          "background:#FF4081",
          "border:2px solid #ffffff",
          "color:#ffffff",
          "font:900 12px/1 ui-sans-serif,system-ui,sans-serif",
          "box-shadow:0 2px 10px rgba(0,0,0,0.55)",
        ].join(";"),
        "✚",
      );
      pin.title = "Manual position";
      add(new maplibregl.Marker({ element: pin, anchor: "center" }).setLngLat([manualPin.lng, manualPin.lat]));
    }

    // Selected place label (name + verification tag).
    const selectedPlace = places.find((place) => place.id === selectedPlaceId);
    if (selectedPlace) {
      const verified = selectedPlace.isVerifiedShelter;
      const isEvac =
        selectedPlace.nameGroup === "evacuation_centre" ||
        selectedPlace.nameGroup === "shelter" ||
        verified;
      const accent = verified ? "#00E676" : isEvac ? "#FFB300" : "#26C6DA";
      const tag = verified
        ? "Verified shelter"
        : isEvac
          ? "Potential evacuation location — unverified"
          : "Public facility — unverified";
      const wrap = el("div", "display:flex;flex-direction:column;align-items:center;gap:2px;pointer-events:none;");
      const nameEl = el(
        "div",
        [
          "white-space:nowrap",
          "max-width:220px",
          "overflow:hidden",
          "text-overflow:ellipsis",
          "border-radius:10px",
          `border:1.5px solid ${accent}`,
          "background:rgba(8,15,28,0.94)",
          "color:#f8fafc",
          "padding:4px 8px",
          "font:800 11px/1.2 ui-sans-serif,system-ui,sans-serif",
          "box-shadow:0 4px 14px rgba(0,0,0,0.55)",
        ].join(";"),
        selectedPlace.name,
      );
      const tagEl = el(
        "div",
        [
          `color:${accent}`,
          "font:700 8px/1.2 ui-sans-serif,system-ui,sans-serif",
          "text-transform:uppercase",
          "letter-spacing:0.05em",
          "text-shadow:0 1px 4px rgba(0,0,0,0.9)",
        ].join(";"),
        tag,
      );
      wrap.append(nameEl, tagEl);
      add(
        new maplibregl.Marker({ element: wrap, anchor: "bottom" })
          .setLngLat([selectedPlace.lng, selectedPlace.lat])
          .setOffset([0, -14]),
      );
    }

    // Route destination label.
    const lastNode = route?.nodes[route.nodes.length - 1] ?? null;
    if (route && lastNode) {
      const destName =
        places.find((place) => place.id === destinationPlaceId)?.name ?? "Destination";
      const pill = el(
        "div",
        [
          "white-space:nowrap",
          "border-radius:9999px",
          "border:1.5px solid #00E5FF",
          "background:rgba(8,15,28,0.94)",
          "color:#00E5FF",
          "padding:3px 8px",
          "font:800 10px/1.2 ui-sans-serif,system-ui,sans-serif",
          "box-shadow:0 3px 10px rgba(0,0,0,0.55)",
          "pointer-events:none",
        ].join(";"),
        `⚑ ${destName}`,
      );
      add(
        new maplibregl.Marker({ element: pill, anchor: "bottom" })
          .setLngLat([lastNode.lng, lastNode.lat])
          .setOffset([0, -6]),
      );
    }

    markersRef.current = owned;
  }, [
    ready,
    zones,
    selectedZoneId,
    sensors,
    selectedSensorId,
    user,
    userStale,
    layers.gpsLocation,
    manualPin,
    places,
    selectedPlaceId,
    route,
    destinationPlaceId,
  ]);

  /* ---------------- Imperative handle ---------------- */
  useEffect(() => {
    if (!ready) {
      handleRef(null);
      return;
    }
    const api: MapCanvasHandle = {
      focus: (lat, lng, zoom) => {
        const map = mapRef.current;
        if (!map) return;
        map.easeTo({
          center: [lng, lat],
          zoom: zoom ?? Math.max(map.getZoom(), 14.5),
          duration: 700,
        });
      },
      zoomIn: () => {
        mapRef.current?.zoomIn({ duration: 250 });
      },
      zoomOut: () => {
        mapRef.current?.zoomOut({ duration: 250 });
      },
      fitPoints: (points) => {
        const map = mapRef.current;
        if (!map || points.length === 0) return;
        const first = points[0];
        if (!first) return;
        if (points.length === 1) {
          map.easeTo({ center: [first.lng, first.lat], zoom: 15, duration: 700 });
          return;
        }
        const bounds = new maplibregl.LngLatBounds();
        for (const point of points) bounds.extend([point.lng, point.lat]);
        map.fitBounds(bounds, {
          padding: { top: 96, bottom: 110, left: 48, right: 56 },
          maxZoom: 15.5,
          duration: 700,
        });
      },
      reset: () => {
        const map = mapRef.current;
        if (!map) return;
        map.easeTo({
          center: [CITY_CENTER.lng, CITY_CENTER.lat],
          zoom: 11.6,
          pitch: viewModeRef.current === "3d" ? 55 : 0,
          bearing: viewModeRef.current === "3d" ? -18 : 0,
          duration: 600,
        });
      },
    };
    handleRef(api);
    return () => handleRef(null);
  }, [ready, handleRef]);

  /* ---------------- Render ---------------- */
  if (failed) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-slate-950 p-6 text-center">
        <p className="text-sm font-bold text-slate-100">Map renderer unavailable</p>
        <p className="max-w-sm text-xs leading-relaxed text-slate-400">
          The 2D/3D WebGL map could not start on this device. Bundled data, zone and road
          details, routing, and live status remain available in the panels.
        </p>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full bg-slate-950">
      {/* MapLibre's injected `.maplibregl-map { position: relative }` rule overrides
          Tailwind `absolute` on the same node, so keep the absolutely-filled
          wrapper separate and let the map container fill it. */}
      <div className="absolute inset-0">
        <div ref={containerRef} className="h-full w-full" />
      </div>
      {!ready && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/70">
          <span className="rounded-full border border-slate-700 bg-slate-900/90 px-3 py-1 text-[11px] font-bold text-slate-200 shadow-lg">
            Loading 2D/3D map renderer…
          </span>
        </div>
      )}
      <span className="sr-only">
        Real Kakinada 2D/3D map: {zones.length || BASE_ZONES.length} modeled exposure zones,{" "}
        {edges.length} road segments, {places.length} public facilities.
      </span>
    </div>
  );
}
