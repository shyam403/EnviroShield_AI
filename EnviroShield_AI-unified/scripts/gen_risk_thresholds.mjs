#!/usr/bin/env node
/**
 * Generates the per-language risk threshold artifacts from the normative spec.
 *
 * Source of truth: shared/risk_thresholds.json
 * Outputs:
 *   - firmware/src/risk_thresholds.h
 *   - backend/risk-thresholds.generated.js
 *   - frontend/src/lib/risk-thresholds.generated.ts
 *
 * Plain Node.js, no dependencies. Run after editing the JSON:
 *   node scripts/gen_risk_thresholds.mjs
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const specPath = resolve(repoRoot, "shared/risk_thresholds.json");

const rawSpec = readFileSync(specPath, "utf8");
const spec = JSON.parse(rawSpec);
const specSha = createHash("sha256").update(rawSpec).digest("hex");

const SENSOR_KEYS = ["flood", "air", "water", "earthquake"];

for (const key of SENSOR_KEYS) {
  if (!spec.sensors[key]) throw new Error(`Spec is missing sensor "${key}"`);
}
for (const key of SENSOR_KEYS) {
  const sensor = spec.sensors[key];
  if (sensor.direction === "higher-is-worse") {
    if (!Number.isInteger(sensor.highMin) || !Number.isInteger(sensor.mediumMin)) {
      throw new Error(`Sensor "${key}" needs integer highMin/mediumMin`);
    }
  } else {
    if (!Number.isInteger(sensor.highMax) || !Number.isInteger(sensor.mediumMax)) {
      throw new Error(`Sensor "${key}" needs integer highMax/mediumMax`);
    }
  }
}

const banner = [
  "GENERATED FILE - DO NOT EDIT BY HAND.",
  `Source of truth: shared/risk_thresholds.json (version ${spec.version})`,
  "Regenerate with: node scripts/gen_risk_thresholds.mjs",
  `spec-sha256: ${specSha}`,
];

/* ------------------------------------------------------------------ firmware */

const cHeader = [
  "#ifndef ENVIROSHIELD_RISK_THRESHOLDS_H",
  "#define ENVIROSHIELD_RISK_THRESHOLDS_H",
  "",
  ...banner.map((line) => `/* ${line} */`),
  "",
  `#define RISK_SPEC_VERSION ${spec.version}`,
  `#define RISK_SPEC_SHA256 "${specSha}"`,
  "",
  "/* Flood: clearance in cm, lower is worse. */",
  `#define RISK_FLOOD_CRITICAL_MAX ${spec.sensors.flood.criticalMax ?? -1}`,
  `#define RISK_FLOOD_HIGH_MAX ${spec.sensors.flood.highMax}`,
  `#define RISK_FLOOD_MEDIUM_MAX ${spec.sensors.flood.mediumMax}`,
  "",
  "/* Air quality: percent purity, lower is worse. -1 means no critical band. */",
  `#define RISK_AIR_CRITICAL_MAX ${spec.sensors.air.criticalMax ?? -1}`,
  `#define RISK_AIR_HIGH_MAX ${spec.sensors.air.highMax}`,
  `#define RISK_AIR_MEDIUM_MAX ${spec.sensors.air.mediumMax}`,
  "",
  "/* Water quality: percent purity, lower is worse. -1 means no critical band. */",
  `#define RISK_WATER_CRITICAL_MAX ${spec.sensors.water.criticalMax ?? -1}`,
  `#define RISK_WATER_HIGH_MAX ${spec.sensors.water.highMax}`,
  `#define RISK_WATER_MEDIUM_MAX ${spec.sensors.water.mediumMax}`,
  "",
  "/* Earthquake: seismic index, higher is worse. */",
  `#define RISK_EARTHQUAKE_HIGH_MIN ${spec.sensors.earthquake.highMin}`,
  `#define RISK_EARTHQUAKE_MEDIUM_MIN ${spec.sensors.earthquake.mediumMin}`,
  "",
  "#endif /* ENVIROSHIELD_RISK_THRESHOLDS_H */",
  "",
].join("\n");

/* ------------------------------------------------------------- JS and TS body */

