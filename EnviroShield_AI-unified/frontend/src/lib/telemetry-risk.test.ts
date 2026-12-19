import test from "node:test";
import assert from "node:assert/strict";

import { evaluateOverallRisk } from "./ai-monitor.ts";
import { classifyFloodRisk, normalizeRiskLabel } from "./risk-thresholds.generated.ts";

test("flood telemetry HIGH/CRITICAL marks the system unsafe and NORMAL clears it", () => {
  const critical = evaluateOverallRisk({
    river_water_level_m: 8.2,
    flood_risk: "CRITICAL",
    sensor_timestamp: new Date().toISOString(),
  });
  assert.equal(critical.overallRisk, "CRITICAL");
  assert.equal(critical.isSafe, false);
  assert.ok(critical.alerts.length >= 1);

  const normal = evaluateOverallRisk({
    river_water_level_m: 2.1,
    flood_risk: "NORMAL",
    sensor_timestamp: new Date().toISOString(),
  });
  assert.equal(normal.overallRisk, "NORMAL");
  assert.equal(normal.isSafe, true);
  assert.equal(normal.alerts.length, 0);
});

test("numeric river level is authoritative over a supplied label", () => {
  const result = evaluateOverallRisk({
    river_water_level_m: 2.0,
    flood_risk: "CRITICAL",
  });
  assert.equal(result.overallRisk, "NORMAL");
  assert.equal(result.labelMismatch[0]?.sensor, "flood");
});

test("unrecognised risk labels never resolve to NORMAL", () => {
  const result = evaluateOverallRisk({ flood_risk: "BANANA" });
  assert.equal(result.overallRisk, "MODERATE");
  assert.equal(normalizeRiskLabel("BANANA"), "MODERATE");
});

test("missing telemetry keeps the deferred NORMAL default", () => {
  const result = evaluateOverallRisk(null);
  assert.equal(result.overallRisk, "NORMAL");
  assert.equal(result.isSafe, true);
});

test("flood is classified from river water level in metres", () => {
  assert.equal(classifyFloodRisk(2.9), "NORMAL");
  assert.equal(classifyFloodRisk(3.1), "LOW");
  assert.equal(classifyFloodRisk(4.6), "MODERATE");
  assert.equal(classifyFloodRisk(6.5), "HIGH");
  assert.equal(classifyFloodRisk(8.0), "CRITICAL");
});
