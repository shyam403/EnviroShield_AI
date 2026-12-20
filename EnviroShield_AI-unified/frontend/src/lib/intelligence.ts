/**
 * On-device intelligence layer.
 *
 * Deterministic rule engine that scores hazards, ranks destinations and
 * searches the real Kakinada public-facility dataset — no model download,
 * works fully offline. The exported `ScoringEngine` shape is the seam a
 * learned model can slot into later.
 *
 * All flood-exposure risk here is MODELED from DEM + mapped water proximity
 * unless explicitly supplied by a synced official alert. Facilities from OSM
 * are unverified public locations, not confirmed government shelters.
 */

import type { Place, Risk, RoadEdge, Zone } from "@/data/city";
import {
  BASE_ZONES,
  CITY,
  distanceM,
  isInsideOfflineMap,
  riskAt,
  terrainElevationAt,
} from "@/data/city";
import type { Graph, Route } from "./routing";
import { findSafeRoutes, nearestGraphNode } from "./routing";
import type { RoadClosure, ShelterStatus } from "./sync";

export interface ScoringEngine {
  name: string;
  /** Applies live road closures and (if different) synced zones on top of the bundled road network. */
  applyReports: (edges: RoadEdge[], zones: Zone[], closures: RoadClosure[]) => RoadEdge[];
}

/** Per-edge geometry cache used by the rule engine (populated at startup). */
export const EDGE_MIDPOINTS = new Map<string, { lat: number; lng: number }>();
const EDGE_PATHS = new Map<string, { lat: number; lng: number }[]>();

export function indexEdgeGeometry(
  edges: RoadEdge[],
  nodeById: Map<string, { lat: number; lng: number }>,
) {
  for (const e of edges) {
    const a = nodeById.get(e.a);
    const b = nodeById.get(e.b);
    let path: { lat: number; lng: number }[];
    if (e.geometry.length >= 2) {
      path = e.geometry.map(([lat, lng]) => ({ lat, lng }));
    } else if (a && b) {
      path = [a, b];
    } else {
      continue;
    }
    EDGE_PATHS.set(e.id, path);
    const mid = path[Math.floor(path.length / 2)] ?? path[0];
    if (mid) EDGE_MIDPOINTS.set(e.id, { lat: mid.lat, lng: mid.lng });
  }
}

/** Planar approximation of the distance (m) from a point to a polyline. */
function pointToPathDistanceM(
  lat: number,
  lng: number,
  path: { lat: number; lng: number }[],
): number {
  if (!path.length) return Infinity;
  const cos = Math.cos((lat * Math.PI) / 180);
  const toX = (lng2: number) => (lng2 - lng) * 111320 * cos;
  const toY = (lat2: number) => (lat2 - lat) * 110540;
  if (path.length === 1) {
    const p = path[0] as { lat: number; lng: number };
    return Math.hypot(toX(p.lng), toY(p.lat));
  }
  let best = Infinity;
  for (let i = 0; i < path.length - 1; i += 1) {
    const p = path[i] as { lat: number; lng: number };
    const q = path[i + 1] as { lat: number; lng: number };
    const ax = toX(p.lng);
    const ay = toY(p.lat);
    const bx = toX(q.lng);
    const by = toY(q.lat);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const cx = ax + dx * t;
    const cy = ay + dy * t;
    const d = Math.hypot(cx, cy);
    if (d < best) best = d;
  }
  return best;
}

const RISK_SEVERITY: Record<Risk, number> = {
  red: 4,
  yellow: 3,
  green: 2,
  grey: 1,
  none: 0,
};

function worstRisk(risks: Risk[]): Risk {
  let worst: Risk = "none";
  for (const risk of risks) {
    if (RISK_SEVERITY[risk] > RISK_SEVERITY[worst]) worst = risk;
  }
  return worst === "none" ? "grey" : worst;
}

const CLOSURE_RADIUS_M = 85;

