/**
 * Offline-first evacuation routing on the bundled East Godavari town/facility graph.
 *
 * The graph, facility records and OSRM road geometry come from the local risk API
 * bundle, so route planning needs no internet. Costs use predicted town risk when
 * forecast data is available. Verified live road closures are not connected; the
 * planner applies any closures supplied in the bundle and always reports the
 * road-status limitation.
 */
import type {
  EvacuationEdge,
  EvacuationFacility,
  EvacuationNode,
  EvacuationResponse,
  GeoPoint,
  LocationsResponse,
  RiskLevel,
} from "@/lib/risk-prediction";

export interface RouteOrigin {
  nodeId?: string;
  lat?: number;
  lng?: number;
  label: string;
  source: "gps" | "town" | "manual";
  accuracyM?: number | null;
}

export interface SnapInfo {
  node: EvacuationNode;
  snapped: boolean;
  distanceM: number;
  label: string;
  note: string | null;
}

export interface PlannedRoute {
  id: string;
  destinationId: string;
  destinationName: string;
  destinationKind: string;
  destinationCandidate: boolean;
  isAlternative: boolean;
  nodes: EvacuationNode[];
  edges: EvacuationEdge[];
  geometry: GeoPoint[];
  roadNames: string[];
  distanceM: number;
  durationS: number;
  riskWeightedCost: number;
  maxRiskLevel: RiskLevel | null;
  maxRiskLocation: string | null;
  riskLevels: Array<{ locationId: string; name: string; level: RiskLevel; probabilityPercent: number }>;
  riskUnavailable: boolean;
  warnings: string[];
  summary: string;
}

export interface RoutePlanResult {
  origin: SnapInfo | null;
  routes: PlannedRoute[];
  error: string | null;
  roadSafetyStatus: "unavailable" | "available";
  roadSafetyMessage: string;
}

interface NodeRisk {
  locationId: string;
  name: string;
  level: RiskLevel;
  probability: number;
}

const RISK_ORDER: Record<RiskLevel, number> = { Low: 0, Moderate: 1, High: 2, Critical: 3 };

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const radius = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.sqrt(a));
}

export function formatRouteDistance(meters: number): string {
  if (!Number.isFinite(meters)) return "—";
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatRouteDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return remaining ? `${hours} h ${remaining} min` : `${hours} h`;
}

function buildRiskLookup(locationsData: LocationsResponse | null): Map<string, NodeRisk> {
  const lookup = new Map<string, NodeRisk>();
  if (!locationsData) return lookup;
  for (const item of locationsData.locations) {
    if (item.data_status === "ok" && item.today) {
      lookup.set(item.id, {
        locationId: item.id,
        name: item.name,
        level: item.today.risk_level,
        probability: item.today.flood_probability,
      });
    }
  }
  return lookup;
}

function riskPenalty(risk: NodeRisk | null): number {
  if (!risk) return 1;
  switch (risk.level) {
    case "Critical":
      return 6;
    case "High":
      return 3;
    case "Moderate":
      return 1.5;
    default:
      return 1;
  }
}

function nodeRisk(node: EvacuationNode, lookup: Map<string, NodeRisk>): NodeRisk | null {
  return lookup.get(node.town_id) ?? null;
}

interface QueueItem {
  id: string;
  cost: number;
}

