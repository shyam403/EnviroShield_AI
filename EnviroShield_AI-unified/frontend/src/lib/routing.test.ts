import test from "node:test";
import assert from "node:assert/strict";

import type { MapNode, RoadEdge, Zone } from "../data/city.ts";
import {
  buildGraph,
  findSafeRoutes,
  nearestGraphNode,
  routeHazardWarnings,
  scoreRoute,
  segmentCostMultiplier,
} from "./routing.ts";

function node(id: string, lat: number, lng: number, elevation = 12): MapNode {
  return { id, lat, lng, elevation };
}

function edge(overrides: Partial<RoadEdge> & Pick<RoadEdge, "id" | "a" | "b">): RoadEdge {
  return {
    name: overrides.id,
    kind: "road",
    lengthM: 500,
    risk: "green",
    flooded: false,
    unsafe: false,
    elevation: 12,
    ...overrides,
  };
}

test("safe routing avoids flooded and unsafe roads when an alternative exists", () => {
  const nodes = [node("A", 20.3, 85.8), node("B", 20.32, 85.8), node("C", 20.3, 85.82)];
  const edges = [
    edge({ id: "direct-flooded", a: "A", b: "B", lengthM: 500, risk: "red", flooded: true, elevation: 4 }),
    edge({ id: "detour-north", a: "A", b: "C", lengthM: 800, risk: "green", elevation: 14 }),
    edge({ id: "detour-south", a: "C", b: "B", lengthM: 800, risk: "yellow", elevation: 10 }),
  ];
  const graph = buildGraph(nodes, edges);
  const result = findSafeRoutes(graph, "A", "B");

  assert.equal(result.compromised, false);
  assert.ok(result.routes.length >= 1);
  const best = result.routes[0]!;
  assert.equal(best.level, "safe");
  assert.equal(best.floodedRoads.length, 0);
  assert.ok(best.segments.every((segment) => !segment.edge.flooded && !segment.edge.unsafe));
  assert.ok(best.safetyScore >= 78);
  assert.ok(best.distanceM > 0);
  assert.ok(best.walkMinutes >= 1);
});

test("when every route is flooded, the result is marked compromised and warns honestly", () => {
  const nodes = [node("A", 20.3, 85.8), node("B", 20.31, 85.8)];
  const edges = [
    edge({ id: "only-road", a: "A", b: "B", name: "Flooded bridge road", risk: "red", flooded: true, unsafe: true, elevation: 3 }),
  ];
  const graph = buildGraph(nodes, edges);
  const result = findSafeRoutes(graph, "A", "B");

  assert.equal(result.compromised, true);
  assert.equal(result.routes.length, 1);
  const only = result.routes[0]!;
  assert.deepEqual(only.floodedRoads, ["Flooded bridge road"]);
  assert.deepEqual(only.unsafeBridges, ["Flooded bridge road"]);
  assert.equal(only.level, "dangerous");
  assert.ok(only.dangerousSections >= 1);
});

test("segment cost multiplier strongly penalises flood and unsafe edges", () => {
  const safe = edge({ id: "safe", a: "A", b: "B", risk: "green" });
  const red = edge({ id: "red", a: "A", b: "B", risk: "red" });
  const flooded = edge({ id: "flooded", a: "A", b: "B", risk: "yellow", flooded: true });
  const unsafe = edge({ id: "unsafe", a: "A", b: "B", risk: "green", unsafe: true });

  assert.ok(segmentCostMultiplier(safe, { allowDanger: false }) < segmentCostMultiplier(red, { allowDanger: false }));
  assert.ok(
    segmentCostMultiplier(flooded, { allowDanger: false }) > 1e8,
    "flooded road is effectively blocked during the normal search",
  );
  assert.ok(segmentCostMultiplier(unsafe, { allowDanger: false }) > 1, "unsafe bridge is penalised");
  assert.ok(
    segmentCostMultiplier(flooded, { allowDanger: true }) < segmentCostMultiplier(flooded, { allowDanger: false }),
    "emergency fallback allows flooded roads at a high cost",
  );
});

test("scoreRoute rewards green, elevated evacuation routes and penalises red roads", () => {
  const from = node("A", 20.3, 85.8, 15);
  const to = node("B", 20.31, 85.8, 15);
  const safe = scoreRoute("safe", {
    nodes: [from, to],
    segments: [
      {
        edge: edge({ id: "evac", a: "A", b: "B", kind: "evacuation", risk: "green", elevation: 15 }),
        from,
        to,
      },
    ],
  });
  const danger = scoreRoute("danger", {
    nodes: [from, to],
    segments: [
      {
        edge: edge({ id: "red", a: "A", b: "B", risk: "red", flooded: true, elevation: 3 }),
        from,
        to,
      },
    ],
  });
  assert.equal(safe.level, "safe");
  assert.equal(safe.usesEvacuationRoute, true);
  assert.ok(safe.safetyScore > danger.safetyScore);
  assert.equal(danger.level, "dangerous");
});

test("nearestGraphNode picks the closest node and rejects an empty graph", () => {
  const nodes = [node("far", 20.4, 85.9), node("near", 20.3001, 85.8001)];
  const nearest = nearestGraphNode(nodes, 20.3, 85.8);
  assert.equal(nearest!.id, "near");
  assert.throws(() => nearestGraphNode([], 20.3, 85.8), /no nodes/i);
});

test("routeHazardWarnings reports red hazard zones crossed by a route", () => {
  const from = node("A", 20.3, 85.8);
  const to = node("B", 20.31, 85.8);
  const zone: Zone = {
    id: "z1",
    name: "Flood hazard zone",
    risk: "red",
    reason: "Simulated flood extent",
    polygon: [
      [20.29, 85.79],
      [20.29, 85.81],
      [20.32, 85.81],
      [20.32, 85.79],
    ],
    source: "TEST FIXTURE",
    reportedAt: "2026-12-19T00:00:00.000Z",
  };
  const route = scoreRoute("r", {
    nodes: [from, to],
    segments: [{ edge: edge({ id: "e", a: "A", b: "B", risk: "yellow" }), from, to }],
  });
  const warnings = routeHazardWarnings(route, [zone]);
  assert.equal(warnings.length, 1);
  const warning = warnings[0]!;
  assert.equal(warning.zone, "Flood hazard zone");
});
