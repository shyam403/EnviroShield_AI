#!/usr/bin/env node
/**
 * Generates the per-language FLOOD risk threshold artifacts from the normative spec.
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

const flood = spec.sensors?.flood;
if (!flood) throw new Error('Spec is missing sensor "flood"');
for (const key of ["criticalMin", "highMin", "moderateMin", "lowMin"]) {
  if (typeof flood[key] !== "number" || !Number.isFinite(flood[key])) {
    throw new Error(`Flood spec needs numeric ${key}`);
  }
}
const levels = spec.levels;
if (levels.length !== 5) throw new Error("Spec must define 5 flood risk levels");

const banner = [
  "GENERATED FILE - DO NOT EDIT BY HAND.",
  `Source of truth: shared/risk_thresholds.json (version ${spec.version})`,
  "Regenerate with: node scripts/gen_risk_thresholds.mjs",
  `spec-sha256: ${specSha}`,
];

const classifyLines = [
  "function classifyFloodRisk(levelM) {",
  "  if (levelM == null || !Number.isFinite(levelM)) return null;",
  "  const spec = FLOOD_THRESHOLDS;",
  "  if (levelM >= spec.criticalMin) return \"CRITICAL\";",
  "  if (levelM >= spec.highMin) return \"HIGH\";",
  "  if (levelM >= spec.moderateMin) return \"MODERATE\";",
  "  if (levelM >= spec.lowMin) return \"LOW\";",
  "  return \"NORMAL\";",
  "}",
];

const normalizeBody = [
  "function normalizeRiskLabel(label) {",
  "  if (label == null) return null;",
  "  const key = String(label).trim().toUpperCase();",
  "  if (!key) return null;",
  "  const mapped = RISK_LABEL_ALIASES[key];",
  "  if (mapped !== undefined) return mapped;",
  "  return UNKNOWN_LABEL_FALLBACK;",
  "}",
];

const isRecognisedBody = [
  "function isRecognisedRiskLabel(label) {",
  "  if (label == null) return false;",
  "  const key = String(label).trim().toUpperCase();",
  "  if (!key) return false;",
  "  if (RISK_LABEL_ALIASES[key] !== undefined) return true;",
  "  return /^(CRIT|SEVERE|HIGH|WARN|MOD|MED|ELEV|LOW|WATCH|NORM|SAFE|GREEN|STABLE)/.test(key);",
  "}",
];

const aliasLines = Object.entries(spec.labelAliases)
  .map(([from, to]) => `  "${from}": "${to}",`)
  .join("\n");

const thresholdLiteral = `{ field: "${flood.field}", unit: "${flood.unit}", direction: "${flood.direction}", range: [${flood.range[0]}, ${flood.range[1]}], criticalMin: ${flood.criticalMin}, highMin: ${flood.highMin}, moderateMin: ${flood.moderateMin}, lowMin: ${flood.lowMin} }`;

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
  "/* Flood river water level in metres, higher is worse.",
  " * CONFIGURABLE LOCAL OPERATIONAL THRESHOLDS - not official danger levels. */",
  `#define RISK_FLOOD_CRITICAL_MIN ${Number(flood.criticalMin).toFixed(2)}`,
  `#define RISK_FLOOD_HIGH_MIN ${Number(flood.highMin).toFixed(2)}`,
  `#define RISK_FLOOD_MODERATE_MIN ${Number(flood.moderateMin).toFixed(2)}`,
  `#define RISK_FLOOD_LOW_MIN ${Number(flood.lowMin).toFixed(2)}`,
  "",
  "#endif /* ENVIROSHIELD_RISK_THRESHOLDS_H */",
  "",
].join("\n");

