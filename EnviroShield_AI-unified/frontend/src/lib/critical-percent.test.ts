import assert from "node:assert/strict";
import test from "node:test";

import {
  computeSensorCriticalPercent,
  evaluateCriticalPercent,
  shouldTriggerCriticalAlert,
  tierFromCriticalPercent,
} from "./critical-percent.ts";

test("computeSensorCriticalPercent aligns with R1 flood thresholds (river_water_level_m)", () => {
  assert.ok(computeSensorCriticalPercent("flood", 0) < 30);
  assert.ok(computeSensorCriticalPercent("flood", 2.99) < 30);
  assert.ok(computeSensorCriticalPercent("flood", 3.5) >= 30 && computeSensorCriticalPercent("flood", 3.5) < 50);
  assert.ok(computeSensorCriticalPercent("flood", 4.5) >= 50 && computeSensorCriticalPercent("flood", 4.5) < 75);
  assert.ok(computeSensorCriticalPercent("flood", 6.0) >= 75 && computeSensorCriticalPercent("flood", 6.0) < 90);
  assert.ok(computeSensorCriticalPercent("flood", 8.0) >= 90);
  assert.equal(computeSensorCriticalPercent("flood", 30), 100);
});

test("tierFromCriticalPercent maps percentages to alert tiers", () => {
  assert.equal(tierFromCriticalPercent(0), "normal");
  assert.equal(tierFromCriticalPercent(49), "normal");
  assert.equal(tierFromCriticalPercent(50), "warning");
  assert.equal(tierFromCriticalPercent(74), "warning");
  assert.equal(tierFromCriticalPercent(75), "high");
  assert.equal(tierFromCriticalPercent(89), "high");
  assert.equal(tierFromCriticalPercent(90), "critical");
  assert.equal(tierFromCriticalPercent(100), "critical");
});

test("evaluateCriticalPercent selects dominant flood sensor", () => {
  const result = evaluateCriticalPercent({
    river_water_level_m: 6.5,
    rainfall_intensity_mm_h: 10,
    soil_moisture_pct: 50,
    water_level_rise_rate_m_h: 0.05,
    reservoir_level_m: 8,
  });
  assert.equal(result.dominantSensor, "flood");
  assert.equal(result.tier, "high");
  assert.equal(result.sensors.flood.risk, "HIGH");
});

test("evaluateCriticalPercent falls back to normalized label when numeric value missing", () => {
  const result = evaluateCriticalPercent({ risk_level: "MEDIUM" });
  assert.equal(result.sensors.flood.risk, "MODERATE");
  assert.equal(result.tier, "warning");
});

test("shouldTriggerCriticalAlert triggers on threshold cross, escalation, and respects cooldown", () => {
  const warnEval = evaluateCriticalPercent({ river_water_level_m: 4.8 });
  const d1 = shouldTriggerCriticalAlert(null, warnEval, { enabled: true, thresholdPercent: 50 }, 1000);
  assert.equal(d1.shouldNotify, true);
  assert.equal(d1.reason, "crossed-threshold");

  const d2 = shouldTriggerCriticalAlert(d1.nextSnapshot, warnEval, { enabled: true, thresholdPercent: 50 }, 5000);
  assert.equal(d2.shouldNotify, false);
  assert.equal(d2.reason, "suppressed");

  const highEval = evaluateCriticalPercent({ river_water_level_m: 6.5 });
  const d3 = shouldTriggerCriticalAlert(d1.nextSnapshot, highEval, { enabled: true, thresholdPercent: 50 }, 6000);
  assert.equal(d3.shouldNotify, true);
  assert.equal(d3.reason, "tier-escalated");

  const normalEval = evaluateCriticalPercent({ river_water_level_m: 1.5 });
  const d4 = shouldTriggerCriticalAlert(d3.nextSnapshot, normalEval, { enabled: true, thresholdPercent: 50 }, 7000);
  assert.equal(d4.shouldNotify, false);
  assert.equal(d4.reason, "below-threshold");
  assert.equal(d4.nextSnapshot, null);
});