/** Re-derives per-edge risk from the current zone set and live road closures. */
export const ruleEngine: ScoringEngine = {
  name: "Rule-based safety engine",
  applyReports: (edges, zones, closures) =>
    edges.map((edge) => {
      const next = { ...edge };
      const path = EDGE_PATHS.get(edge.id);
      const usesBaseZones = zones === BASE_ZONES || zones.length === 0;

      if (!usesBaseZones && path && path.length) {
        // Synced/overridden zones: sample along the edge and keep the worst class.
        const step = Math.max(1, Math.floor(path.length / 5));
        const risks: Risk[] = [];
        for (let i = 0; i < path.length; i += step) {
          const pt = path[i];
          if (pt) risks.push(riskAt(pt.lat, pt.lng, zones).risk);
        }
        const last = path[path.length - 1];
        if (last) risks.push(riskAt(last.lat, last.lng, zones).risk);
        next.risk = worstRisk(risks);
      } else if (usesBaseZones) {
        // Bundled edges already carry worst-along-geometry modeled risk.
        next.risk = edge.risk;
      }

      let flooded = edge.flooded;
      let unsafe = edge.unsafe;

      if (path && closures.length) {
        for (const closure of closures) {
          if (closure.passable) continue;
          const d = pointToPathDistanceM(closure.lat, closure.lng, path);
          if (d <= CLOSURE_RADIUS_M) {
            flooded = true;
            if (edge.bridge) unsafe = true;
          }
        }
      }

      next.flooded = flooded;
      next.unsafe = unsafe;
      return next;
    }),
};

/* -------------------------------------------------------
 * SHELTER STATUS MERGE
 * ----------------------------------------------------- */

function isSyncedShelterMatch(place: Place, shelter: ShelterStatus): boolean {
  return (
    shelter.name.toLowerCase() === place.name.toLowerCase() ||
    (isInsideOfflineMap(shelter) && distanceM(place.lat, place.lng, shelter.lat, shelter.lng) < 200)
  );
}

/**
 * Merges synced shelter availability/status into the bundled place list and
 * appends synced shelters that are not already present. Capacity/occupancy are
 * only set when the sync records actually publish them — never invented.
 */
export function mergeShelterStatus(places: Place[], shelters: ShelterStatus[]): Place[] {
  if (!shelters.length) return places;

  const merged = places.map((p) => {
    const match = shelters.find((s) => isSyncedShelterMatch(p, s));
    if (!match) return p;
    const verified = (match as { verified?: boolean }).verified === true;
    return {
      ...p,
      isOpen: match.is_open,
      capacity: match.capacity ?? p.capacity,
      occupancy: match.occupancy ?? p.occupancy,
      contact: match.contact ?? p.contact,
      verification: verified ? ("verified_shelter" as const) : ("synced_shelter" as const),
      isVerifiedShelter: verified,
      source: match.source || p.source,
    };
  });

  const appended: Place[] = [];
  for (const shelter of shelters) {
    if (!isInsideOfflineMap(shelter)) continue;
    if (!Number.isFinite(shelter.lat) || !Number.isFinite(shelter.lng)) continue;
    const exists = places.some(
      (p) =>
        p.name.toLowerCase() === shelter.name.toLowerCase() ||
        distanceM(p.lat, p.lng, shelter.lat, shelter.lng) < 200,
    );
    if (exists) continue;
    if (appended.some((p) => isSyncedShelterMatch(p, shelter))) continue;
    const elev = terrainElevationAt(shelter.lat, shelter.lng);
    const risk = riskAt(shelter.lat, shelter.lng, BASE_ZONES);
    const verified = (shelter as { verified?: boolean }).verified === true;
    appended.push({
      id: `synced-${shelter.id}`,
      name: shelter.name,
      kind: shelter.kind ?? "shelter",
      facilityType: "synced_shelter",
      nameGroup: "shelter",
      lat: shelter.lat,
      lng: shelter.lng,
      nodeId: nearestGraphNode(CITY.nodes, shelter.lat, shelter.lng).id,
      accessDistanceM: null,
      elevationM: elev,
      waterDistanceM: null,
      zoneRisk: risk.risk,
      zoneId: risk.zone?.id ?? null,
      capacity: shelter.capacity ?? null,
      occupancy: shelter.occupancy ?? null,
      isOpen: shelter.is_open,
      contact: shelter.contact ?? null,
      operator: null,
      phone: null,
      isVerifiedShelter: verified,
      isPotentialEvacuationLocation: false,
      verification: verified ? "verified_shelter" : "synced_shelter",
      source: shelter.source || "Synced shelter status",
      sourceUrl: null,
    });
  }

  return appended.length ? [...merged, ...appended] : merged;
}

/* -------------------------------------------------------
 * RECOMMENDATIONS
 * ----------------------------------------------------- */

export interface Recommendation {
  place: Place;
  route: Route;
  /** True when no clean path exists and this route uses verified closures. */
  compromised: boolean;
}

