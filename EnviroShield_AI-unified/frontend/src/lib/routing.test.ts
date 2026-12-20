import test from "node:test";
import assert from "node:assert/strict";

import {
  STRATEGY_LABEL,
  buildGraph,
  findSafeRoutes,
  nearestGraphNode,
  routeHazardWarnings,
  scoreRoute,
  segmentCostMultiplier,
  type Graph,
} from "./routing.ts";
import type { MapNode, Risk, RoadCategory, RoadEdge, Zone } from "@/data/city";

/* -------------------------------------------------------
 * Synthetic graph helpers (no bundled dataset required)
 * ----------------------------------------------------- */

const node = (id: string, lat: number, lng: number, elevation = 8): MapNode => ({
  id,
  lat,
  lng,
  elevation,
});

interface EdgeSpec {
  id: string;
  a: string;
  b: string;
  lengthM: number;
  risk?: Risk;
  elevation?: number;
  category?: RoadCategory;
  flooded?: boolean;
  unsafe?: boolean;
  bridge?: boolean;
  zoneId?: string;
  name?: string;
}

const edge = (spec: EdgeSpec): RoadEdge => {
  const elevation = spec.elevation ?? 8;
  return {
    id: spec.id,
    osmWayId: 1,
    a: spec.a,
    b: spec.b,
    name: spec.name ?? `Road ${spec.id}`,
    named: true,
    ref: null,
    highway: "secondary",
    category: spec.category ?? "secondary",
    kind: spec.bridge ? "bridge" : "road",
    bridge: spec.bridge ?? false,
    layer: null,
    oneway: null,
    lengthM: spec.lengthM,
    risk: spec.risk ?? "green",
    flooded: spec.flooded ?? false,
    unsafe: spec.unsafe ?? false,
    elevation,
    minElevation: elevation - 1,
    maxElevation: elevation + 1,
    zoneId: spec.zoneId ?? "zone-green-1",
    geometry: [],
  };
};

const graphOf = (nodes: MapNode[], edges: RoadEdge[]): Graph => buildGraph(nodes, edges);

/* -------------------------------------------------------
 * Closure avoidance
 * ----------------------------------------------------- */

test("flooded road is avoided whenever a clean detour exists", () => {
  const nodes = [
    node("A", 16.94, 82.23),
    node("B", 16.942, 82.232),
    node("C", 16.942, 82.23),
  ];
  const edges = [
    // Shorter direct link, but verified flooded.
    edge({ id: "ab-flooded", a: "A", b: "B", lengthM: 150, risk: "red", flooded: true }),
    // Clean residential detour, slightly longer.
    edge({ id: "ac", a: "A", b: "C", lengthM: 160 }),
    edge({ id: "cb", a: "C", b: "B", lengthM: 160 }),
  ];

  const result = findSafeRoutes(graphOf(nodes, edges), "A", "B");

  assert.equal(result.compromised, false);
  assert.ok(result.routes.length >= 1);
  for (const route of result.routes) {
    assert.ok(
      route.segments.every((segment) => segment.edge.id !== "ab-flooded"),
      "clean routes must not use the flooded edge",
    );
    assert.deepEqual(route.floodedRoads, []);
    assert.equal(route.dangerousSections, 0);
    assert.equal(route.distanceM, 320);
  }
  // Strategies collapse onto the single clean path, so it is listed once.
  assert.equal(result.routes.length, 1);
});

test("unsafe bridge and unsafe road are avoided while a clean path exists", () => {
  const nodes = [
    node("A", 16.94, 82.23),
    node("B", 16.942, 82.232),
    node("C", 16.942, 82.23),
  ];
  const edges = [
    edge({ id: "ab-bridge", a: "A", b: "B", lengthM: 90, unsafe: true, bridge: true }),
    edge({ id: "ac", a: "A", b: "C", lengthM: 120 }),
    edge({ id: "cb", a: "C", b: "B", lengthM: 120 }),
  ];

  const result = findSafeRoutes(graphOf(nodes, edges), "A", "B", 2);
  assert.equal(result.compromised, false);
  assert.equal(result.routes.length, 1);
  assert.deepEqual(result.routes[0]?.unsafeBridges, []);
  assert.deepEqual(result.routes[0]?.floodedRoads, []);
  assert.equal(result.routes[0]?.distanceM, 240);
});

test("last-resort route is returned and flagged compromised when every path crosses a closure", () => {
  const nodes = [node("A", 16.94, 82.23), node("B", 16.941, 82.231)];
  const flooded = edge({
    id: "ab",
    a: "A",
    b: "B",
    lengthM: 120,
    risk: "yellow",
    flooded: true,
    name: "Flooded Link Road",
  });

  const result = findSafeRoutes(graphOf(nodes, [flooded]), "A", "B");

  assert.equal(result.compromised, true);
  assert.ok(result.routes.length >= 1);
  for (const route of result.routes) {
    assert.deepEqual(route.floodedRoads, ["Flooded Link Road"]);
    assert.ok(route.dangerousSections >= 1);
    assert.equal(route.segments[0]?.edge.id, "ab");
  }
});

