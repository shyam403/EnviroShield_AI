import assert from "node:assert/strict";
import test from "node:test";

import { localizeAlertRecord } from "./alert-localization.ts";
import { translate } from "./i18n-core.ts";

test("localizeAlertRecord renders DB flood alert completely in English, Telugu, and Hindi", () => {
  const dbAlert = {
    alert_code: "flood.critical",
    risk_level: "CRITICAL",
    hazard_type: "flood",
    station_id: "ENVIRO-001",
    alert_params: {
      station_id: "ENVIRO-001",
      river_water_level_m: 8.6,
      rainfall_intensity_mm_h: 65.0,
      soil_moisture_pct: 91,
    },
  };

  const enOut = localizeAlertRecord(dbAlert, (k, p) => translate("en", k, p));
  const teOut = localizeAlertRecord(dbAlert, (k, p) => translate("te", k, p));
  const hiOut = localizeAlertRecord(dbAlert, (k, p) => translate("hi", k, p));

  assert.match(enOut.title, /Critical Flood Risk/);
  assert.match(enOut.message, /8\.6/);
  assert.match(teOut.title, /వరద/);
  assert.match(teOut.message, /8\.6/);
  assert.match(teOut.action, /ఎత్తైన/);
  assert.doesNotMatch(teOut.message, /Immediate evacuation/);
  assert.match(hiOut.title, /बाढ़/);
  assert.match(hiOut.action, /ऊँचे/);
});

test("localizeAlertRecord parses legacy English alert row into full Telugu", () => {
  const legacy = {
    title: "High flood risk - ENVIRO-001",
    message:
      "River water level 6.40 m at station ENVIRO-001 (rainfall 42.5 mm/h, soil moisture 78%, reservoir 14.20 m). Risk: HIGH.",
    severity: "warning",
    risk_level: "HIGH",
  };
  const teOut = localizeAlertRecord(legacy, (k, p) => translate("te", k, p));
  assert.match(teOut.title, /అధిక వరద ప్రమాదం/);
  assert.match(teOut.message, /6\.40/);
  assert.match(teOut.message, /42\.5/);
  assert.match(teOut.message, /78/);
});

test("localizeAlertRecord localizes earthquake alerts in Telugu and English", () => {
  const eq = {
    alert_code: "earthquake.moderate",
    hazard_type: "earthquake",
    risk_level: "HIGH",
    alert_params: { magnitude: 4.8, distance_km: 120, place: "Bay of Bengal" },
  };
  const enOut = localizeAlertRecord(eq, (k, p) => translate("en", k, p));
  const teOut = localizeAlertRecord(eq, (k, p) => translate("te", k, p));
  assert.match(enOut.title, /Moderate Earthquake M4\.8/);
  assert.match(teOut.title, /మధ్యస్థ భూకంపం M4\.8/);
  assert.match(teOut.message, /USGS/);
});
