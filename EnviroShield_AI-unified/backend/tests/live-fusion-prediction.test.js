/**
 * Tests for Live Regional Weather + GloFAS River Discharge -> East Godavari Risk Engine.
 *
 * Verifies:
 *  1. Open-Meteo weather maps to exact 7 weather feature names & units.
 *  2. GloFAS discharge maps to river_discharge_m3s & river_discharge_change_3d_m3s (m3/s).
 *  3. river_water_level_m stays null (never converted from discharge or fabricated).
 *  4. Missing upstream values return complete=false with exact missing feature list.
 *  5. Backend /api/environment/prediction forwards real features to Risk Engine and
 *     returns top 3 factors, 3 scenarios, and honest LOEO + chronological metrics.
 *  6. Offline Risk Engine returns HTTP 503 RISK_ENGINE_UNAVAILABLE (never MODEL NOT TRAINED).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const {
  MODEL_FEATURE_UNITS,
  buildModelFeatures,
  createEnvDataService,
  normalizeWeatherResponse,
  normalizeRiverResponse,
} = require('../env-data');

const backendDir = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Backend did not start in time');
}

function makeSampleWeatherJson(targetDate = '2026-12-19', overrideMissing = null) {
  const dates = [
    '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15',
    '2026-12-16', '2026-12-17', '2026-12-18', targetDate, '2026-12-20',
  ];
  const precip = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 10.0, 2.0];
  const temp = [27.0, 27.5, 28.0, 28.1, 28.2, 28.3, 28.4, 29.5, 29.0];
  const rh = [70, 71, 72, 74, 75, 76, 78, 82, 80];
  const smTop = [0.22, 0.23, 0.24, 0.25, 0.26, 0.27, 0.28, 0.34, 0.30];
  const smRoot = [0.21, 0.22, 0.22, 0.23, 0.24, 0.25, 0.26, 0.31, 0.29];

  if (overrideMissing === 'soil_moisture_7_to_28cm_mean') {
    smRoot[7] = null;
  }
  if (overrideMissing === 'precip_window') {
    precip[4] = null;
  }

  return {
    latitude: 17.0,
    longitude: 81.75,
    current: {
      time: `${targetDate}T12:00`,
      temperature_2m: 30.2,
      relative_humidity_2m: 81,
      precipitation: 1.5,
      weather_code: 61,
    },
    hourly: {
      time: [`${targetDate}T12:00`],
      precipitation: [1.5],
      soil_moisture_0_to_7cm: [0.34],
    },
    daily: {
      time: dates,
      precipitation_sum: precip,
      temperature_2m_mean: temp,
      relative_humidity_2m_mean: rh,
      soil_moisture_0_to_7cm_mean: smTop,
      soil_moisture_7_to_28cm_mean: smRoot,
    },
  };
}

function makeSampleRiverJson(targetDate = '2026-12-19', missingPrev3 = false) {
  const dates = [
    '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15',
    '2026-12-16', '2026-12-17', '2026-12-18', targetDate, '2026-12-20',
  ];
  const discharge = [400, 410, 420, 430, 450, 480, 520, 600, 640];
  if (missingPrev3) discharge[4] = null;
  return {
    latitude: 16.975,
    longitude: 81.725,
    daily: {
      time: dates,
      river_discharge: discharge,
    },
  };
}

test('buildModelFeatures maps Open-Meteo & GloFAS to exact 9 trained features without fabricating water level', () => {
  const retrievedAt = '2026-12-19T06:30:00.000Z';
  const weather = normalizeWeatherResponse(makeSampleWeatherJson('2026-12-19'), retrievedAt);
  const river = normalizeRiverResponse(makeSampleRiverJson('2026-12-19'), retrievedAt);
  const bundle = buildModelFeatures(weather, river, '2026-12-19');

  assert.equal(bundle.complete, true);
  assert.deepEqual(bundle.missing, []);
  assert.deepEqual(bundle.invalid, []);
  assert.equal(bundle.target_date, '2026-12-19');

  // Exact 7 weather features
  assert.equal(bundle.features.precipitation_mm, 10);
  assert.equal(bundle.features.rain_3d_mm, 23); // 6 + 7 + 10
  assert.equal(bundle.features.rain_7d_mm, 37); // 2 + 3 + 4 + 5 + 6 + 7 + 10
  assert.equal(bundle.features.temperature_mean_c, 29.5);
  assert.equal(bundle.features.relative_humidity_mean_pct, 82);
  assert.equal(bundle.features.soil_moisture_0_7, 0.34);
  assert.equal(bundle.features.soil_moisture_7_28, 0.31);

  // Exact 2 GloFAS river discharge features (m3/s, NOT water level m)
  assert.equal(bundle.features.river_discharge_m3s, 600);
  assert.equal(bundle.features.river_discharge_change_3d_m3s, 150); // 600 - 450

  // Units match trained model contract
  assert.equal(MODEL_FEATURE_UNITS.river_discharge_m3s, 'm3/s');
  assert.equal(MODEL_FEATURE_UNITS.river_discharge_change_3d_m3s, 'm3/s');
  assert.equal(MODEL_FEATURE_UNITS.precipitation_mm, 'mm');
  assert.equal(MODEL_FEATURE_UNITS.temperature_mean_c, 'C');
  assert.equal(MODEL_FEATURE_UNITS.soil_moisture_0_7, 'm3/m3');

  // Never convert discharge to river water level (m)
  assert.equal(bundle.river_water_level_m, null);
  assert.equal(bundle.river_level_status, 'UNAVAILABLE');
  assert.equal(river.river_water_level_m, null);
});

test('buildModelFeatures refuses to fabricate missing soil moisture, rainfall history, or 3d discharge change', () => {
  const retrievedAt = '2026-12-19T06:30:00.000Z';
  const weatherNoRoot = normalizeWeatherResponse(
    makeSampleWeatherJson('2026-12-19', 'soil_moisture_7_to_28cm_mean'),
    retrievedAt,
  );
  const river = normalizeRiverResponse(makeSampleRiverJson('2026-12-19'), retrievedAt);
  const b1 = buildModelFeatures(weatherNoRoot, river, '2026-12-19');
  assert.equal(b1.complete, false);
  assert.ok(b1.missing.includes('soil_moisture_7_28'));
  assert.equal(b1.features.soil_moisture_7_28, null);

  const weatherGap = normalizeWeatherResponse(
    makeSampleWeatherJson('2026-12-19', 'precip_window'),
    retrievedAt,
  );
  const b2 = buildModelFeatures(weatherGap, river, '2026-12-19');
  assert.equal(b2.complete, false);
  assert.ok(b2.missing.includes('rain_7d_mm'));
  assert.equal(b2.features.rain_7d_mm, null);

  const weatherOk = normalizeWeatherResponse(makeSampleWeatherJson('2026-12-19'), retrievedAt);
  const riverGap = normalizeRiverResponse(makeSampleRiverJson('2026-12-19', true), retrievedAt);
  const b3 = buildModelFeatures(weatherOk, riverGap, '2026-12-19');
  assert.equal(b3.complete, false);
  assert.ok(b3.missing.includes('river_discharge_change_3d_m3s'));
  assert.equal(b3.features.river_discharge_change_3d_m3s, null);
});

test('GET /api/environment/prediction returns HTTP 503 RISK_ENGINE_UNAVAILABLE (not MODEL NOT TRAINED) when offline', async () => {
  const port = await getFreePort();
  const dbPath = path.join(os.tmpdir(), `enviroshield-livepred-off-${process.pid}-${Date.now()}.db`);
  const backendUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: backendDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      ENVIROSHIELD_TEST_SHUTDOWN: '1',
      PORT: String(port),
      SQLITE_DB_PATH: dbPath,
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      SUPABASE_SECRET_KEY: '',
      SUPABASE_ANON_KEY: '',
      SUPABASE_PUBLISHABLE_KEY: '',
      RISK_ENGINE_URL: 'http://127.0.0.1:1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitForHealth(backendUrl);
    const res = await fetch(`${backendUrl}/api/environment/prediction`);
    const body = await res.json();
    assert.ok(
      res.status === 503 || body.status === 'MISSING_INPUTS',
      `Expected 503 or MISSING_INPUTS, got ${res.status} / ${body.status}`,
    );
    assert.equal(body.prediction_engine, 'east-godavari-risk-engine');
    assert.equal(body.river_water_level_m, null);
    assert.equal(body.river_level_status, 'UNAVAILABLE');
    // Must NEVER claim MODEL NOT TRAINED when the East Godavari engine is unreachable
    assert.doesNotMatch(JSON.stringify(body), /MODEL NOT TRAINED/i);
    if (res.status === 503) {
      assert.equal(body.status, 'RISK_ENGINE_UNAVAILABLE');
      assert.match(body.error, /unreachable/i);
    }
  } finally {
    try {
      await fetch(`${backendUrl}/api/__test__/shutdown`, { method: 'POST' });
    } catch {
      // ignore if already stopped
    }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        resolve();
      }, 4000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    for (const sfx of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(dbPath + sfx);
      } catch {
        // ignore
      }
    }
  }
});

test('GET /api/environment/prediction forwards validated features to Risk Engine and preserves honest LOEO + chronological metrics', async () => {
  const captured = { predict: null, scenarios: null };
  const mockEngine = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/risk/metadata' && req.method === 'GET') {
        res.end(JSON.stringify({
          model_name: 'logistic_regression',
          model_display_name: 'Regularised logistic regression',
          training_period: '2019-01-01 to 2024-12-31',
          training_rows: 2136,
          positive_days: 20,
          event_count: 4,
          alert_threshold: 0.5,
          validation: {
            loeo_hit_rate: 0.8,
            loeo_false_positive_rate: 0.0296,
            loeo_events_detected: '4/4',
            chronological_hit_rate: 0.25,
            chronological_false_positive_rate: 0.0407,
            chronological_roc_auc: 0.9541,
          },
          target_note: 'Measured LOEO and chronological results shown honestly.',
          disclaimer: 'Research model, not an official flood warning.',
        }));
        return;
      }
      if (req.url === '/api/risk/predict' && req.method === 'POST') {
        captured.predict = JSON.parse(raw);
        res.end(JSON.stringify({
          risk_level: 'Low',
          flood_probability: 0.0123,
          probability_percent: 1.2,
          confidence_percent: 98.8,
          alert_threshold: 0.5,
          top_factors: [
            { feature: 'river_discharge_m3s', label: 'Godavari river discharge', value: 450, unit: 'm3/s', contribution: -0.05, direction: 'lowers', description: 'Daily discharge' },
            { feature: 'rain_7d_mm', label: 'Rainfall, last 7 days', value: 0, unit: 'mm', contribution: -0.02, direction: 'lowers', description: '7d rainfall' },
            { feature: 'soil_moisture_7_28', label: 'Soil moisture, 7-28 cm', value: 0.2, unit: 'm3/m3', contribution: -0.01, direction: 'lowers', description: 'Root zone' },
          ],
          model_name: 'Regularised logistic regression',
          disclaimer: 'Research model, not an official flood warning.',
        }));
        return;
      }
      if (req.url === '/api/risk/scenarios' && req.method === 'POST') {
        captured.scenarios = JSON.parse(raw);
        res.end(JSON.stringify({
          scenario_type: 'simulated_scenario',
          warning: 'Simulated scenarios only.',
          rainfall_percentiles_mm: { p50: 4.5, p90: 74.1, p99: 193.03 },
          scenarios: [
            { id: 'moderate_rain', name: 'Moderate rainfall', percentile: 50, rain_7d_mm: 4.5, risk_level: 'Low', flood_probability: 0.01, probability_percent: 1.0, confidence_percent: 99.0, top_factors: [] },
            { id: 'heavy_rain', name: 'Heavy rainfall', percentile: 90, rain_7d_mm: 74.1, risk_level: 'Low', flood_probability: 0.05, probability_percent: 5.0, confidence_percent: 95.0, top_factors: [] },
            { id: 'extreme_rain', name: 'Extreme rainfall', percentile: 99, rain_7d_mm: 193.03, risk_level: 'Moderate', flood_probability: 0.55, probability_percent: 55.0, confidence_percent: 55.0, top_factors: [] },
          ],
        }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  });

  await new Promise((resolve) => mockEngine.listen(0, '127.0.0.1', resolve));
  const enginePort = mockEngine.address().port;
  const port = await getFreePort();
  const dbPath = path.join(os.tmpdir(), `enviroshield-livepred-ok-${process.pid}-${Date.now()}.db`);
  const backendUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: backendDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      ENVIROSHIELD_TEST_SHUTDOWN: '1',
      PORT: String(port),
      SQLITE_DB_PATH: dbPath,
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      SUPABASE_SECRET_KEY: '',
      SUPABASE_ANON_KEY: '',
      SUPABASE_PUBLISHABLE_KEY: '',
      RISK_ENGINE_URL: `http://127.0.0.1:${enginePort}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth(backendUrl);
    const res = await fetch(`${backendUrl}/api/environment/prediction?include_scenarios=true`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.prediction_engine, 'east-godavari-risk-engine');
    assert.equal(body.river_water_level_m, null);
    assert.equal(body.river_level_status, 'UNAVAILABLE');
    if (body.status === 'OK' || body.status === 'STALE_INPUTS') {
      assert.equal(body.model_available, true);
      assert.equal(body.prediction.top_factors.length, 3);
      assert.equal(body.scenarios.scenarios.length, 3);
      assert.equal(body.validation.loeo_hit_rate, 0.8);
      assert.equal(body.validation.chronological_hit_rate, 0.25);
      // Verify exact 9 features reached the Risk Engine
      assert.equal(Object.keys(captured.predict.features).length, 9);
      assert.ok('river_discharge_m3s' in captured.predict.features);
      assert.ok('river_discharge_change_3d_m3s' in captured.predict.features);
      assert.ok('precipitation_mm' in captured.predict.features);
      assert.ok(!('river_water_level_m' in captured.predict.features));
    } else {
      // Upstream Open-Meteo/GloFAS may be unavailable in isolated CI
      assert.equal(body.status, 'MISSING_INPUTS');
      assert.equal(body.prediction, null);
    }
  } finally {
    try {
      await fetch(`${backendUrl}/api/__test__/shutdown`, { method: 'POST' });
    } catch {
      // ignore if already stopped
    }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        resolve();
      }, 4000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    mockEngine.close();
    for (const sfx of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(dbPath + sfx);
      } catch {
        // ignore
      }
    }
  }
});

/**
 * Simulates @supabase/supabase-js v2 PostgREST query builder:
 * a PromiseLike with .then() ONLY (NO .catch() method!), catching the exact
 * TypeError that previously marked fresh weather as STALE.
 */