const SAFE_KINDS: Place["kind"][] = [
  "shelter",
  "relief",
  "safe_zone",
  "hospital",
  "police",
  "fire_station",
  "school",
  "community_centre",
  "government",
];

function placePenalty(place: Place): number {
  let penalty = 0;
  if (place.isOpen === false) penalty += 28;
  if (place.occupancy != null && place.capacity != null && place.capacity > 0) {
    if (place.occupancy >= place.capacity) penalty += 14;
  }
  // Potential evacuation locations located in high modeled-exposure cells are
  // poor candidates; verified shelters are preferred when status is available.
  if (place.isPotentialEvacuationLocation && place.zoneRisk === "red") penalty += 22;
  if (place.isVerifiedShelter) penalty -= 6;
  return penalty;
}

/**
 * Ranks nearby public destinations by modeled route safety first, then travel
 * distance. Potential evacuation locations inside red modeled-exposure zones
 * are excluded (unless nothing else is available).
 */
export function recommendSafePlaces(
  graph: Graph,
  places: Place[],
  fromNodeId: string,
  opts: { kinds?: Place["kind"][]; limit?: number } = {},
): Recommendation[] {
  const kinds = opts.kinds ?? SAFE_KINDS;
  const from = graph.nodes.get(fromNodeId);
  if (!from) return [];

  const eligible = places.filter((p) => {
    if (!kinds.includes(p.kind) || !p.nodeId) return false;
    // Skip potential evacuation locations in high modeled-exposure zones.
    if (p.isPotentialEvacuationLocation && p.zoneRisk === "red") return false;
    return true;
  });

  const rankCandidates = (list: Place[]) =>
    list
      .map((p) => ({ p, straight: distanceM(from.lat, from.lng, p.lat, p.lng) }))
      .sort((a, b) => a.straight - b.straight)
      .slice(0, 12);

  const build = (list: Place[]): Recommendation[] => {
    const out: Recommendation[] = [];
    for (const c of rankCandidates(list)) {
      if (!c.p.nodeId) continue;
      const { routes, compromised } = findSafeRoutes(graph, fromNodeId, c.p.nodeId, 1);
      const route = routes[0];
      if (!route) continue;
      out.push({ place: c.p, route, compromised });
    }
    out.sort((a, b) => {
      const aRank = a.route.safetyScore - placePenalty(a.place);
      const bRank = b.route.safetyScore - placePenalty(b.place);
      return bRank - aRank || a.route.distanceM - b.route.distanceM;
    });
    return out.slice(0, opts.limit ?? 6);
  };

  const primary = build(eligible);
  if (primary.length > 0) return primary;

  // Fallback: red-zone potential locations only if nothing else is routable.
  const fallback = eligible.length < places.length
    ? places.filter((p) => kinds.includes(p.kind) && p.nodeId)
    : [];
  return fallback.length ? build(fallback) : [];
}

/* -------------------------------------------------------
 * SEARCH
 * ----------------------------------------------------- */

export function searchPlaces(places: Place[], query: string): Place[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const synonyms: Record<string, Place["kind"][]> = {
    shelter: ["shelter", "relief"],
    relief: ["relief"],
    food: ["relief"],
    hospital: ["hospital"],
    doctor: ["hospital"],
    clinic: ["hospital"],
    health: ["hospital"],
    police: ["police"],
    "fire station": ["fire_station"],
    fire: ["fire_station"],
    school: ["school"],
    college: ["school"],
    university: ["school"],
    education: ["school"],
    "community centre": ["community_centre"],
    "community center": ["community_centre"],
    community: ["community_centre"],
    evacuation: ["school", "community_centre", "shelter", "relief"],
    "safe zone": ["safe_zone", "shelter", "relief"],
    safe: ["safe_zone", "shelter", "relief"],
    "higher ground": ["safe_zone", "shelter", "relief"],
    government: ["government"],
    office: ["government"],
    collector: ["government"],
    landmark: ["landmark"],
  };
  const kinds = synonyms[q];
  if (kinds) {
    const filtered = places.filter((p) => kinds.includes(p.kind));
    if (filtered.length) return filtered;
  }
  return places.filter(
    (p) =>
      p.name.toLowerCase().includes(q) ||
      p.facilityType.toLowerCase().includes(q) ||
      p.kind.replace(/_/g, " ").includes(q),
  );
}
