/**
 * FloodSafe offline hazard-aware routing over the real Kakinada OSM graph.
 *
 * Three strategies are offered over the same road topology:
 *  - safest:   strongly avoids modeled red/yellow exposure, prefers higher ground
 *  - balanced: trades some detour distance for lower exposure
 *  - shortest: near-distance-minimal while still steering around verified closures
 *
 * Verified flooded/unsafe roads are never used while a clean path exists. Only
 * when every strategy fails are last-resort routes computed with `compromised`
 * flagged, and the caller must surface that clearly. Modeled risk is not a
 * verified road condition.
 *
 * This module is intentionally self-contained (type-only imports) so it can be
 * unit-tested with Node's native TypeScript runner without bundler aliases.
 */

import type { MapNode, Risk, RoadEdge, Zone } from "@/data/city";

export type RouteStrategy = "safest" | "balanced" | "shortest";

export const STRATEGY_LABEL: Record<RouteStrategy, string> = {
  safest: "Safest",
  balanced: "Balanced",
  shortest: "Shortest",
};

const STRATEGY_ORDER: RouteStrategy[] = ["safest", "balanced", "shortest"];

export interface RouteSegment {
  edge: RoadEdge;
  from: MapNode;
  to: MapNode;
}

export type SafetyLevel = "safe" | "caution" | "dangerous";

export interface Route {
  id: string;
  strategy: RouteStrategy;
  label: string;
  nodes: MapNode[];
  segments: RouteSegment[];

  distanceM: number;
  walkMinutes: number;

  safetyScore: number;
  level: SafetyLevel;

  dangerousSections: number;

  redMeters: number;
  yellowMeters: number;
  greenMeters: number;

  floodedRoads: string[];
  unsafeBridges: string[];

  usesEvacuationRoute: boolean;
  minElevation: number;
}

export interface Graph {
  nodes: Map<string, MapNode>;
  adjacency: Map<string, { edge: RoadEdge; to: string }[]>;
  edges: RoadEdge[];
}

/* -------------------------------------------------------
 * GEOMETRY
 * ----------------------------------------------------- */

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lng2 - lng1) * Math.PI) / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* -------------------------------------------------------
 * GRAPH
 * ----------------------------------------------------- */

export function buildGraph(nodes: MapNode[], edges: RoadEdge[]): Graph {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const adjacency = new Map<string, { edge: RoadEdge; to: string }[]>();
  for (const node of nodes) adjacency.set(node.id, []);

  for (const edge of edges) {
    adjacency.get(edge.a)?.push({ edge, to: edge.b });
    adjacency.get(edge.b)?.push({ edge, to: edge.a });
  }

  return { nodes: nodeMap, adjacency, edges };
}

/* -------------------------------------------------------
 * STRATEGY COST
 * ----------------------------------------------------- */

export interface CostOptions {
  /** Last-resort mode: allow verified flooded/unsafe roads at a heavy penalty. */
  allowDanger: boolean;
  /** Routing strategy; defaults to "safest". */
  strategy?: RouteStrategy;
}

const RISK_FACTOR: Record<RouteStrategy, Record<Risk, number>> = {
  safest: { red: 42, yellow: 5, green: 0.58, grey: 1.5, none: 0.9 },
  balanced: { red: 16, yellow: 2.8, green: 0.86, grey: 1.3, none: 0.95 },
  shortest: { red: 2.2, yellow: 1.25, green: 0.95, grey: 1.05, none: 0.9 },
};

const CLOSED_FACTOR: Record<RouteStrategy, { flooded: number; unsafe: number }> = {
  safest: { flooded: 140, unsafe: 170 },
  balanced: { flooded: 40, unsafe: 55 },
  shortest: { flooded: 10, unsafe: 14 },
};

const BRIDGE_FACTOR: Record<RouteStrategy, number> = {
  safest: 1.5,
  balanced: 1.2,
  shortest: 1.05,
};

/** Per-metre cost multiplier combining exposure, closures and terrain. */
export function segmentCostMultiplier(edge: RoadEdge, options: CostOptions): number {
  const strategy = options.strategy ?? "safest";
  let multiplier = RISK_FACTOR[strategy][edge.risk] ?? 1;

  // Verified flooded/unsafe roads are impassable unless this is the
  // last-resort (compromised) search; a clean path must never cross them.
  if ((edge.flooded || edge.unsafe) && !options.allowDanger) return Infinity;
  if (edge.flooded) multiplier *= CLOSED_FACTOR[strategy].flooded;
  if (edge.unsafe) multiplier *= CLOSED_FACTOR[strategy].unsafe;
  if (edge.bridge) multiplier *= BRIDGE_FACTOR[strategy];

  // Prefer higher ground. Elevation is mean DEM metres along the edge.
  if (strategy === "safest") {
    multiplier *= Math.max(0.75, 1.45 - edge.elevation / 25);
  } else if (strategy === "balanced") {
    multiplier *= Math.max(0.85, 1.22 - edge.elevation / 45);
  }

  if (strategy !== "shortest") {
    if (edge.category === "main") multiplier *= 0.94;
    else if (edge.category === "residential") multiplier *= 1.06;
  }

  return multiplier;
}

