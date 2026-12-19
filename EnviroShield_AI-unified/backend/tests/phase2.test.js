/**
 * Phase-2 R1 + R2 backend acceptance tests:
 *  - R1.1 data fusion & fault isolation (weather + river + USGS earthquake)
 *  - R1.2 location-targeted alert matching (nearby vs distant vs ungranted) + <60s SLA + privacy
 *  - R1.3 structured i18n alert_code & alert_params emission
 *  - R1.4 30-day alert history pagination with >50 alerts
 *  - R2.4 3 rainfall scenario modes + risk-engine proxy graceful 503 when offline
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const sqlite3 = require('sqlite3');

const {
  createEnvDataService,
  haversineKm,
  normalizeEarthquakeResponse,
} = require('../env-data');
const {
  DEFAULT_ZONES,
  matchAlertToLocation,
  selectTargetedRecipients,
} = require('../location-alerts');

const backendDir = path.resolve(__dirname, '..');
let child;
let backendUrl;
let dbPath;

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

async function api(pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${backendUrl}${pathname}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, body: json, headers: res.headers };
}

test.before(async () => {
  const port = await getFreePort();
  dbPath = path.join(os.tmpdir(), `enviroshield-phase2-${process.pid}-${Date.now()}.db`);
  backendUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.js'], {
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
      RATE_LIMIT_GENERAL_MAX: '1000',
      RATE_LIMIT_TELEMETRY_MAX: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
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
  for (const sfx of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(dbPath + sfx);
    } catch {
      // ignore
    }
  }
});

test('R1.1 fault isolation: one failing source keeps the other two LIVE', async () => {
  const mockFetch = async (url) => {
    if (String(url).includes('earthquake.usgs.gov')) {
      throw new Error('USGS timeout simulated');
    }
    if (String(url).includes('flood-api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          latitude: 16.975,
          longitude: 81.725,
          daily: { time: ['2026-12-19'], river_discharge: [1450.5] },
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        latitude: 17.0,
        longitude: 81.75,
        current: {
          time: '2026-12-19T12:00',
          temperature_2m: 28.4,
          relative_humidity_2m: 78,
          precipitation: 4.2,
          weather_code: 61,
        },
        hourly: { time: ['2026-12-19T12:00'], precipitation: [4.2], soil_moisture_0_to_7cm: [0.35] },
        daily: { precipitation_sum: [18.5] },
      }),
    };
  };

  const svc = createEnvDataService({ fetchImpl: mockFetch });
  const snap = await svc.getRegionalSnapshot({ forceRefresh: true });
  assert.equal(snap.overall_status, 'PARTIAL');
  assert.equal(snap.sources.weather, 'LIVE');
  assert.equal(snap.sources.river_forecast, 'LIVE');
  assert.equal(snap.sources.earthquakes, 'UNAVAILABLE');
  assert.equal(snap.weather.condition_label, 'Slight rain');
  assert.equal(snap.river.forecast.river_discharge_m3_s, 1450.5);
});

test('R1.1 earthquake distance filter excludes distant events cleanly', () => {
  const mockGeoJson = {
    features: [
      {
        id: 'eq-near',
        properties: { mag: 4.1, time: Date.now() - 10000, place: 'Near Kakinada', url: 'https://usgs.gov/near' },
        geometry: { coordinates: [82.2, 17.1, 10] },
      },
      {
        id: 'eq-far',
        properties: { mag: 6.2, time: Date.now() - 20000, place: 'Far away', url: 'https://usgs.gov/far' },
        geometry: { coordinates: [90.0, 26.0, 35] },
      },
    ],
  };
  const filtered = normalizeEarthquakeResponse(mockGeoJson, { radiusKm: 350 });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].event_id, 'eq-near');
  assert.equal(filtered[0].alert_code, 'earthquake.minor');
  assert.ok(haversineKm(16.9891, 82.2475, 17.385, 78.4867) > 350);
});

test('R1.2 location targeting: nearby receives within 60s, distant excluded, ungranted gets summary', () => {
  const alert = {
    id: 'a-1',
    station_id: 'ENVIRO-001',
    hazard_type: 'flood',
    risk_level: 'CRITICAL',
    triggered_at: new Date(Date.now() - 2000).toISOString(),
  };
  const recipients = [
    { user_id: 'near-kakinada', lat: 16.99, lng: 82.25, language: 'te' },
    { user_id: 'far-hyderabad', lat: 17.385, lng: 78.4867, language: 'en' },
    { user_id: 'no-permission', location_permission: 'ungranted', language: 'en' },
  ];
  const result = selectTargetedRecipients(alert, recipients, DEFAULT_ZONES);
  const selectedIds = result.selected.map((r) => r.user_id);
  const excludedIds = result.excluded.map((r) => r.user_id);

  assert.ok(selectedIds.includes('near-kakinada'));
  assert.ok(selectedIds.includes('no-permission'));
  assert.ok(excludedIds.includes('far-hyderabad'));
  const near = result.selected.find((r) => r.user_id === 'near-kakinada');
  assert.equal(near.match_reason, 'inside_zone');
  assert.equal(near.within_60s_sla, true);
  assert.ok(near.latency_ms < 60_000);
  // Privacy: no raw coordinates in output
  assert.equal(near.lat, undefined);
  assert.equal(near.lng, undefined);

  const outside = matchAlertToLocation(alert, { lat: 17.385, lng: 78.4867 }, DEFAULT_ZONES);
  assert.equal(outside.matched, false);
});

test('R1.3 + R1.4: >50 alerts across 35 days paginate accurately within 30-day window & emit alert_code', async () => {
  // Insert a critical flood reading through real API to verify alert_code & alert_params
  const ingest = await api('/api/telemetry', {
    method: 'POST',
    body: {
      station_id: 'ENVIRO-001',
      mode: 'AUTO',
      rainfall_intensity_mm_h: 65,
      river_water_level_m: 8.6,
      soil_moisture_pct: 91,
      reservoir_level_m: 16.4,
      sensor_timestamp: new Date().toISOString(),
      source: 'renode',
      simulation: true,
    },
  });
  assert.equal(ingest.status, 200);

  // Seed 65 alerts: 60 inside 30 days, 5 older than 30 days (35 days ago)
  await new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath);
    db.serialize(() => {
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO flood_alerts
         (station_id, risk_level, severity, title, message, dedup_key, active, alert_code, alert_params, hazard_type, issued_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      );
      const now = Date.now();
      for (let i = 0; i < 60; i += 1) {
        const issued = new Date(now - (i + 1) * 8 * 3600 * 1000).toISOString();
        stmt.run(
          'ENVIRO-001',
          i % 2 === 0 ? 'HIGH' : 'MODERATE',
          i % 2 === 0 ? 'warning' : 'watch',
          `Seed alert ${i}`,
          `Seed message ${i}`,
          `seed-30d-${i}`,
          i % 2 === 0 ? 'flood.high' : 'flood.moderate',
          JSON.stringify({ station_id: 'ENVIRO-001', river_water_level_m: 6.2 }),
          i % 5 === 0 ? 'earthquake' : 'flood',
          issued,
        );
      }
      for (let j = 0; j < 5; j += 1) {
        const oldIssued = new Date(now - (35 + j) * 86400 * 1000).toISOString();
        stmt.run(
          'ENVIRO-001',
          'HIGH',
          'warning',
          `Old alert ${j}`,
          `Old message ${j}`,
          `seed-old-${j}`,
          'flood.high',
          JSON.stringify({ station_id: 'ENVIRO-001' }),
          'flood',
          oldIssued,
        );
      }
      stmt.finalize((err) => {
        db.close();
        if (err) reject(err);
        else resolve();
      });
    });
  });

  // Page 1 (limit 20)
  const p1 = await api('/api/flood/alerts?days=30&page=1&limit=20&paginated=true');
  assert.equal(p1.status, 200);
  assert.equal(p1.body.items.length, 20);
  assert.equal(p1.body.pagination.total, 61); // 60 seeded + 1 critical from telemetry
  assert.equal(p1.body.pagination.totalPages, 4);
  assert.equal(p1.body.pagination.hasMore, true);
  assert.equal(p1.body.items[0].alert_code, 'flood.critical');

  // Page 4 (remaining 1 item)
  const p4 = await api('/api/flood/alerts?days=30&page=4&limit=20&paginated=true');
  assert.equal(p4.status, 200);
  assert.equal(p4.body.items.length, 1);
  assert.equal(p4.body.pagination.hasMore, false);

  // Backward-compatible unpaginated array returns all 61 (> 50!)
  const arr = await api('/api/flood/alerts');
  assert.equal(arr.status, 200);
  assert.ok(Array.isArray(arr.body));
  assert.equal(arr.body.length, 61);
  assert.equal(arr.headers.get('x-total-count'), '61');

  // Hazard filter
  const eqOnly = await api('/api/flood/alerts?days=30&hazard_type=earthquake&paginated=true');
  assert.equal(eqOnly.status, 200);
  assert.equal(eqOnly.body.pagination.total, 12);

  // Location matching endpoint: nearby matches, distant excluded, no coords echoed
  const nearMatch = await api('/api/alerts/match-location', {
    method: 'POST',
    body: { lat: 16.99, lng: 82.25, language: 'te' },
  });
  assert.equal(nearMatch.status, 200);
  assert.equal(nearMatch.body.location_permission, 'granted');
  assert.ok(nearMatch.body.matched_count >= 1);
  assert.equal(nearMatch.body.language, 'te');

  const farMatch = await api('/api/alerts/match-location', {
    method: 'POST',
    body: { lat: 17.385, lng: 78.4867, language: 'en' },
  });
  assert.equal(farMatch.status, 200);
  assert.equal(farMatch.body.matched_count, 0);
  assert.ok(farMatch.body.excluded_count >= 1);
});

test('R2 proxy returns honest 503 when risk-engine service is offline', async () => {
  const res = await api('/api/risk/metadata');
  assert.equal(res.status, 503);
  assert.match(res.body.error, /unavailable/i);
});
