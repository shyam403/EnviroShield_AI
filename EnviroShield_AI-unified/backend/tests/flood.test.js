/**
 * Flood-only backend tests: contract validation, telemetry ingestion,
 * prediction unavailability (honest not_trained model), threshold alerts and
 * alert deduplication. Runs the real server against a temporary SQLite store
 * with Supabase disabled; no network or production data is used.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const backendDir = path.resolve(__dirname, '..');
let child;
let backendUrl;
let dbPath;
let childOutput = '';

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

function waitForHealth(url, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(`${url}/api/health`);
        if (res.status === 200) return resolve();
      } catch {
        // server not ready yet
      }
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`Backend did not start. Output:\n${childOutput}`));
      }
      setTimeout(attempt, 150);
    };
    attempt();
  });
}

async function api(pathname, { method = 'GET', body } = {}) {
  const headers = {};
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${backendUrl}${pathname}`, { method, headers, body: payload });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, body: json, text };
}

function validReading(overrides = {}) {
  return {
    station_id: 'ENVIRO-001',
    station_name: 'Godavari Basin river gauge (simulated)',
    mode: 'AUTO',
    rainfall_intensity_mm_h: 42.5,
    rainfall_24h_mm: 120.4,
    rainfall_72h_mm: 210.8,
    river_water_level_m: 4.9,
    water_level_rise_rate_m_h: 0.35,
    river_discharge_m3_s: 1800,
    soil_moisture_pct: 78,
    reservoir_level_m: 14.2,
    reservoir_inflow_m3_s: 320,
    reservoir_outflow_m3_s: 280,
    latitude: 16.9891,
    longitude: 82.2475,
    sensor_timestamp: new Date().toISOString(),
    source: 'renode',
    simulation: true,
    provenance: {
      rainfall_intensity_mm_h: 'simulated_direct_sensor',
      river_water_level_m: 'simulated_direct_sensor',
      soil_moisture_pct: 'simulated_direct_sensor',
      reservoir_level_m: 'simulated_direct_sensor',
      rainfall_24h_mm: 'derived',
      rainfall_72h_mm: 'derived',
      water_level_rise_rate_m_h: 'derived',
    },
    ...overrides,
  };
}

test.before(async () => {
  const backendPort = await getFreePort();
  dbPath = path.join(os.tmpdir(), `enviroshield-flood-test-${process.pid}-${Date.now()}.db`);
  backendUrl = `http://127.0.0.1:${backendPort}`;

  child = spawn(process.execPath, ['server.js'], {
    cwd: backendDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      ENVIROSHIELD_TEST_SHUTDOWN: '1',
      PORT: String(backendPort),
      SQLITE_DB_PATH: dbPath,
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      SUPABASE_SECRET_KEY: '',
      SUPABASE_ANON_KEY: '',
      SUPABASE_PUBLISHABLE_KEY: '',
      CORS_ORIGINS: 'http://localhost:8080',
      RATE_LIMIT_GENERAL_MAX: '1000',
      RATE_LIMIT_TELEMETRY_MAX: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    childOutput += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    childOutput += chunk.toString();
  });

  await waitForHealth(backendUrl);
});

test.after(async () => {
  if (child) {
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
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(dbPath + suffix);
    } catch {
      // ignore missing files
    }
  }
});

test('1. health endpoint reports flood service and honest model status', async () => {
  const res = await api('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.module, 'flood-only');
  assert.equal(res.body.aiModel.status, 'not_trained');
  assert.equal(res.body.aiModel.trained, false);
});

test('2. valid flood telemetry is accepted and stored', async () => {
  const res = await api('/api/telemetry', { method: 'POST', body: validReading() });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.success, true);
  assert.equal(res.body.station.risk_level, 'MODERATE');

  const latest = await api('/api/telemetry/latest?station_id=ENVIRO-001');
  assert.equal(latest.status, 200);
  assert.equal(latest.body.station_id, 'ENVIRO-001');
  assert.equal(latest.body.river_water_level_m, 4.9);
});

test('3. invalid units/ranges/timestamps are rejected with 400', async () => {
  const badLevel = await api('/api/telemetry', {
    method: 'POST',
    body: validReading({ river_water_level_m: 999 }),
  });
  assert.equal(badLevel.status, 400);
  assert.match(badLevel.body.error, /river_water_level_m/);

  const badRain = await api('/api/telemetry', {
    method: 'POST',
    body: validReading({ rainfall_intensity_mm_h: -1 }),
  });
  assert.equal(badRain.status, 400);

  const badTime = await api('/api/telemetry', {
    method: 'POST',
    body: validReading({ sensor_timestamp: 'not-a-date' }),
  });
  assert.equal(badTime.status, 400);

  const missing = await api('/api/telemetry', {
    method: 'POST',
    body: validReading({ soil_moisture_pct: undefined }),
  });
  assert.equal(missing.status, 400);
});

test('4. obsolete pollution and earthquake fields are rejected', async () => {
  const res = await api('/api/telemetry', {
    method: 'POST',
    body: validReading({ earthquake_level: 4 }),
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /Obsolete/);

  const legacy = await api('/api/telemetry', {
    method: 'POST',
    body: { device_id: 'ENVIRO-001', water_distance_cm: 120 },
  });
  assert.equal(legacy.status, 400);
});

test('5. prediction API returns structured unavailable response, no fake probability', async () => {
  const res = await api('/api/flood/predictions?station_id=ENVIRO-001');
  assert.equal(res.status, 200);
  assert.equal(res.body.available, false);
  assert.equal(res.body.model.status, 'not_trained');
  assert.deepEqual(
    res.body.predictions.map((p) => p.horizon_hours),
    [6, 12, 24, 48],
  );
  for (const prediction of res.body.predictions) {
    assert.equal(prediction.flood_probability_pct, null);
    assert.equal(prediction.warning_status, 'UNAVAILABLE');
  }

  const badHorizon = await api('/api/flood/predictions?horizon=7');
  assert.equal(badHorizon.status, 400);
});

test('6. threshold alerts are generated and deduplicated per station/risk/hour', async () => {
  const high = validReading({
    river_water_level_m: 6.4,
    sensor_timestamp: new Date().toISOString(),
  });
  const first = await api('/api/telemetry', { method: 'POST', body: high });
  assert.equal(first.status, 200);
  assert.equal(first.body.station.risk_level, 'HIGH');

  const second = await api('/api/telemetry', {
    method: 'POST',
    body: validReading({ river_water_level_m: 6.8 }),
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.station.risk_level, 'HIGH');

  const alerts = await api('/api/flood/alerts');
  assert.equal(alerts.status, 200);
  const highAlerts = alerts.body.filter(
    (a) => a.station_id === 'ENVIRO-001' && a.risk_level === 'HIGH',
  );
  assert.equal(highAlerts.length, 1, 'duplicate HIGH alert must be suppressed');
  assert.ok(highAlerts[0].trigger_telemetry_id, 'alert must be traceable to telemetry');
  assert.match(highAlerts[0].message, /Configurable local thresholds/);
  assert.equal(highAlerts[0].active, 1);
});

test('7. critical reading creates a critical alert', async () => {
  const res = await api('/api/telemetry', {
    method: 'POST',
    body: validReading({ river_water_level_m: 8.7 }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.station.risk_level, 'CRITICAL');

  const alerts = await api('/api/flood/alerts');
  const critical = alerts.body.filter((a) => a.risk_level === 'CRITICAL');
  assert.ok(critical.length >= 1);
  assert.equal(critical[0].severity, 'severe');
});

test('8. low river level does not create a moderate/high/critical alert', async () => {
  const alerts = await api('/api/flood/alerts?station_id=ENVIRO-LOW');
  assert.equal(alerts.status, 200);
  const before = (await api('/api/flood/alerts')).body.length;
  const res = await api('/api/telemetry', {
    method: 'POST',
    body: validReading({ station_id: 'ENVIRO-LOW', river_water_level_m: 2.1 }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.station.risk_level, 'NORMAL');
  const after = (await api('/api/flood/alerts')).body.length;
  assert.equal(after, before);
});

test('9. admin-only prediction run rejects anonymous callers', async () => {
  const res = await api('/api/flood/predictions/run', {
    method: 'POST',
    body: { station_id: 'ENVIRO-001' },
  });
  assert.equal(res.status, 401);
});