/* -------------------------------------------------------
 * BINARY MIN-HEAP (A* open set)
 * ----------------------------------------------------- */

class MinHeap {
  private keys: number[] = [];
  private vals: string[] = [];

  get size(): number {
    return this.keys.length;
  }

  push(key: number, val: string): void {
    this.keys.push(key);
    this.vals.push(val);
    let i = this.keys.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((this.keys[parent] as number) <= (this.keys[i] as number)) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): string | null {
    if (this.keys.length === 0) return null;
    const top = this.vals[0] as string;
    const lastKey = this.keys.pop() as number;
    const lastVal = this.vals.pop() as string;
    if (this.keys.length > 0) {
      this.keys[0] = lastKey;
      this.vals[0] = lastVal;
      let i = 0;
      const n = this.keys.length;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && (this.keys[l] as number) < (this.keys[smallest] as number)) smallest = l;
        if (r < n && (this.keys[r] as number) < (this.keys[smallest] as number)) smallest = r;
        if (smallest === i) break;
        this.swap(i, smallest);
        i = smallest;
      }
    }
    return top;
  }

  private swap(i: number, j: number): void {
    const k = this.keys[i] as number;
    this.keys[i] = this.keys[j] as number;
    this.keys[j] = k;
    const v = this.vals[i] as string;
    this.vals[i] = this.vals[j] as string;
    this.vals[j] = v;
  }
}

/* -------------------------------------------------------
 * RECONSTRUCT / A*
 * ----------------------------------------------------- */

interface CameFromStep {
  prev: string;
  edge: RoadEdge;
}

function reconstruct(
  graph: Graph,
  cameFrom: Map<string, CameFromStep>,
  goal: string,
  start: string,
): { nodes: MapNode[]; segments: RouteSegment[] } | null {
  const nodes: MapNode[] = [];
  const segments: RouteSegment[] = [];
  let current = goal;
  const guard = new Set<string>();

  while (current !== start) {
    const step = cameFrom.get(current);
    if (!step || guard.has(current)) return null;
    guard.add(current);
    const to = graph.nodes.get(current);
    const from = graph.nodes.get(step.prev);
    if (!to || !from) return null;
    nodes.unshift(to);
    segments.unshift({ edge: step.edge, from, to });
    current = step.prev;
  }
  const startNode = graph.nodes.get(start);
  if (!startNode) return null;
  nodes.unshift(startNode);
  return { nodes, segments };
}

function astar(
  graph: Graph,
  startId: string,
  goalId: string,
  options: CostOptions,
): { nodes: MapNode[]; segments: RouteSegment[] } | null {
  const start = graph.nodes.get(startId);
  const goal = graph.nodes.get(goalId);
  if (!start || !goal) return null;
  if (startId === goalId) return { nodes: [start], segments: [] };

  const gScore = new Map<string, number>([[startId, 0]]);
  const cameFrom = new Map<string, CameFromStep>();
  const open = new MinHeap();
  const closed = new Set<string>();

  // 0.4 is below the smallest possible per-metre cost factor, keeping the
  // Euclidean heuristic admissible for all three strategies.
  const heuristic = (id: string): number => {
    const node = graph.nodes.get(id);
    if (!node) return Infinity;
    return haversineM(node.lat, node.lng, goal.lat, goal.lng) * 0.4;
  };

  open.push(heuristic(startId), startId);

  while (open.size > 0) {
    const currentId = open.pop();
    if (currentId == null) break;
    if (closed.has(currentId)) continue;
    if (currentId === goalId) return reconstruct(graph, cameFrom, goalId, startId);
    closed.add(currentId);

    const currentG = gScore.get(currentId) ?? Infinity;
    const links = graph.adjacency.get(currentId) ?? [];
    for (const link of links) {
      if (closed.has(link.to)) continue;
      const cost = link.edge.lengthM * segmentCostMultiplier(link.edge, options);
      if (!Number.isFinite(cost)) continue;
      const tentative = currentG + cost;
      if (tentative < (gScore.get(link.to) ?? Infinity)) {
        gScore.set(link.to, tentative);
        cameFrom.set(link.to, { prev: currentId, edge: link.edge });
        open.push(tentative + heuristic(link.to), link.to);
      }
    }
  }

  return null;
}

/* -------------------------------------------------------
 * ROUTE SCORING
 * ----------------------------------------------------- */