const sensorLines = (indent, quote) =>
  SENSOR_KEYS.map((key) => {
    const sensor = spec.sensors[key];
    const fields = [
      `direction: ${quote}${sensor.direction}${quote}`,
      `field: ${quote}${sensor.field}${quote}`,
      `unit: ${quote}${sensor.unit}${quote}`,
      `range: [${sensor.range[0]}, ${sensor.range[1]}]`,
    ];
    if (sensor.direction === "higher-is-worse") {
      fields.push(`highMin: ${sensor.highMin}`, `mediumMin: ${sensor.mediumMin}`);
    } else {
      fields.push(
        `criticalMax: ${sensor.criticalMax === null ? "null" : sensor.criticalMax}`,
        `highMax: ${sensor.highMax}`,
        `mediumMax: ${sensor.mediumMax}`,
      );
    }
    return `${indent}${key}: { ${fields.join(", ")} },`;
  }).join("\n");

const aliasLines = Object.entries(spec.labelAliases)
  .map(([from, to]) => `  "${from}": "${to}",`)
  .join("\n");

const classifyBody = [
  "function classifySensorRisk(sensor, value) {",
  "  if (value == null || !Number.isFinite(value)) return null;",
  "  const spec = SENSOR_THRESHOLDS[sensor];",
  "  if (!spec) return null;",
  '  if (spec.direction === "higher-is-worse") {',
  '    if (value >= spec.highMin) return "HIGH";',
  '    if (value >= spec.mediumMin) return "MEDIUM";',
  '    return "LOW";',
  "  }",
  "  if (spec.criticalMax != null && value <= spec.criticalMax) return \"CRITICAL\";",
  '  if (value <= spec.highMax) return "HIGH";',
  '  if (value <= spec.mediumMax) return "MEDIUM";',
  '  return "LOW";',
  "}",
].join("\n");

const normalizeBody = [
  "function normalizeRiskLabel(label) {",
  "  if (label == null) return null;",
  "  const key = String(label).trim().toUpperCase();",
  "  if (!key) return null;",
  "  const mapped = RISK_LABEL_ALIASES[key];",
  "  if (mapped !== undefined) return mapped;",
  '  if (/^CRIT|^SEVERE/.test(key)) return "CRITICAL";',
  '  if (/^HIGH|^DANGER|^RED/.test(key)) return "HIGH";',
  '  if (/^MED|^MOD|^WARN|^ELEV|^POOR|^UNSAFE/.test(key)) return "MEDIUM";',
  '  if (/^LOW|^SAFE|^GOOD|^STABLE|^NORM|^GREEN/.test(key)) return "LOW";',
  "  return UNKNOWN_LABEL_FALLBACK;",
  "}",
].join("\n");

const isRecognisedBody = [
  "function isRecognisedRiskLabel(label) {",
  "  if (label == null) return false;",
  "  const key = String(label).trim().toUpperCase();",
  "  if (!key) return false;",
  "  if (RISK_LABEL_ALIASES[key] !== undefined) return true;",
  "  return /^(CRIT|SEVERE|HIGH|DANGER|RED|MED|MOD|WARN|ELEV|POOR|UNSAFE|LOW|SAFE|GOOD|STABLE|NORM|GREEN)/.test(key);",
  "}",
].join("\n");

/* ------------------------------------------------------------- CommonJS build */

const cjs = [
  ...banner.map((line) => `// ${line}`),
  '"use strict";',
  "",
  `const RISK_SPEC_VERSION = ${spec.version};`,
  `const RISK_SPEC_SHA256 = "${specSha}";`,
  `const UNKNOWN_LABEL_FALLBACK = "${spec.unknownLabelFallback}";`,
  `const RISK_LEVELS = ${JSON.stringify(spec.levels)};`,
  "",
  "const SENSOR_THRESHOLDS = {",
  sensorLines("  ", '"'),
  "};",
  "",
  "const RISK_LABEL_ALIASES = {",
  aliasLines,
  "};",
  "",
  classifyBody,
  "",
  normalizeBody,
  "",
  isRecognisedBody,
  "",
  "module.exports = {",
  "  RISK_SPEC_VERSION,",
  "  RISK_SPEC_SHA256,",
  "  UNKNOWN_LABEL_FALLBACK,",
  "  RISK_LEVELS,",
  "  SENSOR_THRESHOLDS,",
  "  RISK_LABEL_ALIASES,",
  "  classifySensorRisk,",
  "  normalizeRiskLabel,",
  "  isRecognisedRiskLabel,",
  "};",
  "",
].join("\n");

/* ---------------------------------------------------------------- TypeScript */