function shortestPath(
  originId: string,
  destinationId: string,
  adjacency: Map<string, Array<{ edge: EvacuationEdge; nextId: string }>>,
  nodeById: Map<string, EvacuationNode>,
  lookup: Map<string, NodeRisk>,
  options: {
    closedEdgeIds: Set<string>;
    closedNodeIds: Set<string>;
    penalizedEdgeIds: Set<string>;
  },
): { nodeIds: string[]; edges: EvacuationEdge[]; cost: number } | null {
  if (options.closedNodeIds.has(originId) || options.closedNodeIds.has(destinationId)) return null;
  const dist = new Map<string, number>([[originId, 0]]);
  const prev = new Map<string, { nodeId: string; edge: EvacuationEdge }>();
  const queue: QueueItem[] = [{ id: originId, cost: 0 }];
  const done = new Set<string>();

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost);
    const current = queue.shift();
    if (!current) break;
    if (done.has(current.id)) continue;
    done.add(current.id);
    if (current.id === destinationId) break;

    for (const link of adjacency.get(current.id) ?? []) {
      const { edge, nextId } = link;
      if (options.closedEdgeIds.has(edge.id) || options.closedNodeIds.has(nextId)) continue;
      const fromNode = nodeById.get(current.id);
      const toNode = nodeById.get(nextId);
      if (!fromNode || !toNode) continue;
      const fromRisk = nodeRisk(fromNode, lookup);
      const toRisk = nodeRisk(toNode, lookup);
      const multiplier =
        ((riskPenalty(fromRisk) + riskPenalty(toRisk)) / 2) *
        (options.penalizedEdgeIds.has(edge.id) ? 2.8 : 1);
      const baseDuration = edge.duration_s > 0 ? edge.duration_s : edge.distance_m / 8;
      const nextCost = current.cost + baseDuration * multiplier;
      if (nextCost < (dist.get(nextId) ?? Infinity)) {
        dist.set(nextId, nextCost);
        prev.set(nextId, { nodeId: current.id, edge });
        queue.push({ id: nextId, cost: nextCost });
      }
    }
  }

  if (!prev.has(destinationId)) return null;
  const nodeIds: string[] = [destinationId];
  const edges: EvacuationEdge[] = [];
  let cursor = destinationId;
  let guard = 0;
  while (cursor !== originId) {
    const step = prev.get(cursor);
    if (!step || guard > 500) return null;
    guard += 1;
    edges.unshift(step.edge);
    nodeIds.unshift(step.nodeId);
    cursor = step.nodeId;
  }
  return { nodeIds, edges, cost: dist.get(destinationId) ?? Infinity };
}