test("an unsafe bridge-only path is flagged compromised with the bridge name", () => {
  const nodes = [node("A", 16.94, 82.23), node("B", 16.941, 82.231)];
  const bridge = edge({
    id: "bridge-only",
    a: "A",
    b: "B",
    lengthM: 200,
    bridge: true,
    unsafe: true,
    name: "Old Canal Bridge",
  });

  const result = findSafeRoutes(graphOf(nodes, [bridge]), "A", "B");

  assert.equal(result.compromised, true);
  assert.ok(result.routes.length >= 1);
  assert.deepEqual(result.routes[0]?.unsafeBridges, ["Old Canal Bridge"]);
  assert.deepEqual(result.routes[0]?.floodedRoads, []);
});

test("disconnected graph yields no routes and is not marked compromised", () => {
  const nodes = [node("A", 16.94, 82.23), node("B", 16.942, 82.234)];
  const result = findSafeRoutes(graphOf(nodes, []), "A", "B");
  assert.deepEqual(result.routes, []);
  assert.equal(result.compromised, false);
});

test("findSafeRoutes honours the requested route count", () => {
  const nodes = [
    node("A", 16.94, 82.23),
    node("B", 16.943, 82.233),
    node("C", 16.943, 82.23),
    node("D", 16.941, 82.233),
  ];
  const edges = [
    edge({ id: "ab", a: "A", b: "B", lengthM: 400, risk: "red", elevation: 5 }),
    edge({ id: "ac", a: "A", b: "C", lengthM: 450 }),
    edge({ id: "cd", a: "C", b: "D", lengthM: 450 }),
    edge({ id: "db", a: "D", b: "B", lengthM: 450 }),
  ];
  const graph = graphOf(nodes, edges);

  assert.equal(findSafeRoutes(graph, "A", "B", 1).routes.length, 1);
  // Safest and balanced both choose the clean detour, so it is listed once and
  // the shortest strategy contributes the second distinct route.
  const two = findSafeRoutes(graph, "A", "B", 2);
  assert.equal(two.routes.length, 2);
  assert.equal(two.routes[0]?.strategy, "safest");
  assert.equal(two.routes[1]?.strategy, "shortest");
  assert.notDeepEqual(
    two.routes[0]?.segments.map((segment) => segment.edge.id),
    two.routes[1]?.segments.map((segment) => segment.edge.id),
  );
});

/* -------------------------------------------------------
 * Strategy trade-offs
 * ----------------------------------------------------- */

function tradeOffGraph(): Graph {
  // Three parallel corridors from A to B:
  //  - red:    400 m, elevation 5 m  (shortest, highest modeled exposure)
  //  - yellow: 800 m, elevation 6 m  (middle distance & exposure)
  //  - green: 3200 m, elevation 10 m (longest, lowest modeled exposure)
  const nodes = [
    node("A", 16.94, 82.23, 8),
    node("B", 16.943, 82.233, 8),
    node("R", 16.9415, 82.2305, 5),
    node("Y", 16.9415, 82.2315, 6),
    node("G1", 16.941, 82.2295, 10),
    node("G2", 16.9425, 82.2295, 10),
  ];
  const greenLength = 3200 / 3;
  const edges = [
    edge({ id: "ar", a: "A", b: "R", lengthM: 200, risk: "red", elevation: 5 }),
    edge({ id: "rb", a: "R", b: "B", lengthM: 200, risk: "red", elevation: 5 }),
    edge({ id: "ay", a: "A", b: "Y", lengthM: 400, risk: "yellow", elevation: 6 }),
    edge({ id: "yb", a: "Y", b: "B", lengthM: 400, risk: "yellow", elevation: 6 }),
    edge({ id: "ag1", a: "A", b: "G1", lengthM: greenLength, elevation: 10 }),
    edge({ id: "g1g2", a: "G1", b: "G2", lengthM: greenLength, elevation: 10 }),
    edge({ id: "g2b", a: "G2", b: "B", lengthM: greenLength, elevation: 10 }),
  ];
  return graphOf(nodes, edges);
}

