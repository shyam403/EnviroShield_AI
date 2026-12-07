import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  RISK_SPEC_SHA256,
  RISK_SPEC_VERSION,
  SENSOR_THRESHOLDS,
  classifySensorRisk,
  normalizeRiskLabel,
  type SensorKey,
} from "./risk-thresholds.generated.ts";

interface DescendingSpec {
  direction: "lower-is-worse";
  field: string;
  unit: string;
  range: readonly [number, number];
  criticalMax: number | null;
  highMax: number;
  mediumMax: number;
}

interface AscendingSpec {
  direction: "higher-is-worse";
  field: string;
  unit: string;
  range: readonly [number, number];
  highMin: number;
  mediumMin: number;
}

interface RiskSpec {
  version: number;
  levels: string[];
  sensors: {
    flood: DescendingSpec;
    air: DescendingSpec;
    water: DescendingSpec;
    earthquake: AscendingSpec;
  };
  fixtures: { sensor: SensorKey; value: number; expected: string }[];
  labelFixtures: { input: string; expected: string | null }[];
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const specPath = resolve(repoRoot, "shared/risk_thresholds.json");
const rawSpec = readFileSync(specPath, "utf8");
const spec = JSON.parse(rawSpec) as RiskSpec;

const firmwareHeader = readFileSync(resolve(repoRoot, "firmware/src/risk_thresholds.h"), "utf8");
const backend = createRequire(import.meta.url)(
  resolve(repoRoot, "backend/risk-thresholds.generated.js"),
) as {
  RISK_SPEC_VERSION: number;
  RISK_SPEC_SHA256: string;
  SENSOR_THRESHOLDS: Record<SensorKey, DescendingSpec | AscendingSpec>;
  classifySensorRisk: (sensor: SensorKey, value: number) => string | null;
  normalizeRiskLabel: (label: string | null) => string | null;
};

const headerNumber = (name: string): number => {
  const match = new RegExp(`#define\\s+${name}\\s+(-?\\d+)`).exec(firmwareHeader);
  if (!match) throw new Error(`firmware header is missing ${name}`);
  return Number(match[1]);
};

test("generated artifacts are current with shared/risk_thresholds.json", () => {
  const expectedSha = createHash("sha256").update(rawSpec).digest("hex");

  assert.equal(RISK_SPEC_SHA256, expectedSha);
  assert.equal(backend.RISK_SPEC_SHA256, expectedSha);
  assert.ok(
    firmwareHeader.includes(expectedSha),
    "firmware header is stale; run node scripts/gen_risk_thresholds.mjs",
  );
  assert.equal(RISK_SPEC_VERSION, spec.version);
  assert.equal(backend.RISK_SPEC_VERSION, spec.version);
});

test("generated thresholds match the specification", () => {
  assert.deepEqual(SENSOR_THRESHOLDS, spec.sensors);
  assert.deepEqual(backend.SENSOR_THRESHOLDS, spec.sensors);
});

test("firmware header constants match the specification", () => {
  assert.equal(headerNumber("RISK_FLOOD_CRITICAL_MAX"), spec.sensors.flood.criticalMax);
  assert.equal(headerNumber("RISK_FLOOD_HIGH_MAX"), spec.sensors.flood.highMax);
  assert.equal(headerNumber("RISK_FLOOD_MEDIUM_MAX"), spec.sensors.flood.mediumMax);
  assert.equal(headerNumber("RISK_AIR_HIGH_MAX"), spec.sensors.air.highMax);
  assert.equal(headerNumber("RISK_AIR_MEDIUM_MAX"), spec.sensors.air.mediumMax);
  assert.equal(headerNumber("RISK_WATER_HIGH_MAX"), spec.sensors.water.highMax);
  assert.equal(headerNumber("RISK_WATER_MEDIUM_MAX"), spec.sensors.water.mediumMax);
  assert.equal(headerNumber("RISK_EARTHQUAKE_HIGH_MIN"), spec.sensors.earthquake.highMin);
  assert.equal(headerNumber("RISK_EARTHQUAKE_MEDIUM_MIN"), spec.sensors.earthquake.mediumMin);
  // Sensors without a critical band use -1 so the firmware helper can skip it.
  assert.equal(headerNumber("RISK_AIR_CRITICAL_MAX"), -1);
  assert.equal(headerNumber("RISK_WATER_CRITICAL_MAX"), -1);
});

test("every conformance fixture classifies identically in every tier", () => {
  assert.ok(spec.fixtures.length >= 36);

  for (const fixture of spec.fixtures) {
    const label = `${fixture.sensor}@${fixture.value}`;
    assert.equal(classifySensorRisk(fixture.sensor, fixture.value), fixture.expected, label);
    assert.equal(
      backend.classifySensorRisk(fixture.sensor, fixture.value),
      fixture.expected,
      `backend ${label}`,
    );
  }
});

test("label fixtures normalise identically in every tier", () => {
  for (const fixture of spec.labelFixtures) {
    const label = JSON.stringify(fixture.input);
    assert.equal(normalizeRiskLabel(fixture.input), fixture.expected, label);
    assert.equal(backend.normalizeRiskLabel(fixture.input), fixture.expected, `backend ${label}`);
  }
});

test("boundaries are inclusive on the dangerous side and never regress to SAFE", () => {
  assert.equal(classifySensorRisk("flood", 8), "CRITICAL");
  assert.equal(classifySensorRisk("flood", 9), "HIGH");
  assert.equal(classifySensorRisk("flood", 12), "HIGH");
  assert.equal(classifySensorRisk("flood", 21), "LOW");
  assert.equal(classifySensorRisk("air", 54), "HIGH");
  assert.equal(classifySensorRisk("air", 55), "MEDIUM");
  assert.equal(classifySensorRisk("water", 64), "HIGH");
  assert.equal(classifySensorRisk("water", 80), "LOW");
  assert.equal(classifySensorRisk("earthquake", 17), "LOW");
  assert.equal(classifySensorRisk("earthquake", 18), "MEDIUM");
  assert.equal(classifySensorRisk("earthquake", 25), "HIGH");

  assert.equal(classifySensorRisk("flood", null), null);
  assert.equal(classifySensorRisk("flood", Number.NaN), null);
  assert.equal(normalizeRiskLabel("TOTALLY-UNKNOWN"), "MEDIUM");
  assert.equal(normalizeRiskLabel(""), null);
});
