/**
 * NFR-3 Main-flow integration test (one command: npm run test:integration).
 *
 * Exercises the real EnviroShield flow with deterministic mocked external feeds:
 *   mocked Open-Meteo weather + GloFAS discharge + USGS earthquakes
 *     -> backend data validation, normalization and provenance
 *     -> real East Godavari Risk Engine (Python FastAPI + trained logistic regression artifact)
 *     -> flood risk classification, top 3 factors and 3 rainfall scenarios
 *     -> synthetic flood telemetry threshold evaluation
 *     -> location/zone recipient matching
 *     -> English / Telugu alert localization (structured alert_code + alert_params)
 *     -> alert delivery evidence + 30-day alert history pagination
 *     -> R4 authentication / privacy regression checks.
 *
 * External services are replaced by a local HTTP fixture server so the test is
 * deterministic and makes no external API calls. The model artifact is real.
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
const { pathToFileURL } = require('node:url');
const sqlite3 = require('sqlite3');

const backendDir = path.resolve(__dirname, '..');
const projectRoot = path.resolve(backendDir, '..');
const riskEngineDir = path.join(projectRoot, 'risk-engine');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function todayInIndia() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function isoDatesAround(today, before, after) {
  const base = new Date(`${today}T00:00:00Z`);
  const dates = [];
  for (let offset = -before; offset <= after; offset += 1) {
    const d = new Date(base.getTime() + offset * 86400 * 1000);
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

function weatherFixture(today) {
  const dates = isoDatesAround(today, 7, 1); // 9 days, index 7 = today
  return {
    latitude: 16.97,
    longitude: 81.74,
    current: {
      time: `${today}T12:00`,
      temperature_2m: 30.2,
      relative_humidity_2m: 81,
      precipitation: 10.0,
      weather_code: 61,
    },
    hourly: {
      time: [`${today}T12:00`],
      precipitation: [10.0],
      soil_moisture_0_to_7cm: [0.34],
    },
    daily: {
      time: dates,
      precipitation_sum: [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 10.0, 2.0],
      temperature_2m_mean: [27.0, 27.5, 28.0, 28.1, 28.2, 28.3, 28.4, 29.5, 29.0],
      relative_humidity_2m_mean: [70, 71, 72, 74, 75, 76, 78, 82, 80],
      soil_moisture_0_to_7cm_mean: [0.22, 0.23, 0.24, 0.25, 0.26, 0.27, 0.28, 0.34, 0.30],
      soil_moisture_7_to_28cm_mean: [0.21, 0.22, 0.22, 0.23, 0.24, 0.25, 0.26, 0.31, 0.29],
    },
  };
}

function riverFixture(today) {
  const dates = isoDatesAround(today, 7, 1);
  return {
    latitude: 16.975,
    longitude: 81.725,
    daily: {
      time: dates,
      river_discharge: [400, 410, 420, 430, 450, 480, 520, 600, 640],
    },
  };
}

function earthquakeFixture() {
  return {
    type: 'FeatureCollection',
    features: [
      {
        id: 'eq-flow-test-1',
        properties: {
          mag: 4.2,
          time: Date.now() - 60_000,
          place: 'Near Kakinada (TEST FIXTURE)',
          url: 'https://example.test/eq-flow-test-1',
        },
        geometry: { coordinates: [82.2, 17.0, 10] },
      },
    ],
  };
}

function startMockUpstream(today) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/v1/forecast') {
      res.end(JSON.stringify(weatherFixture(today)));
      return;
    }
    if (url.pathname === '/v1/flood') {
      res.end(JSON.stringify(riverFixture(today)));
      return;
    }
    if (url.pathname === '/fdsnws/event/1/query') {
      res.end(JSON.stringify(earthquakeFixture()));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'mock route not found' }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function riskEnginePython() {
  const envPython = process.env.RISK_ENGINE_PYTHON;
  if (envPython && fs.existsSync(envPython)) return envPython;
  const win = path.join(riskEngineDir, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(win)) return win;
  const nix = path.join(riskEngineDir, '.venv', 'bin', 'python');
  if (fs.existsSync(nix)) return nix;
  return 'python';
}

async function waitForHealth(url, label, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`${label} did not become healthy at ${url}`);
}

function startRiskEngine(port) {
  const child = spawn(
    riskEnginePython(),
    ['-m', 'uvicorn', 'risk_engine.api:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'warning'],
    {
      cwd: riskEngineDir,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk.toString()));
  child.stderr.on('data', (chunk) => (output += chunk.toString()));
  child.getOutput = () => output;
  return child;
}

function startBackend(port, dbPath, upstreamPort, riskPort, extraEnv = {}) {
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
      RISK_ENGINE_URL: `http://127.0.0.1:${riskPort}`,
      ENVIROSHIELD_WEATHER_URL: `http://127.0.0.1:${upstreamPort}/v1/forecast`,
      ENVIROSHIELD_RIVER_URL: `http://127.0.0.1:${upstreamPort}/v1/flood`,
      ENVIROSHIELD_USGS_URL: `http://127.0.0.1:${upstreamPort}/fdsnws/event/1/query`,
      RATE_LIMIT_GENERAL_MAX: '10000',
      RATE_LIMIT_TELEMETRY_MAX: '10000',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk.toString()));
  child.stderr.on('data', (chunk) => (output += chunk.toString()));
  child.getOutput = () => output;
  return child;
}

async function stopBackend(child, baseUrl) {
  if (!child) return;
  try {
    await fetch(`${baseUrl}/api/__test__/shutdown`, { method: 'POST' });
  } catch {
    // already stopped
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
}

async function api(baseUrl, pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, body: json, text };
}

function seedOldAlert(dbPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath);
    const issued = new Date(Date.now() - 45 * 86400 * 1000).toISOString();
    db.run(
      `INSERT INTO flood_alerts
       (station_id, risk_level, severity, title, message, dedup_key, active, alert_code, alert_params, hazard_type, issued_at)
       VALUES (?, 'HIGH', 'warning', 'Old expired TEST alert', 'TEST fixture >30 days old', ?, 1, 'flood.high', '{}', 'flood', ?)`,
      ['FLOW-OLD-01', `flow-old-${Date.now()}`, issued],
      (err) => {
        db.close();
        if (err) reject(err);
        else resolve(issued);
      },
    );
  });
}

let upstream;
let riskChild;
let backendChild;
let backendUrl;
let dbPath;
let riskPort;
let today;
let createdTraceId;

test.before(async () => {
  today = todayInIndia();
  upstream = await startMockUpstream(today);
  riskPort = await getFreePort();
  riskChild = startRiskEngine(riskPort);
  await waitForHealth(`http://127.0.0.1:${riskPort}`, `Risk Engine${riskChild.getOutput() ? `\n${riskChild.getOutput()}` : ''}`);
  const port = await getFreePort();
  dbPath = path.join(os.tmpdir(), `enviroshield-mainflow-${process.pid}-${Date.now()}.db`);
  backendUrl = `http://127.0.0.1:${port}`;
  backendChild = startBackend(port, dbPath, upstream.port, riskPort);
  await waitForHealth(backendUrl, 'Backend');
});

test.after(async () => {
  await stopBackend(backendChild, backendUrl);
  if (riskChild) {
    riskChild.kill();
    await new Promise((resolve) => riskChild.once('exit', resolve));
  }
  if (upstream) await new Promise((resolve) => upstream.server.close(resolve));
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${dbPath}${suffix}`);
    } catch {
      // ignore
    }
  }
});

test('1. external feeds keep source types, units and provenance; CWC water level is never fabricated', async () => {
  const res = await api(backendUrl, '/api/environment/fusion?refresh=true');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.overall_status, 'LIVE');
  assert.equal(res.body.sources.weather, 'LIVE');
  assert.equal(res.body.sources.river_forecast, 'LIVE');
  assert.equal(res.body.sources.earthquakes, 'LIVE');

  assert.equal(res.body.weather.source, 'open-meteo');
  assert.equal(res.body.weather.rainfall_intensity_mm_h, 10);
  assert.equal(res.body.weather.rainfall_24h_mm, 10);
  assert.equal(res.body.weather.condition_label, 'Slight rain');

  assert.equal(res.body.river.forecast.source, 'open-meteo-glofas');
  assert.equal(res.body.river.forecast.river_discharge_m3_s, 600);
  assert.equal(res.body.river.forecast.river_discharge_change_3d_m3s, 150);
  // GloFAS discharge is never converted to river water level.
  assert.equal(res.body.river.forecast.river_water_level_m, null);
  assert.equal(res.body.river.forecast.measurement_date, today);
  assert.match(res.body.river.provenance_note, /No verified live CWC/);

  assert.equal(res.body.earthquakes.source, 'usgs');
  assert.equal(res.body.earthquakes.data_status, 'LIVE');
  assert.equal(res.body.earthquakes.events[0].source, 'usgs');
  assert.equal(res.body.earthquakes.events[0].magnitude, 4.2);
  // Flood station state stays separate from external feeds and is marked SIMULATED.
  assert.equal(res.body.river.station.data_status, 'SIMULATED');
});

test('2. East Godavari Risk Engine is the primary trained model with 3 factors, 3 scenarios and honest validation', async () => {
  const res = await api(backendUrl, `/api/environment/prediction?date=${today}&include_scenarios=true`);
  assert.equal(res.status, 200, res.text);
  const body = res.body;
  assert.equal(body.prediction_engine, 'east-godavari-risk-engine');
  assert.equal(body.status, 'OK');
  assert.equal(body.model_available, true);
  assert.equal(body.river_water_level_m, null);
  assert.equal(body.river_level_status, 'UNAVAILABLE');
  assert.match(body.river_level_note, /never converted into water level/);

  assert.equal(body.prediction.prediction_type, 'model_prediction');
  assert.ok(Number.isFinite(body.prediction.flood_probability));
  assert.ok(['Low', 'Moderate', 'High', 'Critical'].includes(body.prediction.risk_level));
  assert.equal(body.prediction.top_factors.length, 3);

  assert.equal(body.scenarios.scenarios.length, 3);
  assert.deepEqual(
    body.scenarios.scenarios.map((s) => s.id),
    ['moderate_rain', 'heavy_rain', 'extreme_rain'],
  );

  // Exact 9 trained feature schema reached the model.
  assert.deepEqual(Object.keys(body.inputs).sort(), [
    'precipitation_mm',
    'rain_3d_mm',
    'rain_7d_mm',
    'relative_humidity_mean_pct',
    'river_discharge_change_3d_m3s',
    'river_discharge_m3s',
    'soil_moisture_0_7',
    'soil_moisture_7_28',
    'temperature_mean_c',
  ]);
  assert.equal(body.inputs.river_discharge_m3s, 600);
  assert.equal(body.inputs.river_discharge_change_3d_m3s, 150);
  assert.equal(body.units.river_discharge_m3s, 'm3/s');
  assert.ok(!('river_water_level_m' in body.inputs));

  // Honest validation metrics are preserved, not changed to pass a target.
  assert.equal(body.validation.loeo_hit_rate, 0.95);
  assert.equal(body.validation.chronological_hit_rate, 1.0);
  assert.equal(body.validation.target_hit_rate, 0.7);

  // The legacy Kakinada endpoint is NOT the primary model.
  const legacy = await api(backendUrl, '/api/flood/predictions?station_id=ENVIRO-001');
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.available, false);
  assert.equal(legacy.body.model.status, 'not_trained');
});

test('3. risk-engine proxy metadata and history are reachable through the backend', async () => {
  const meta = await api(backendUrl, '/api/risk/metadata');
  assert.equal(meta.status, 200, meta.text);
  assert.ok(meta.body.model_name);
  assert.equal(meta.body.validation.loeo_hit_rate, 0.95);

  const history = await api(backendUrl, '/api/risk/history?limit=5');
  assert.equal(history.status, 200);
  assert.equal(history.body.data_kind, 'prediction_audit_log');
});

test('4. synthetic high flood triggers an alert, location matching targets only nearby recipients, EN/TE localization works', async () => {
  const triggeredAt = new Date().toISOString();
  const ingest = await api(backendUrl, '/api/telemetry', {
    method: 'POST',
    body: {
      station_id: 'FLOW-TEST-01',
      station_name: 'Main flow integration test station (SIMULATED)',
      mode: 'TEST',
      rainfall_intensity_mm_h: 62.5,
      rainfall_24h_mm: 140,
      rainfall_72h_mm: 240,
      river_water_level_m: 6.4,
      water_level_rise_rate_m_h: 0.4,
      river_discharge_m3_s: 4200,
      soil_moisture_pct: 88,
      reservoir_level_m: 15.8,
      latitude: 16.9891,
      longitude: 82.2475,
      sensor_timestamp: triggeredAt,
      source: 'integration-test-synthetic',
      simulation: true,
    },
  });
  assert.equal(ingest.status, 200, ingest.text);
  assert.equal(ingest.body.success, true);
  assert.equal(ingest.body.station.risk_level, 'HIGH');
  const alert = ingest.body.alert;
  assert.ok(alert);
  assert.equal(alert.status, 'created');
  assert.equal(alert.deduped, false);
  assert.equal(alert.risk_level, 'HIGH');
  assert.equal(alert.severity, 'warning');
  assert.equal(alert.alert_code, 'flood.high');
  assert.ok(alert.trace_id);
  createdTraceId = alert.trace_id;

  // Nearby recipient receives it within the zone.
  const near = await api(backendUrl, '/api/alerts/match-location', {
    method: 'POST',
    body: { lat: 16.99, lng: 82.25, language: 'te' },
  });
  assert.equal(near.status, 200, near.text);
  assert.equal(near.body.location_permission, 'granted');
  assert.equal(near.body.language, 'te');
  const matched = near.body.alerts.find((a) => a.trace_id === createdTraceId);
  assert.ok(matched, 'nearby recipient must receive the matching alert');
  assert.equal(matched.alert_code, 'flood.high');
  assert.equal(matched.alert_params.station_id, 'FLOW-TEST-01');
  assert.equal(matched.alert_params.river_water_level_m, 6.4);
  assert.equal(matched.match_reason, 'inside_zone');
  assert.ok(matched.latency_ms >= 0);
  assert.equal(matched.trace_id, createdTraceId);

  // Far recipient (Hyderabad) must not receive the East Godavari alert.
  const far = await api(backendUrl, '/api/alerts/match-location', {
    method: 'POST',
    body: { lat: 17.385, lng: 78.4867, language: 'en' },
  });
  assert.equal(far.status, 200);
  assert.equal((far.body.alerts || []).some((a) => a.trace_id === createdTraceId), false);
  assert.ok(far.body.excluded_count >= 1);

  // Unawarded/missing permission gets summary only, without raw coordinates.
  const noLocation = await api(backendUrl, '/api/alerts/match-location', {
    method: 'POST',
    body: { language: 'en' },
  });
  assert.equal(noLocation.status, 200);
  assert.equal(noLocation.body.location_permission, 'ungranted');
  assert.equal(noLocation.body.alerts.some((a) => a.trace_id === createdTraceId), true);
  const serialized = JSON.stringify(near.body.alerts);
  assert.ok(!serialized.includes('"lat"'));
  assert.ok(!serialized.includes('"lng"'));

  // Invalid input validation.
  const invalid = await api(backendUrl, '/api/alerts/match-location', {
    method: 'POST',
    body: { lat: 16.99, lng: 999 },
  });
  assert.equal(invalid.status, 400);
  const half = await api(backendUrl, '/api/alerts/match-location', {
    method: 'POST',
    body: { lat: 16.99 },
  });
  assert.equal(half.status, 400);

  // English and Telugu alert localization from the structured alert fields.
  const { localizeAlertRecord } = await import(
    pathToFileURL(path.join(projectRoot, 'frontend', 'src', 'lib', 'alert-localization.ts')).href
  );
  const { translate } = await import(
    pathToFileURL(path.join(projectRoot, 'frontend', 'src', 'lib', 'i18n-core.ts')).href
  );
  const localizable = {
    alert_code: matched.alert_code,
    alert_params: matched.alert_params,
    risk_level: matched.risk_level,
    title: matched.title,
    message: matched.message,
    severity: matched.severity,
    station_id: matched.station_id,
  };
  const en = localizeAlertRecord(localizable, (key, params) => translate('en', key, params));
  const te = localizeAlertRecord(localizable, (key, params) => translate('te', key, params));
  assert.match(en.title, /High Flood Risk/);
  assert.ok(te.title.length > 0 && te.title !== en.title, 'Telugu alert must be translated, not English fallback');
  assert.match(te.title, /[\u0C00-\u0C7F]/);
});

test('5. duplicate trigger is deduplicated, 30-day alert history filters and paginates, old alerts expire', async () => {
  const duplicate = await api(backendUrl, '/api/telemetry', {
    method: 'POST',
    body: {
      station_id: 'FLOW-TEST-01',
      station_name: 'Main flow integration test station (SIMULATED)',
      mode: 'TEST',
      rainfall_intensity_mm_h: 62.5,
      river_water_level_m: 6.5,
      soil_moisture_pct: 88,
      reservoir_level_m: 15.8,
      sensor_timestamp: new Date().toISOString(),
      source: 'integration-test-synthetic',
      simulation: true,
    },
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.alert.deduped, true);
  assert.equal(duplicate.body.alert.trace_id, createdTraceId);

  const oldIssued = await seedOldAlert(dbPath);

  const within30 = await api(backendUrl, '/api/flood/alerts?station_id=FLOW-TEST-01&days=30&paginated=true&limit=1');
  assert.equal(within30.status, 200);
  assert.equal(within30.body.pagination.total, 1);
  assert.equal(within30.body.items[0].trace_id, createdTraceId);
  assert.equal(within30.body.pagination.totalPages, 1);
  assert.equal(within30.body.pagination.hasMore, false);

  const excludedOld = await api(backendUrl, '/api/flood/alerts?station_id=FLOW-OLD-01&days=30');
  assert.equal(excludedOld.status, 200);
  assert.equal(excludedOld.body.length, 0);

  const includedOld = await api(backendUrl, '/api/flood/alerts?station_id=FLOW-OLD-01&days=60');
  assert.equal(includedOld.status, 200);
  assert.equal(includedOld.body.length, 1);
  assert.equal(includedOld.body[0].issued_at, oldIssued);

  const pageErrors = await api(backendUrl, '/api/flood/alerts?days=0');
  assert.equal(pageErrors.status, 400);
  const limitErrors = await api(backendUrl, '/api/flood/alerts?limit=9999');
  assert.equal(limitErrors.status, 400);
});

test('6. R4 authorization and privacy controls remain enforced on protected actions', async () => {
  const adminRoute = await api(backendUrl, '/api/admin/users');
  assert.equal(adminRoute.status, 401);
  assert.equal(adminRoute.body.code, 'UNAUTHENTICATED');

  const runPrediction = await api(backendUrl, '/api/flood/predictions/run', {
    method: 'POST',
    body: { station_id: 'FLOW-TEST-01' },
  });
  assert.equal(runPrediction.status, 401);

  const me = await api(backendUrl, '/api/me');
  assert.equal(me.status, 401);

  const badToken = await api(backendUrl, '/api/me', {
    method: 'POST',
    body: {},
  });
  assert.equal(badToken.status, 404);
});

test('7. Risk Engine unavailable returns honest RISK_ENGINE_UNAVAILABLE, never a fabricated prediction', async () => {
  const port = await getFreePort();
  const offlineDb = path.join(os.tmpdir(), `enviroshield-mainflow-offline-${process.pid}-${Date.now()}.db`);
  const offlineUrl = `http://127.0.0.1:${port}`;
  const offlineChild = startBackend(port, offlineDb, upstream.port, 1);
  try {
    await waitForHealth(offlineUrl, 'Offline-risk-engine backend');
    const res = await api(offlineUrl, `/api/environment/prediction?date=${today}`);
    assert.equal(res.status, 503, res.text);
    assert.equal(res.body.status, 'RISK_ENGINE_UNAVAILABLE');
    assert.equal(res.body.model_available, false);
    assert.equal(res.body.prediction, null);
    assert.equal(res.body.scenarios, null);
    assert.equal(res.body.river_water_level_m, null);
    assert.doesNotMatch(JSON.stringify(res.body), /MODEL NOT TRAINED/i);
  } finally {
    await stopBackend(offlineChild, offlineUrl);
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${offlineDb}${suffix}`);
      } catch {
        // ignore
      }
    }
  }
});
