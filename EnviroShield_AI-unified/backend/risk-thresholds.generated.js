// GENERATED FILE - DO NOT EDIT BY HAND.
// Source of truth: shared/risk_thresholds.json (version 2)
// Regenerate with: node scripts/gen_risk_thresholds.mjs
// spec-sha256: d6ce31f2b00a522251ff722c056c5f7948dbbeb6deb4f9b1b20f595353ace017
"use strict";

const RISK_SPEC_VERSION = 2;
const RISK_SPEC_SHA256 = "d6ce31f2b00a522251ff722c056c5f7948dbbeb6deb4f9b1b20f595353ace017";
const UNKNOWN_LABEL_FALLBACK = "MODERATE";
const RISK_LEVELS = ["NORMAL","LOW","MODERATE","HIGH","CRITICAL"];

const FLOOD_THRESHOLDS = { field: "river_water_level_m", unit: "m", direction: "higher-is-worse", range: [0, 30], criticalMin: 8, highMin: 6, moderateMin: 4.5, lowMin: 3 };
// Backwards-compatible container used by older call sites.
const SENSOR_THRESHOLDS = { flood: FLOOD_THRESHOLDS };

const RISK_LABEL_ALIASES = {
  "CRITICAL": "CRITICAL",
  "SEVERE": "CRITICAL",
  "HIGH": "HIGH",
  "WARNING": "HIGH",
  "MODERATE": "MODERATE",
  "MEDIUM": "MODERATE",
  "ELEVATED": "MODERATE",
  "LOW": "LOW",
  "WATCH": "LOW",
  "NORMAL": "NORMAL",
  "SAFE": "NORMAL",
  "GREEN": "NORMAL",
  "STABLE": "NORMAL",
};

const FLOOD_ALERT_SEVERITY = { NORMAL: null, LOW: null, MODERATE: 'watch', HIGH: 'warning', CRITICAL: 'severe' };

function classifyFloodRisk(levelM) {
  if (levelM == null || !Number.isFinite(levelM)) return null;
  const spec = FLOOD_THRESHOLDS;
  if (levelM >= spec.criticalMin) return "CRITICAL";
  if (levelM >= spec.highMin) return "HIGH";
  if (levelM >= spec.moderateMin) return "MODERATE";
  if (levelM >= spec.lowMin) return "LOW";
  return "NORMAL";
}

// Legacy name kept for the shared contract tests.
function classifySensorRisk(sensor, value) {
  if (sensor !== 'flood') return null;
  return classifyFloodRisk(value);
}

function normalizeRiskLabel(label) {
  if (label == null) return null;
  const key = String(label).trim().toUpperCase();
  if (!key) return null;
  const mapped = RISK_LABEL_ALIASES[key];
  if (mapped !== undefined) return mapped;
  return UNKNOWN_LABEL_FALLBACK;
}

function isRecognisedRiskLabel(label) {
  if (label == null) return false;
  const key = String(label).trim().toUpperCase();
  if (!key) return false;
  if (RISK_LABEL_ALIASES[key] !== undefined) return true;
  return /^(CRIT|SEVERE|HIGH|WARN|MOD|MED|ELEV|LOW|WATCH|NORM|SAFE|GREEN|STABLE)/.test(key);
}

module.exports = {
  RISK_SPEC_VERSION,
  RISK_SPEC_SHA256,
  UNKNOWN_LABEL_FALLBACK,
  RISK_LEVELS,
  FLOOD_THRESHOLDS,
  SENSOR_THRESHOLDS,
  RISK_LABEL_ALIASES,
  FLOOD_ALERT_SEVERITY,
  classifyFloodRisk,
  classifySensorRisk,
  normalizeRiskLabel,
  isRecognisedRiskLabel,
};
