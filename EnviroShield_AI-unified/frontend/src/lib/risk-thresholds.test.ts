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
  FLOOD_THRESHOLDS,
  classifyFloodRisk,
  normalizeRiskLabel,
  type FloodSensorKey,
} from "./risk-thresholds.generated.ts";

interface FloodSpec {
  direction: "higher-is-worse";
  field: string;
  unit: string;
  range: readonly [number, number];
  criticalMin: number;
  highMin: number;
  moderateMin: number;
  lowMin: number;
}

interface RiskSpec {
  version: number;
  levels: string[];
  sensors: { flood: FloodSpec };
  fixtures: { sensor: FloodSensorKey; value: number; expected: string }[];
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
  FLOOD_THRESHOLDS: FloodSpec;
  classifyFloodRisk: (value: number) => string | null;
  normalizeRiskLabel: (label: string | null) => string | null;
};

const headerNumber = (name: string): number => {
  const match = new RegExp(`#define\\s+${name}\\s+(-?[0-9.]+)`).exec(firmwareHeader);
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

test("generated thresholds match the flood-only specification", () => {
  assert.deepEqual(FLOOD_THRESHOLDS, spec.sensors.flood);
  assert.deepEqual(backend.FLOOD_THRESHOLDS, spec.sensors.flood);
  assert.deepEqual(Object.keys(spec.sensors), ["flood"]);
  assert.equal(spec.levels.length, 5);
});

test("firmware header constants match the specification", () => {
  assert.equal(headerNumber("RISK_FLOOD_CRITICAL_MIN"), spec.sensors.flood.criticalMin);
  assert.equal(headerNumber("RISK_FLOOD_HIGH_MIN"), spec.sensors.flood.highMin);
  assert.equal(headerNumber("RISK_FLOOD_MODERATE_MIN"), spec.sensors.flood.moderateMin);
  assert.equal(headerNumber("RISK_FLOOD_LOW_MIN"), spec.sensors.flood.lowMin);
});

test("every flood conformance fixture classifies identically in every tier", () => {
  for (const fixture of spec.fixtures) {
    assert.equal(classifyFloodRisk(fixture.value), fixture.expected, `frontend @${fixture.value}`);
    assert.equal(
      backend.classifyFloodRisk(fixture.value),
      fixture.expected,
      `backend @${fixture.value}`,
    );
  }
});

test("label fixtures normalise identically in every tier", () => {
  for (const fixture of spec.labelFixtures) {
    assert.equal(normalizeRiskLabel(fixture.input), fixture.expected, fixture.input);
    assert.equal(backend.normalizeRiskLabel(fixture.input), fixture.expected, fixture.input);
  }
});

test("flood boundaries use all five risk levels", () => {
  assert.equal(classifyFloodRisk(2.99), "NORMAL");
  assert.equal(classifyFloodRisk(3), "LOW");
  assert.equal(classifyFloodRisk(4.5), "MODERATE");
  assert.equal(classifyFloodRisk(6), "HIGH");
  assert.equal(classifyFloodRisk(8), "CRITICAL");
  assert.equal(classifyFloodRisk(null), null);
  assert.equal(classifyFloodRisk(Number.NaN), null);
  assert.equal(normalizeRiskLabel("TOTALLY-UNKNOWN"), "MODERATE");
  assert.equal(normalizeRiskLabel(""), null);
});