test("safest, balanced and shortest pick genuinely different routes on the same topology", () => {
  const result = findSafeRoutes(tradeOffGraph(), "A", "B", 3);

  assert.equal(result.compromised, false);
  assert.equal(result.routes.length, 3);
  const [safest, balanced, shortest] = result.routes;
  assert.ok(safest && balanced && shortest);

  assert.equal(safest.strategy, "safest");
  assert.equal(safest.label, STRATEGY_LABEL.safest);
  assert.deepEqual(
    safest.segments.map((segment) => segment.edge.id),
    ["ag1", "g1g2", "g2b"],
  );
  assert.equal(safest.redMeters, 0);
  assert.equal(safest.yellowMeters, 0);
  assert.ok(safest.greenMeters >= 3199);
  assert.equal(safest.safetyScore, 100);
  assert.equal(safest.level, "safe");
  assert.equal(safest.minElevation, 10);

  assert.equal(balanced.strategy, "balanced");
  assert.deepEqual(
    balanced.segments.map((segment) => segment.edge.id),
    ["ay", "yb"],
  );
  assert.equal(balanced.redMeters, 0);
  assert.equal(balanced.yellowMeters, 800);
  assert.equal(balanced.distanceM, 800);
  assert.equal(balanced.level, "caution");

  assert.equal(shortest.strategy, "shortest");
  assert.deepEqual(
    shortest.segments.map((segment) => segment.edge.id),
    ["ar", "rb"],
  );
  assert.equal(shortest.redMeters, 400);
  assert.equal(shortest.distanceM, 400);
  assert.equal(shortest.level, "dangerous");

  // Modeled safety ordering is strictly safest > balanced > shortest.
  assert.ok(safest.safetyScore > balanced.safetyScore);
  assert.ok(balanced.safetyScore > shortest.safetyScore);
  assert.ok(safest.distanceM > balanced.distanceM && balanced.distanceM > shortest.distanceM);
});

/* -------------------------------------------------------
 * Cost + scoring helpers
 * ----------------------------------------------------- */

test("segmentCostMultiplier makes flooded/unsafe edges impassable unless allowDanger", () => {
  const clean = edge({ id: "clean", a: "A", b: "B", lengthM: 100 });
  const flooded = edge({ id: "flooded", a: "A", b: "B", lengthM: 100, flooded: true });
  const unsafe = edge({ id: "unsafe", a: "A", b: "B", lengthM: 100, unsafe: true });

  for (const strategy of ["safest", "balanced", "shortest"] as const) {
    assert.equal(segmentCostMultiplier(flooded, { allowDanger: false, strategy }), Infinity);
    assert.equal(segmentCostMultiplier(unsafe, { allowDanger: false, strategy }), Infinity);
    const safeCost = segmentCostMultiplier(clean, { allowDanger: false, strategy });
    const dangerCost = segmentCostMultiplier(flooded, { allowDanger: true, strategy });
    const unsafeCost = segmentCostMultiplier(unsafe, { allowDanger: true, strategy });
    assert.ok(Number.isFinite(safeCost));
    assert.ok(Number.isFinite(dangerCost) && dangerCost >= safeCost * 10);
    assert.ok(Number.isFinite(unsafeCost) && unsafeCost >= safeCost * 10);
    assert.ok(unsafeCost > dangerCost);
  }
});

test("scoreRoute penalises high-exposure composition, closures and low elevation", () => {
  const a = node("A", 16.94, 82.23, 10);
  const b = node("B", 16.941, 82.231, 10);
  const greenEdge = edge({ id: "green", a: "A", b: "B", lengthM: 300, risk: "green", elevation: 10 });
  const greenRoute = scoreRoute(
    "green",
    { nodes: [a, b], segments: [{ edge: greenEdge, from: a, to: b }] },
    "safest",
  );
  assert.equal(greenRoute.safetyScore, 100);
  assert.equal(greenRoute.level, "safe");
  assert.equal(greenRoute.distanceM, 300);
  assert.equal(greenRoute.walkMinutes, 4);
  assert.equal(greenRoute.dangerousSections, 0);

  const yellowEdge = edge({ id: "yellow", a: "A", b: "B", lengthM: 300, risk: "yellow", elevation: 6 });
  const yellowRoute = scoreRoute(
    "yellow",
    { nodes: [a, b], segments: [{ edge: yellowEdge, from: a, to: b }] },
    "balanced",
  );
  assert.equal(yellowRoute.safetyScore, 76);
  assert.equal(yellowRoute.level, "caution");
  assert.equal(yellowRoute.dangerousSections, 0);

  const greyEdge = edge({ id: "grey", a: "A", b: "B", lengthM: 300, risk: "grey", elevation: 10 });
  const greyRoute = scoreRoute("grey", { nodes: [a, b], segments: [{ edge: greyEdge, from: a, to: b }] });
  assert.equal(greyRoute.safetyScore, 95);
  assert.equal(greyRoute.level, "safe");

  const redFlooded = edge({
    id: "red",
    a: "A",
    b: "B",
    lengthM: 300,
    risk: "red",
    flooded: true,
    unsafe: true,
    bridge: true,
    elevation: 2,
    name: "Low Bridge Road",
  });
  const redRoute = scoreRoute(
    "red",
    { nodes: [a, b], segments: [{ edge: redFlooded, from: a, to: b }] },
    "shortest",
  );
  // 100 - 75 (all red) - 12 (flooded) - 12 (unsafe) - 6 (min elevation < 3 m)
  assert.equal(redRoute.safetyScore, 1);
  assert.equal(redRoute.level, "dangerous");
  assert.equal(redRoute.dangerousSections, 1);
  assert.deepEqual(redRoute.floodedRoads, ["Low Bridge Road"]);
  assert.deepEqual(redRoute.unsafeBridges, ["Low Bridge Road"]);
  assert.equal(redRoute.strategy, "shortest");
  assert.equal(redRoute.label, STRATEGY_LABEL.shortest);
});