function makePostgrestThenable(result) {
  return {
    then(onFulfilled, onRejected) {
      return Promise.resolve(result).then(onFulfilled, onRejected);
    },
  };
}

function makeMockFetch({ failWeather = false, failEq = false } = {}) {
  return async (url) => {
    const s = String(url);
    if (s.includes('earthquake.usgs.gov')) {
      if (failEq) throw new Error('USGS down');
      return {
        ok: true,
        json: async () => ({
          features: [
            {
              id: 'eq-test-1',
              properties: { mag: 3.1, time: Date.now() - 5000, place: 'Near Kakinada', url: 'https://usgs.gov/1' },
              geometry: { coordinates: [82.2, 17.0, 10] },
            },
          ],
        }),
      };
    }
    if (s.includes('flood-api.open-meteo.com')) {
      return { ok: true, json: async () => makeSampleRiverJson('2026-12-19') };
    }
    if (failWeather) {
      throw new Error('Open-Meteo timeout');
    }
    return { ok: true, json: async () => makeSampleWeatherJson('2026-12-19') };
  };
}

test('Successful weather fetch + successful Supabase upsert (PromiseLike without .catch) returns LIVE + SAVED', async () => {
  const mockSupabase = {
    from() {
      return {
        upsert() {
          return makePostgrestThenable({ data: [{ id: 1 }], error: null });
        },
      };
    },
  };
  const svc = createEnvDataService({ fetchImpl: makeMockFetch(), supabase: mockSupabase });
  const wx = await svc.getWeather({ forceRefresh: true });
  assert.equal(wx.fetch_status, 'LIVE');
  assert.equal(wx.data_status, 'LIVE');
  assert.equal(wx.persistence_status, 'SAVED');
  assert.equal(wx.persistence_error, null);
  assert.equal(wx.temperature_c, 30.2);

  const eq = await svc.getEarthquakes({ forceRefresh: true });
  assert.equal(eq.fetch_status, 'LIVE');
  assert.equal(eq.data_status, 'LIVE');
  assert.equal(eq.persistence_status, 'SAVED');
});

