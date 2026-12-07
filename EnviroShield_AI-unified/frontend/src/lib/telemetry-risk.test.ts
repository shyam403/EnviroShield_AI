import test from "node:test";
import assert from "node:assert/strict";

import { evaluateOverallRisk } from "./ai-monitor.ts";
import { classifySensorRisk, normalizeRiskLabel } from "./risk-thresholds.generated.ts";

test("HIGH telemetry marks the system unsafe and LOW telemetry clears it", () => {
  const highRisk = evaluateOverallRisk({
    water_distance_cm: 8,
    flood_risk: "HIGH",
    earthquake_level: 30,
    earthquake_risk: "HIGH",
    air_quality: 45,
    air_risk: "HIGH",
    water_quality: 55,
    water_risk: "HIGH",
    mode: "MANUAL",
    created_at: new Date().toISOString(),
  });

  // 8 cm clearance is the canonical CRITICAL flood band.
  assert.equal(highRisk.overallRisk, "CRITICAL");
  assert.equal(highRisk.isSafe, false);
  assert.ok(highRisk.alerts.length >= 4);

  const lowRisk = evaluateOverallRisk({
    water_distance_cm: 100,
    flood_risk: "LOW",
    earthquake_level: 8,
    earthquake_risk: "LOW",
    air_quality: 70,
    air_risk: "MEDIUM",
    water_quality: 80,
    water_risk: "LOW",
    mode: "AUTO",
    created_at: new Date().toISOString(),
  });

  assert.equal(lowRisk.overallRisk, "LOW");
  assert.equal(lowRisk.isSafe, true);
  assert.equal(lowRisk.alerts.length, 0);
});

test("numeric readings are authoritative over supplied labels", () => {
  const result = evaluateOverallRisk({
    water_distance_cm: 100,
    flood_risk: "CRITICAL",
    air_quality: 70,
    air_risk: "HIGH",
    water_quality: 80,
    earthquake_level: 8,
  });

  assert.equal(result.overallRisk, "LOW");
  assert.deepEqual(result.labelMismatch.map((entry) => entry.sensor).sort(), ["air", "flood"]);
});

test("unrecognised risk labels never resolve to SAFE", () => {
  const result = evaluateOverallRisk({
    flood_risk: "BANANA",
    air_risk: "MELTDOWN",
  });

  assert.equal(result.overallRisk, "MEDIUM");
  assert.equal(normalizeRiskLabel("BANANA"), "MEDIUM");
  assert.equal(normalizeRiskLabel("MELTDOWN"), "MEDIUM");
});

test("missing telemetry keeps the deferred SAFE default", () => {
  const result = evaluateOverallRisk(null);

  assert.equal(result.overallRisk, "SAFE");
  assert.equal(result.isSafe, true);
  assert.deepEqual(result.labelMismatch, []);
});

test("flood is classified from clearance, not from a water level", () => {
  assert.equal(classifySensorRisk("flood", 8), "CRITICAL");
  assert.equal(classifySensorRisk("flood", 82), "LOW");
});