test("green route with a low minimum elevation loses points; evacuation routing adds a small bonus", () => {
  const a = node("A", 16.94, 82.23, 10);
  const b = node("B", 16.941, 82.231, 10);
  // 50 % green + 50 % yellow = 100 - 12 + 4 = 92 before elevation.
  const mixedAt = (elevation: number, kind: RoadEdge["kind"] = "road") => {
    const green = edge({ id: "g", a: "A", b: "B", lengthM: 150, risk: "green", elevation });
    const yellow = edge({ id: "y", a: "B", b: "C", lengthM: 150, risk: "yellow", elevation });
    green.kind = kind;
    return scoreRoute("mixed", {
      nodes: [a, b, node("C", 16.942, 82.232, elevation)],
      segments: [
        { edge: green, from: a, to: b },
        { edge: yellow, from: b, to: node("C", 16.942, 82.232, elevation) },
      ],
    });
  };

  const high = mixedAt(10);
  assert.equal(high.safetyScore, 92);
  assert.equal(high.minElevation, 10);
  assert.equal(high.usesEvacuationRoute, false);

  const low = mixedAt(5);
  assert.equal(low.safetyScore, 92 - 3);
  const veryLow = mixedAt(2);
  assert.equal(veryLow.safetyScore, 92 - 6);

  const evac = mixedAt(10, "evacuation");
  assert.equal(evac.usesEvacuationRoute, true);
  assert.equal(evac.safetyScore, 97);
});

/* -------------------------------------------------------
 * Hazard warnings + nearest node
 * ----------------------------------------------------- */

test("routeHazardWarnings lists each modeled red zone once and ignores lower-exposure edges", () => {
  const zones = [
    { id: "zone-red-1", name: "High — Rammohanraja Nagar", reason: "Low-lying modeled exposure" },
    { id: "zone-red-2", name: "High — Canal Belt", reason: "Water proximity in model" },
    { id: "zone-yellow-1", name: "Moderate — Mid Town", reason: "Moderate exposure" },
  ] as unknown as Zone[];

  const a = node("A", 16.94, 82.23);
  const b = node("B", 16.941, 82.231);
  const c = node("C", 16.942, 82.232);
  const d = node("D", 16.943, 82.233);
  const red1 = edge({ id: "r1", a: "A", b: "B", lengthM: 200, risk: "red", zoneId: "zone-red-1" });
  const red1Again = edge({ id: "r1b", a: "B", b: "C", lengthM: 200, risk: "red", zoneId: "zone-red-1" });
  const yellow = edge({ id: "y1", a: "C", b: "D", lengthM: 200, risk: "yellow", zoneId: "zone-yellow-1" });
  const red2 = edge({ id: "r2", a: "D", b: "C", lengthM: 150, risk: "red", zoneId: "zone-red-2" });
  const route = scoreRoute("mixed", {
    nodes: [a, b, c, d, c],
    segments: [
      { edge: red1, from: a, to: b },
      { edge: red1Again, from: b, to: c },
      { edge: yellow, from: c, to: d },
      { edge: red2, from: d, to: c },
    ],
  });

  const warnings = routeHazardWarnings(route, zones);
  assert.deepEqual(
    warnings.map((warning) => warning.zone),
    ["High — Rammohanraja Nagar", "High — Canal Belt"],
  );
  assert.ok(warnings.every((warning) => warning.reason.length > 0));

  const cleanRoute = scoreRoute("clean", { nodes: [a, b], segments: [] });
  assert.deepEqual(routeHazardWarnings(cleanRoute, zones), []);
});

test("nearestGraphNode selects the closest node by haversine distance", () => {
  const nodes = [
    node("far", 16.96, 82.25),
    node("near", 16.941, 82.231),
    node("middle", 16.945, 82.235),
  ];
  assert.equal(nearestGraphNode(nodes, 16.9408, 82.2308).id, "near");
  assert.throws(() => nearestGraphNode([], 16.94, 82.23), /no nodes/i);
});