export function scoreRoute(
  id: string,
  path: { nodes: MapNode[]; segments: RouteSegment[] },
  strategy: RouteStrategy = "safest",
): Route {
  let distance = 0;
  let red = 0;
  let yellow = 0;
  let green = 0;
  let grey = 0;
  let dangerousSections = 0;
  let minElevation = Infinity;

  const flooded = new Set<string>();
  const unsafeBridges = new Set<string>();
  let evacuation = false;

  for (const segment of path.segments) {
    const edge = segment.edge;
    distance += edge.lengthM;
    if (edge.risk === "red") red += edge.lengthM;
    else if (edge.risk === "yellow") yellow += edge.lengthM;
    else if (edge.risk === "green") green += edge.lengthM;
    else if (edge.risk === "grey") grey += edge.lengthM;

    if (edge.flooded) flooded.add(edge.name);
    if (edge.unsafe) unsafeBridges.add(edge.name);
    if (edge.kind === "evacuation") evacuation = true;
    if (edge.risk === "red" || edge.flooded || edge.unsafe) dangerousSections += 1;
    minElevation = Math.min(minElevation, edge.elevation);
  }

  const total = Math.max(distance, 1);

  // Safety-first score: composition-based, independent of walking direction.
  let score = 100;
  score -= (red / total) * 75;
  score -= (yellow / total) * 24;
  score -= (grey / total) * 5;
  score += (green / total) * 8;
  score -= flooded.size * 12;
  score -= unsafeBridges.size * 12;
  if (evacuation) score += 5;
  if (Number.isFinite(minElevation) && minElevation < 3) score -= 6;
  else if (Number.isFinite(minElevation) && minElevation < 6) score -= 3;

  score = Math.max(1, Math.min(100, Math.round(score)));
  const level: SafetyLevel = score >= 78 ? "safe" : score >= 50 ? "caution" : "dangerous";

  return {
    id,
    strategy,
    label: STRATEGY_LABEL[strategy],
    nodes: path.nodes,
    segments: path.segments,
    distanceM: Math.round(distance),
    walkMinutes: Math.max(1, Math.round(distance / 75)),
    safetyScore: score,
    level,
    dangerousSections,
    redMeters: Math.round(red),
    yellowMeters: Math.round(yellow),
    greenMeters: Math.round(green),
    floodedRoads: [...flooded],
    unsafeBridges: [...unsafeBridges],
    usesEvacuationRoute: evacuation,
    minElevation: Number.isFinite(minElevation) ? Math.round(minElevation) : 0,
  };
}

/* -------------------------------------------------------
 * MULTI-STRATEGY SEARCH
 * ----------------------------------------------------- */

function pathSignature(path: { segments: RouteSegment[] }): string {
  return path.segments.map((segment) => segment.edge.id).join("|");
}

export function findSafeRoutes(
  graph: Graph,
  startId: string,
  goalId: string,
  count = 3,
): {
  routes: Route[];
  compromised: boolean;
} {
  const limit = Math.max(1, Math.min(3, Math.floor(count)));

  const collect = (allowDanger: boolean): Route[] => {
    const routes: Route[] = [];
    const seen = new Set<string>();
    for (const strategy of STRATEGY_ORDER) {
      if (routes.length >= limit) break;
      const path = astar(graph, startId, goalId, { allowDanger, strategy });
      if (!path) continue;
      const signature = pathSignature(path);
      if (seen.has(signature)) continue;
      seen.add(signature);
      routes.push(scoreRoute(`route-${strategy}`, path, strategy));
    }
    return routes;
  };

  const cleanRoutes = collect(false);
  if (cleanRoutes.length > 0) {
    return { routes: cleanRoutes, compromised: false };
  }

  // No clean route: last-resort routes may cross verified flooded/unsafe roads.
  const emergencyRoutes = collect(true);
  return {
    routes: emergencyRoutes,
    compromised: emergencyRoutes.length > 0,
  };
}

/* -------------------------------------------------------
 * NEAREST NODE
 * ----------------------------------------------------- */

export function nearestGraphNode(nodes: MapNode[], lat: number, lng: number): MapNode {
  if (!nodes.length) throw new Error("Graph contains no nodes");
  let best = nodes[0] as MapNode;
  let bestDistance = Infinity;
  for (const node of nodes) {
    const d = haversineM(lat, lng, node.lat, node.lng);
    if (d < bestDistance) {
      bestDistance = d;
      best = node;
    }
  }
  return best;
}

/* -------------------------------------------------------
 * ROUTE HAZARDS
 * ----------------------------------------------------- */

/**
 * Lists modeled red-exposure zones the selected route passes through, using
 * each edge's precomputed worst modeled risk and zone id. These are modeled
 * warnings, not official hazard confirmations.
 */
export function routeHazardWarnings(route: Route, zones: Zone[]): { zone: string; reason: string }[] {
  const hits = new Map<string, { zone: string; reason: string }>();
  const zoneById = new Map(zones.map((zone) => [zone.id, zone]));
  for (const segment of route.segments) {
    const edge = segment.edge;
    if (edge.risk !== "red") continue;
    const zone = zoneById.get(edge.zoneId);
    if (!zone) continue;
    if (!hits.has(zone.id)) hits.set(zone.id, { zone: zone.name, reason: zone.reason });
  }
  return [...hits.values()];
}

/* -------------------------------------------------------
 * LABELS
 * ----------------------------------------------------- */

export const RISK_LABEL: Record<Risk, string> = {
  red: "High modeled flood exposure",
  yellow: "Moderate modeled flood exposure",
  green: "Relatively lower modeled exposure",
  grey: "Insufficient data (outside study area)",
  none: "No data",
};