const ts = [
  ...banner.map((line) => `// ${line}`),
  "/* eslint-disable */",
  "",
  `export const RISK_SPEC_VERSION = ${spec.version};`,
  `export const RISK_SPEC_SHA256 = "${specSha}";`,
  "",
  'export type SensorKey = "flood" | "air" | "water" | "earthquake";',
  'export type SensorRiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";',
  "",
  "export interface DescendingSensorSpec {",
  '  readonly direction: "lower-is-worse";',
  "  readonly field: string;",
  "  readonly unit: string;",
  "  readonly range: readonly [number, number];",
  "  readonly criticalMax: number | null;",
  "  readonly highMax: number;",
  "  readonly mediumMax: number;",
  "}",
  "",
  "export interface AscendingSensorSpec {",
  '  readonly direction: "higher-is-worse";',
  "  readonly field: string;",
  "  readonly unit: string;",
  "  readonly range: readonly [number, number];",
  "  readonly highMin: number;",
  "  readonly mediumMin: number;",
  "}",
  "",
  "export type SensorSpec = DescendingSensorSpec | AscendingSensorSpec;",
  "",
  `export const UNKNOWN_LABEL_FALLBACK: SensorRiskLevel = "${spec.unknownLabelFallback}";`,
  "",
  "export const SENSOR_THRESHOLDS: Readonly<Record<SensorKey, SensorSpec>> = {",
  sensorLines("  ", '"'),
  "};",
  "",
  "export const RISK_LABEL_ALIASES: Readonly<Record<string, SensorRiskLevel>> = {",
  aliasLines,
  "};",
  "",
  "export function classifySensorRisk(",
  "  sensor: SensorKey,",
  "  value: number | null | undefined,",
  "): SensorRiskLevel | null {",
  "  if (value == null || !Number.isFinite(value)) return null;",
  "  const spec = SENSOR_THRESHOLDS[sensor];",
  '  if (spec.direction === "higher-is-worse") {',
  '    if (value >= spec.highMin) return "HIGH";',
  '    if (value >= spec.mediumMin) return "MEDIUM";',
  '    return "LOW";',
  "  }",
  '  if (spec.criticalMax != null && value <= spec.criticalMax) return "CRITICAL";',
  '  if (value <= spec.highMax) return "HIGH";',
  '  if (value <= spec.mediumMax) return "MEDIUM";',
  '  return "LOW";',
  "}",
  "",
  "export function normalizeRiskLabel(",
  "  label: string | null | undefined,",
  "): SensorRiskLevel | null {",
  "  if (label == null) return null;",
  "  const key = String(label).trim().toUpperCase();",
  "  if (!key) return null;",
  "  const mapped = RISK_LABEL_ALIASES[key];",
  "  if (mapped !== undefined) return mapped;",
  '  if (/^CRIT|^SEVERE/.test(key)) return "CRITICAL";',
  '  if (/^HIGH|^DANGER|^RED/.test(key)) return "HIGH";',
  '  if (/^MED|^MOD|^WARN|^ELEV|^POOR|^UNSAFE/.test(key)) return "MEDIUM";',
  '  if (/^LOW|^SAFE|^GOOD|^STABLE|^NORM|^GREEN/.test(key)) return "LOW";',
  "  return UNKNOWN_LABEL_FALLBACK;",
  "}",
  "",
  "export function isRecognisedRiskLabel(label: string | null | undefined): boolean {",
  "  if (label == null) return false;",
  "  const key = String(label).trim().toUpperCase();",
  "  if (!key) return false;",
  "  if (RISK_LABEL_ALIASES[key] !== undefined) return true;",
  "  return /^(CRIT|SEVERE|HIGH|DANGER|RED|MED|MOD|WARN|ELEV|POOR|UNSAFE|LOW|SAFE|GOOD|STABLE|NORM|GREEN)/.test(key);",
  "}",
  "",
].join("\n");

/* --------------------------------------------------------------------- write */

const outputs = [
  ["firmware/src/risk_thresholds.h", cHeader],
  ["backend/risk-thresholds.generated.js", cjs],
  ["frontend/src/lib/risk-thresholds.generated.ts", ts],
];

for (const [relativePath, contents] of outputs) {
  writeFileSync(resolve(repoRoot, relativePath), contents, "utf8");
  console.log(`wrote ${relativePath}`);
}

console.log(`spec version ${spec.version}, sha256 ${specSha}`);