test('Successful weather fetch + failed Supabase upsert (PGRST205 / missing table) keeps weather LIVE and marks persistence FAILED', async () => {
  const mockSupabase = {
    from(table) {
      return {
        upsert() {
          return makePostgrestThenable({
            data: null,
            error: {
              code: 'PGRST205',
              message: `Could not find the table 'public.${table}' in the schema cache`,
            },
          });
        },
      };
    },
  };
  const svc = createEnvDataService({ fetchImpl: makeMockFetch(), supabase: mockSupabase });
  const snap = await svc.getRegionalSnapshot({ forceRefresh: true });

  assert.equal(snap.overall_status, 'LIVE');
  assert.equal(snap.sources.weather, 'LIVE');
  assert.equal(snap.weather.fetch_status, 'LIVE');
  assert.equal(snap.weather.data_status, 'LIVE');
  assert.equal(snap.weather.persistence_status, 'FAILED');
  assert.match(snap.weather.persistence_error, /PGRST205/);
  assert.equal(snap.weather.temperature_c, 30.2);
  assert.equal(snap.weather.error, undefined);

  assert.equal(snap.river.forecast.fetch_status, 'LIVE');
  assert.equal(snap.river.forecast.data_status, 'LIVE');
  assert.equal(snap.river.forecast.river_water_level_m, null);
  assert.equal(snap.river.forecast.persistence_status, 'NOT_CONFIGURED');

  assert.equal(snap.earthquakes.fetch_status, 'LIVE');
  assert.equal(snap.earthquakes.data_status, 'LIVE');
  assert.equal(snap.earthquakes.persistence_status, 'FAILED');
  assert.match(snap.earthquakes.persistence_error, /PGRST205/);

  assert.equal(snap.persistence.weather, 'FAILED');
  assert.equal(snap.persistence.earthquakes, 'FAILED');
});

test('Thrown error inside Supabase upsert never invalidates LIVE weather or crashes backend', async () => {
  const mockSupabase = {
    from() {
      return {
        upsert() {
          throw new Error('Network unreachable');
        },
      };
    },
  };
  const svc = createEnvDataService({ fetchImpl: makeMockFetch(), supabase: mockSupabase });
  const wx = await svc.getWeather({ forceRefresh: true });
  assert.equal(wx.fetch_status, 'LIVE');
  assert.equal(wx.data_status, 'LIVE');
  assert.equal(wx.persistence_status, 'FAILED');
  assert.match(wx.persistence_error, /Network unreachable/);
});

test('Failed weather fetch returns UNAVAILABLE fetch_status and NOT_CONFIGURED persistence_status', async () => {
  const svc = createEnvDataService({ fetchImpl: makeMockFetch({ failWeather: true }) });
  const wx = await svc.getWeather({ forceRefresh: true });
  assert.equal(wx.fetch_status, 'UNAVAILABLE');
  assert.equal(wx.data_status, 'UNAVAILABLE');
  assert.equal(wx.persistence_status, 'NOT_CONFIGURED');
  assert.match(wx.error, /Open-Meteo timeout/);
});
