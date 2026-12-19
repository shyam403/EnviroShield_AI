import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyRainfallAccumulation,
  classifyRainfallIntensity,
  classifyRiverDischarge,
  classifyRiverRiseRate,
  classifySoilSaturation,
  evaluateFloodParameters,
} from "./flood-parameters.ts";

test("flood parameter classifiers follow R1 5-level scale", () => {
  assert.equal(classifyRainfallIntensity(5), "NORMAL");
  assert.equal(classifyRainfallIntensity(10), "LOW");
  assert.equal(classifyRainfallIntensity(20), "MODERATE");
  assert.equal(classifyRainfallIntensity(40), "HIGH");
  assert.equal(classifyRainfallIntensity(70), "CRITICAL");

  assert.equal(classifyRiverRiseRate(0.05), "NORMAL");
  assert.equal(classifyRiverRiseRate(0.15), "LOW");
  assert.equal(classifyRiverRiseRate(0.3), "MODERATE");
  assert.equal(classifyRiverRiseRate(0.6), "HIGH");
  assert.equal(classifyRiverRiseRate(1.2), "CRITICAL");

  assert.equal(classifySoilSaturation(30), "NORMAL");
  assert.equal(classifySoilSaturation(50), "LOW");
  assert.equal(classifySoilSaturation(65), "MODERATE");
  assert.equal(classifySoilSaturation(80), "HIGH");
  assert.equal(classifySoilSaturation(95), "CRITICAL");

  assert.equal(classifyRiverDischarge(300), "NORMAL");
  assert.equal(classifyRiverDischarge(800), "LOW");
  assert.equal(classifyRiverDischarge(1500), "MODERATE");
  assert.equal(classifyRiverDischarge(2600), "HIGH");
  assert.equal(classifyRiverDischarge(4000), "CRITICAL");

  assert.equal(classifyRainfallAccumulation(10), "NORMAL");
  assert.equal(classifyRainfallAccumulation(30), "LOW");
  assert.equal(classifyRainfallAccumulation(75), "MODERATE");
  assert.equal(classifyRainfallAccumulation(120), "HIGH");
  assert.equal(classifyRainfallAccumulation(200), "CRITICAL");
});

test("evaluateFloodParameters reads R1 contract fields directly", () => {
  const summary = evaluateFloodParameters({
    river_water_level_m: 6.42,
    rainfall_intensity_mm_h: 42.5,
    rainfall_24h_mm: 118.0,
    water_level_rise_rate_m_h: 0.35,
    river_discharge_m3_s: 1850,
    soil_moisture_pct: 78,
    reservoir_level_m: 12.8,
  });

  assert.equal(summary.riverWaterLevelM, 6.42);
  assert.equal(summary.parameters.river_water_level.level, "HIGH");
  assert.equal(summary.parameters.rainfall_intensity.level, "HIGH");
  assert.equal(summary.parameters.river_rise_rate.level, "MODERATE");
  assert.equal(summary.parameters.soil_saturation.level, "HIGH");
  assert.equal(summary.parameters.rainfall_accumulation.level, "HIGH");
  assert.equal(summary.parameters.river_discharge.level, "MODERATE");
});

test("evaluateFloodParameters derives river rise rate from previous reading when omitted", () => {
  const summary = evaluateFloodParameters(
    { river_water_level_m: 5.5, created_at: "2026-12-19T12:00:00Z" },
    { river_water_level_m: 5.0, created_at: "2026-12-19T11:00:00Z" },
  );
  assert.equal(summary.riverRiseRateMHr, 0.5);
  assert.equal(summary.parameters.river_rise_rate.level, "HIGH");
});