/* ------------------------------------------------------------- CommonJS build */
const cjs = [
  ...banner.map((line) => `// ${line}`),
  '"use strict";',
  "",
  `const RISK_SPEC_VERSION = ${spec.version};`,
  `const RISK_SPEC_SHA256 = "${specSha}";`,
  `const UNKNOWN_LABEL_FALLBACK = "${spec.unknownLabelFallback}";`,
  `const RISK_LEVELS = ${JSON.stringify(levels)};`,
  "",
  `const FLOOD_THRESHOLDS = ${thresholdLiteral};`,
  "// Backwards-compatible container used by older call sites.",
  "const SENSOR_THRESHOLDS = { flood: FLOOD_THRESHOLDS };",
  "",
  "const RISK_LABEL_ALIASES = {",
  aliasLines,
  "};",
  "",
  "const FLOOD_ALERT_SEVERITY = { NORMAL: null, LOW: null, MODERATE: 'watch', HIGH: 'warning', CRITICAL: 'severe' };",
  "",
  ...classifyLines,
  "",
  "// Legacy name kept for the shared contract tests.",
  "function classifySensorRisk(sensor, value) {",
  "  if (sensor !== 'flood') return null;",
  "  return classifyFloodRisk(value);",
  "}",
  "",
  ...normalizeBody,
  "",
  ...isRecognisedBody,
  "",
  "module.exports = {",
  "  RISK_SPEC_VERSION,",
  "  RISK_SPEC_SHA256,",
  "  UNKNOWN_LABEL_FALLBACK,",
  "  RISK_LEVELS,",
  "  FLOOD_THRESHOLDS,",
  "  SENSOR_THRESHOLDS,",
  "  RISK_LABEL_ALIASES,",
  "  FLOOD_ALERT_SEVERITY,",
  "  classifyFloodRisk,",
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
  'export type SensorRiskLevel = "NORMAL" | "LOW" | "MODERATE" | "HIGH" | "CRITICAL";',
  'export type FloodSensorKey = "flood";',
  "",
  "export interface FloodThresholdSpec {",
  '  readonly field: "river_water_level_m";',
  '  readonly unit: "m";',
  '  readonly direction: "higher-is-worse";',
  "  readonly range: readonly [number, number];",
  "  readonly criticalMin: number;",
  "  readonly highMin: number;",
  "  readonly moderateMin: number;",
  "  readonly lowMin: number;",
  "}",
  "",
  `export const UNKNOWN_LABEL_FALLBACK: SensorRiskLevel = "${spec.unknownLabelFallback}";`,
  "",
  `export const FLOOD_THRESHOLDS: FloodThresholdSpec = ${thresholdLiteral};`,
  "export const SENSOR_THRESHOLDS = { flood: FLOOD_THRESHOLDS } as const;",
  "",
  "export const RISK_LABEL_ALIASES: Readonly<Record<string, SensorRiskLevel>> = {",
  aliasLines,
  "};",
  "",
  "export const FLOOD_ALERT_SEVERITY: Readonly<Record<SensorRiskLevel, string | null>> = {",
  "  NORMAL: null,",
  "  LOW: null,",
  "  MODERATE: \"watch\",",
  "  HIGH: \"warning\",",
  "  CRITICAL: \"severe\",",
  "};",
  "",
  "export function classifyFloodRisk(levelM: number | null | undefined): SensorRiskLevel | null {",
  "  if (levelM == null || !Number.isFinite(levelM)) return null;",
  "  if (levelM >= FLOOD_THRESHOLDS.criticalMin) return \"CRITICAL\";",
  "  if (levelM >= FLOOD_THRESHOLDS.highMin) return \"HIGH\";",
  "  if (levelM >= FLOOD_THRESHOLDS.moderateMin) return \"MODERATE\";",
  "  if (levelM >= FLOOD_THRESHOLDS.lowMin) return \"LOW\";",
  "  return \"NORMAL\";",
  "}",
  "",
  "export function classifySensorRisk(",
  "  sensor: FloodSensorKey,",
  "  value: number | null | undefined,",
  "): SensorRiskLevel | null {",
  "  if (sensor !== \"flood\") return null;",
  "  return classifyFloodRisk(value);",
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
  "  return UNKNOWN_LABEL_FALLBACK;",
  "}",
  "",
  "export function isRecognisedRiskLabel(label: string | null | undefined): boolean {",
  "  if (label == null) return false;",
  "  const key = String(label).trim().toUpperCase();",
  "  if (!key) return false;",
  "  if (RISK_LABEL_ALIASES[key] !== undefined) return true;",
  "  return /^(CRIT|SEVERE|HIGH|WARN|MOD|MED|ELEV|LOW|WATCH|NORM|SAFE|GREEN|STABLE)/.test(key);",
  "}",
  "",
].join("\n");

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