function buildRoute(
  id: string,
  path: { nodeIds: string[]; edges: EvacuationEdge[]; cost: number },
  destination: EvacuationFacility,
  nodeById: Map<string, EvacuationNode>,
  lookup: Map<string, NodeRisk>,
  geodata: EvacuationResponse,
  isAlternative: boolean,
): PlannedRoute {
  const nodes = path.nodeIds.map((nodeId) => nodeById.get(nodeId)).filter((node): node is EvacuationNode => Boolean(node));
  let geometry: GeoPoint[] = [];
  const roadNames: string[] = [];
  let distanceM = 0;
  let durationS = 0;
  let indicativeOnly = false;

  path.nodeIds.forEach((nodeId, index) => {
    if (index === 0) return;
    const edge = path.edges[index - 1];
    const fromId = path.nodeIds[index - 1];
    if (!edge) return;
    distanceM += edge.distance_m;
    durationS += edge.duration_s;
    indicativeOnly = indicativeOnly || edge.indicative_only;
    for (const name of edge.road_names) {
      if (name && !roadNames.includes(name)) roadNames.push(name);
    }
    const oriented = edge.a === fromId ? edge.geometry : [...edge.geometry].reverse();
    for (const point of oriented) {
      const last = geometry[geometry.length - 1];
      if (!last || last[0] !== point[0] || last[1] !== point[1]) geometry.push(point);
    }
  });

  const seenTownIds = new Set<string>();
  const riskLevels: Array<{ locationId: string; name: string; level: RiskLevel; probabilityPercent: number }> = [];
  let maxRiskLevel: RiskLevel | null = null;
  let maxRiskLocation: string | null = null;
  let riskUnavailable = false;
  for (const node of nodes) {
    if (node.kind !== "town" || seenTownIds.has(node.town_id)) continue;
    seenTownIds.add(node.town_id);
    const risk = lookup.get(node.town_id);
    if (!risk) {
      riskUnavailable = true;
      continue;
    }
    riskLevels.push({
      locationId: risk.locationId,
      name: risk.name,
      level: risk.level,
      probabilityPercent: Math.round(risk.probability * 1000) / 10,
    });
    if (!maxRiskLevel || RISK_ORDER[risk.level] > RISK_ORDER[maxRiskLevel]) {
      maxRiskLevel = risk.level;
      maxRiskLocation = risk.name;
    }
  }

  const warnings: string[] = [];
  const roadStatus = geodata.road_status;
  if (roadStatus.status !== "available") {
    warnings.push("Road safety unverified: no live road-closure feed is connected. This route is risk-weighted guidance, not a confirmed safe road.");
  }
  if (riskLevels.some((item) => item.level !== "Low")) {
    warnings.push(
      `Estimated flood risk is above Low at ${riskLevels
        .filter((item) => item.level !== "Low")
        .map((item) => `${item.name} (${item.level})`)
        .join(", ")}. The route cost penalises higher-risk towns, but it does not confirm road flooding.`,
    );
  }
  if (riskUnavailable) {
    warnings.push("Current flood-risk data is unavailable for at least one town along this route.");
  }
  if (destination.evacuation_candidate) {
    warnings.push("Candidate site only: OpenStreetMap does not confirm that this site is open, staffed or designated as a shelter. Confirm with 1077 before travel.");
  } else {
    warnings.push(
      destination.kind === "hospital" || destination.kind === "clinic"
        ? "Hospital or clinic location from OpenStreetMap. It is not a designated flood shelter and its emergency status is not verified."
        : "Location from OpenStreetMap. Operational status and access are not verified.",
    );
  }
  if (indicativeOnly) {
    warnings.push("Part of this route uses an indicative straight line because a road route was unavailable for that edge.");
  }

  const destinationLabel = destination.evacuation_candidate ? "candidate evacuation site" : destination.kind.replaceAll("_", " ");
  return {
    id,
    destinationId: destination.id,
    destinationName: destination.name,
    destinationKind: destination.kind,
    destinationCandidate: destination.evacuation_candidate,
    isAlternative,
    nodes,
    edges: path.edges,
    geometry,
    roadNames,
    distanceM,
    durationS,
    riskWeightedCost: path.cost,
    maxRiskLevel,
    maxRiskLocation,
    riskLevels,
    riskUnavailable,
    warnings,
    summary: `${destinationLabel} near ${destination.town_id.replaceAll("_", " ")}`,
  };
}

export function planEvacuationRoutes(
  geodata: EvacuationResponse,
  locationsData: LocationsResponse | null,
  originInput: RouteOrigin,
): RoutePlanResult {
  const nodeById = new Map(geodata.nodes.map((node) => [node.id, node]));
  const facilityById = new Map(geodata.facilities.map((item) => [item.id, item]));
  const lookup = buildRiskLookup(locationsData);

  let originNode: EvacuationNode | undefined;
  let snapDistance = 0;
  let snapped = false;
  if (originInput.nodeId) {
    originNode = nodeById.get(originInput.nodeId);
  } else if (typeof originInput.lat === "number" && typeof originInput.lng === "number") {
    const bounds = geodata.bounds;
    const lat = originInput.lat;
    const lng = originInput.lng;
    if (lat < bounds.min_lat || lat > bounds.max_lat || lng < bounds.min_lng || lng > bounds.max_lng) {
      return {
        origin: null,
        routes: [],
        error:
          "This position is outside the bundled East Godavari study-area network. Routing is not available for this position; follow local authority directions or call 1077.",
        roadSafetyStatus: geodata.road_status.status,
        roadSafetyMessage: geodata.road_status.message,
      };
    }
    for (const node of geodata.nodes) {
      const distance = haversineM(lat, lng, node.lat, node.lng);
      if (!originNode || distance < snapDistance) {
        originNode = node;
        snapDistance = distance;
      }
    }
    snapped = true;
  }

  if (!originNode) {
    return {
      origin: null,
      routes: [],
      error: "Choose a starting town or use your device location to plan a route.",
      roadSafetyStatus: geodata.road_status.status,
      roadSafetyMessage: geodata.road_status.message,
    };
  }
  if (snapped && snapDistance > 35000) {
    return {
      origin: null,
      routes: [],
      error:
        "Your position is more than 35 km from any point in the bundled East Godavari evacuation network. Routing is not available from here.",
      roadSafetyStatus: geodata.road_status.status,
      roadSafetyMessage: geodata.road_status.message,
    };
  }

  const adjacency = new Map<string, Array<{ edge: EvacuationEdge; nextId: string }>>();
  for (const edge of geodata.edges) {
    if (!adjacency.has(edge.a)) adjacency.set(edge.a, []);
    if (!adjacency.has(edge.b)) adjacency.set(edge.b, []);
    adjacency.get(edge.a)!.push({ edge, nextId: edge.b });
    adjacency.get(edge.b)!.push({ edge, nextId: edge.a });
  }

  const closedEdgeIds = new Set<string>();
  const closedNodeIds = new Set<string>();
  for (const closure of geodata.road_status.verified_closures ?? []) {
    if (closure.edge_id) closedEdgeIds.add(closure.edge_id);
    if (closure.node_id) closedNodeIds.add(closure.node_id);
  }

  const destinationCandidates = geodata.facilities.filter((facility) => nodeById.has(facility.id));
  const directRoutes: PlannedRoute[] = [];
  for (const destination of destinationCandidates) {
    const path = shortestPath(originNode.id, destination.id, adjacency, nodeById, lookup, {
      closedEdgeIds,
      closedNodeIds,
      penalizedEdgeIds: new Set(),
    });
    if (!path) continue;
    directRoutes.push(
      buildRoute(
        `route:${originNode.id}->${destination.id}`,
        path,
        destination,
        nodeById,
        lookup,
        geodata,
        false,
      ),
    );
  }

  const candidates = directRoutes
    .filter((route) => route.destinationCandidate)
    .sort((a, b) => a.riskWeightedCost - b.riskWeightedCost);
  const medical = directRoutes
    .filter((route) => !route.destinationCandidate)
    .sort((a, b) => a.riskWeightedCost - b.riskWeightedCost);

  const ranked = [...candidates.slice(0, 4), ...medical.slice(0, 2)];
  if (ranked.length === 0) {
    return {
      origin: {
        node: originNode,
        snapped,
        distanceM: snapDistance,
        label: originNode.name,
        note: snapped ? `Snapped from ${originInput.label} to the nearest network point (${Math.round(snapDistance)} m away).` : null,
      },
      routes: [],
      error: "No route to a bundled facility could be found from this position. Call 1077 for help.",
      roadSafetyStatus: geodata.road_status.status,
      roadSafetyMessage: geodata.road_status.message,
    };
  }

  // Add one alternative route to the best destination by penalising the first
  // route's edges. Only show it when the path actually differs.
  const best = ranked[0]!;
  const bestPathEdges = new Set(best.edges.map((edge) => edge.id));
  const bestFacility = facilityById.get(best.destinationId);
  if (bestFacility) {
    const alternativePath = shortestPath(originNode.id, bestFacility.id, adjacency, nodeById, lookup, {
      closedEdgeIds,
      closedNodeIds,
      penalizedEdgeIds: bestPathEdges,
    });
    if (alternativePath) {
      const alternative = buildRoute(
        `route-alt:${originNode.id}->${bestFacility.id}`,
        alternativePath,
        bestFacility,
        nodeById,
        lookup,
        geodata,
        true,
      );
      const sameEdges =
        alternative.edges.length === best.edges.length &&
        alternative.edges.every((edge, index) => edge.id === best.edges[index]?.id);
      if (!sameEdges) ranked.push(alternative);
    }
  }

  return {
    origin: {
      node: originNode,
      snapped,
      distanceM: snapDistance,
      label: originNode.name,
      note: snapped
        ? `Snapped from ${originInput.label} to the nearest network point (${Math.round(snapDistance)} m away).`
        : null,
    },
    routes: ranked.slice(0, 7),
    error: null,
    roadSafetyStatus: geodata.road_status.status,
    roadSafetyMessage: geodata.road_status.message,
  };
}
