/**
 * EnviroShield AI - flood-only backend.
 *
 * Flood telemetry ingestion, validation, Supabase/local persistence, live
 * WebSocket delivery, flood prediction API and threshold-based, traceable,
 * deduplicated flood alerts. R4 authentication/RBAC/profile/location/SOS/admin
 * routes are registered unchanged from r4-routes.js.
 */
const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const { WebSocketServer } = require('ws');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const {
  FLOOD_THRESHOLDS,
  FLOOD_ALERT_SEVERITY,
  classifyFloodRisk,
  normalizeRiskLabel,
  isRecognisedRiskLabel,
} = require('./risk-thresholds.generated.js');
const {
  HORIZONS,
  modelInfo,
  notTrainedResponse,
  runTrainedPrediction,
} = require('./flood-prediction');
const { createEnvDataService } = require('./env-data');
const {
  DEFAULT_ZONES,
  alertCodeForRisk,
  matchAlertToLocation,
  selectTargetedRecipients,
} = require('./location-alerts');

const envCandidates = [
  path.resolve(__dirname, '.env'),
  path.resolve(__dirname, '..', '.env'),
];
const envPath = envCandidates.find((candidate) => fs.existsSync(candidate));
if (envPath) {
  require('dotenv').config({ path: envPath });
}

const RISK_ENGINE_URL = (process.env.RISK_ENGINE_URL || 'http://127.0.0.1:8010').replace(/\/+$/, '');

// R4 security modules (loaded after .env so rate limits and keys are ready).
const { AppError, errorPayload } = require('./errors');
const { authenticateUser, requireAdmin } = require('./auth');
const { createLimiters } = require('./rate-limit');
const { registerR4Routes } = require('./r4-routes');

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const CONTRACT = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', 'shared', 'flood_telemetry_contract.json'), 'utf8'),
);

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVER_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const SUPABASE_KEY = SUPABASE_SERVER_KEY || (!IS_PRODUCTION
  ? process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY
  : null);
const supabase = SUPABASE_URL && SUPABASE_KEY ? createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
}) : null;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.warn(IS_PRODUCTION
    ? '[SUPABASE] Configuration missing. Production telemetry persistence is unavailable.'
    : '[SUPABASE] Configuration missing. Telemetry will be stored locally until Supabase is configured.');
}

const DEFAULT_STATION_ID = 'ENVIRO-001';
const DEFAULT_STATION_STATE = {
  station_id: DEFAULT_STATION_ID,
  river_water_level_m: 3.2,
  rainfall_intensity_mm_h: 8.4,
  rainfall_24h_mm: null,
  rainfall_72h_mm: null,
  water_level_rise_rate_m_h: null,
  river_discharge_m3_s: null,
  soil_moisture_pct: 58,
  reservoir_level_m: 11.4,
  reservoir_inflow_m3_s: null,
  reservoir_outflow_m3_s: null,
  risk_level: 'LOW',
  mode: 'AUTO',
  sensor_timestamp: new Date().toISOString(),
  source: 'simulation',
  simulation: true,
};

let stationState = { ...DEFAULT_STATION_STATE };
let latestTelemetryAt = null;

const defaultDevelopmentOrigins = [
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'https://localhost',
  'capacitor://localhost',
];
const configuredCorsOrigins = process.env.CORS_ORIGINS ?? process.env.CORS_ORIGIN;
const allowedCorsOrigins = new Set(
  (configuredCorsOrigins
    ? configuredCorsOrigins.split(',')
    : IS_PRODUCTION ? [] : defaultDevelopmentOrigins)
    .map((origin) => origin.trim())
    .filter(Boolean),
);

if (allowedCorsOrigins.has('*')) {
  throw new Error('CORS_ORIGINS must contain explicit origins; wildcard origins are not allowed.');
}

function resolveTrustProxyHops(value) {
  if (value === undefined || value === null || String(value).trim() === '') return false;
  const raw = String(value).trim();
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(
      'TRUST_PROXY_HOPS must be a positive integer (number of trusted reverse-proxy hops) when set; unrestricted trust is not allowed.',
    );
  }
  const hops = Number(raw);
  if (!Number.isSafeInteger(hops) || hops > 10) {
    throw new Error('TRUST_PROXY_HOPS must be an integer between 1 and 10.');
  }
  return hops;
}

app.disable('x-powered-by');
app.set('trust proxy', resolveTrustProxyHops(process.env.TRUST_PROXY_HOPS));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(cors({
  origin: (origin, callback) => callback(null, !origin || allowedCorsOrigins.has(origin)),
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json({ limit: '64kb' }));

const limiters = createLimiters();
app.use('/api', limiters.general);

function sanitizeNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/* -------------------------------------------------------------------------- */
/* Validation + normalization (single flood contract)                         */
/* -------------------------------------------------------------------------- */
const CONTRACT_FIELDS = Object.entries(CONTRACT.fields);
const REQUIRED_FIELDS = CONTRACT_FIELDS.filter(([, spec]) => spec.required).map(([name]) => name);
const OPTIONAL_NUMERIC = CONTRACT_FIELDS.filter(([, spec]) => !spec.required).map(([name]) => name);

function validateFloodTelemetry(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'Telemetry payload must be a JSON object';
  }
  for (const legacyField of ['earthquake_level', 'air_quality', 'water_quality']) {
    if (payload[legacyField] !== undefined) {
      return `Obsolete pollution/earthquake field is not accepted: ${legacyField}`;
    }
  }
  if (
    typeof payload.station_id !== 'string' ||
    !payload.station_id.trim() ||
    payload.station_id.length > 128
  ) {
    return 'station_id must be a non-empty string of at most 128 characters';
  }

  for (const field of REQUIRED_FIELDS) {
    const spec = CONTRACT.fields[field];
    const value = payload[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return `${field} (${spec.unit}) must be a number between ${spec.min} and ${spec.max}`;
    }
    if (value < spec.min || value > spec.max) {
      return `${field} (${spec.unit}) must be a number between ${spec.min} and ${spec.max}`;
    }
  }

  for (const field of OPTIONAL_NUMERIC) {
    const spec = CONTRACT.fields[field];
    const value = payload[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return `${field} (${spec.unit}) must be a number between ${spec.min} and ${spec.max}`;
    }
    if (value < spec.min || value > spec.max) {
      return `${field} (${spec.unit}) must be a number between ${spec.min} and ${spec.max}`;
    }
  }

  if (payload.sensor_timestamp !== undefined && payload.sensor_timestamp !== null) {
    if (typeof payload.sensor_timestamp !== 'string' || payload.sensor_timestamp.length > 64) {
      return 'sensor_timestamp must be a valid ISO date string';
    }
    const parsed = Date.parse(payload.sensor_timestamp);
    if (Number.isNaN(parsed)) return 'sensor_timestamp must be a valid ISO date string';
    if (parsed > Date.now() + 5 * 60 * 1000) return 'sensor_timestamp cannot be in the future';
  }

  const hasLat = payload.latitude !== undefined && payload.latitude !== null;
  const hasLng = payload.longitude !== undefined && payload.longitude !== null;
  if (hasLat !== hasLng) return 'latitude and longitude must be supplied together';
  if (hasLat) {
    if (typeof payload.latitude !== 'number' || payload.latitude < -90 || payload.latitude > 90) {
      return 'latitude must be a number between -90 and 90';
    }
    if (typeof payload.longitude !== 'number' || payload.longitude < -180 || payload.longitude > 180) {
      return 'longitude must be a number between -180 and 180';
    }
  }

  for (const field of ['mode', 'station_name', 'ingest_key']) {
    if (
      payload[field] !== undefined &&
      payload[field] !== null &&
      (typeof payload[field] !== 'string' || payload[field].length > 128)
    ) {
      return `${field} must be a string of at most 128 characters`;
    }
  }
  if (payload.provenance !== undefined && payload.provenance !== null) {
    if (typeof payload.provenance !== 'object' || Array.isArray(payload.provenance)) {
      return 'provenance must be a JSON object';
    }
  }
  if (payload.simulation !== undefined && typeof payload.simulation !== 'boolean') {
    return 'simulation must be a boolean';
  }
  if (payload.risk_level !== undefined) {
    if (typeof payload.risk_level !== 'string' || !isRecognisedRiskLabel(payload.risk_level)) {
      return 'risk_level is not recognised';
    }
  }
  return null;
}

function defaultProvenance() {
  const out = {};
  for (const [name, spec] of CONTRACT_FIELDS) out[name] = spec.provenance;
  return out;
}

function normalizeFloodPayload(raw = {}, { source = 'renode', simulation = true } = {}) {
  const stationId = String(raw.station_id || DEFAULT_STATION_ID).trim();
  const sensorTimestamp = raw.sensor_timestamp
    ? new Date(raw.sensor_timestamp).toISOString()
    : new Date().toISOString();
  const levelM = sanitizeNumber(raw.river_water_level_m, null);
  const suppliedLabel = raw.risk_level !== undefined ? raw.risk_level : raw.flood_risk;
  if (suppliedLabel !== undefined && !isRecognisedRiskLabel(suppliedLabel)) {
    console.warn('[TELEMETRY] Unrecognised risk label; using normalized value');
  }
  const normalizedLabel = normalizeRiskLabel(suppliedLabel);
  const derivedLabel = classifyFloodRisk(levelM);
  const row = {
    station_id: stationId,
    station_name: raw.station_name || null,
    mode: String(raw.mode || 'AUTO').toUpperCase().slice(0, 32),
    rainfall_intensity_mm_h: raw.rainfall_intensity_mm_h,
    rainfall_24h_mm: raw.rainfall_24h_mm ?? null,
    rainfall_72h_mm: raw.rainfall_72h_mm ?? null,
    river_water_level_m: raw.river_water_level_m,
    water_level_rise_rate_m_h: raw.water_level_rise_rate_m_h ?? null,
    river_discharge_m3_s: raw.river_discharge_m3_s ?? null,
    soil_moisture_pct: raw.soil_moisture_pct,
    reservoir_level_m: raw.reservoir_level_m,
    reservoir_inflow_m3_s: raw.reservoir_inflow_m3_s ?? null,
    reservoir_outflow_m3_s: raw.reservoir_outflow_m3_s ?? null,
    latitude: raw.latitude ?? null,
    longitude: raw.longitude ?? null,
    sensor_timestamp: sensorTimestamp,
    created_at: sensorTimestamp,
    risk_level: derivedLabel || normalizedLabel || 'MODERATE',
    provenance: { ...defaultProvenance(), ...(raw.provenance || {}) },
    ingest_key: raw.ingest_key || null,
    source: raw.source || source,
    simulation: raw.simulation !== undefined ? Boolean(raw.simulation) : simulation,
  };
  return row;
}

function updateStationState(row) {
  stationState = {
    station_id: row.station_id,
    station_name: row.station_name,
    river_water_level_m: row.river_water_level_m,
    rainfall_intensity_mm_h: row.rainfall_intensity_mm_h,
    rainfall_24h_mm: row.rainfall_24h_mm,
    rainfall_72h_mm: row.rainfall_72h_mm,
    water_level_rise_rate_m_h: row.water_level_rise_rate_m_h,
    river_discharge_m3_s: row.river_discharge_m3_s,
    soil_moisture_pct: row.soil_moisture_pct,
    reservoir_level_m: row.reservoir_level_m,
    reservoir_inflow_m3_s: row.reservoir_inflow_m3_s,
    reservoir_outflow_m3_s: row.reservoir_outflow_m3_s,
    risk_level: row.risk_level,
    mode: row.mode,
    sensor_timestamp: row.sensor_timestamp,
    source: row.source,
    simulation: row.simulation,
  };
  broadcast('sensor_state', stationState);
  return stationState;
}

function forwardControlToBridge(payload) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload || {});
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 3002,
        path: '/command',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        timeout: 3000,
      },
      (res) => {
        let responseBody = '';
        res.on('data', (chunk) => (responseBody += chunk));
        res.on('end', () => resolve({ statusCode: res.statusCode, body: responseBody }));
      },
    );
    req.on('error', () => resolve({ statusCode: 503, body: '{"status":"deferred"}' }));
    req.write(body);
    req.end();
  });
}

/* -------------------------------------------------------------------------- */
/* Local SQLite (development fallback)                                        */
/* -------------------------------------------------------------------------- */
const SQLITE_DB_PATH = process.env.SQLITE_DB_PATH
  ? path.resolve(process.env.SQLITE_DB_PATH)
  : path.resolve(__dirname, 'local_store.db');
const db = new sqlite3.Database(SQLITE_DB_PATH, (err) => {
  if (err) {
    console.error('Error opening database', err.message);
    return;
  }
  console.log('Connected to local SQLite database');
  db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS flood_telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id TEXT NOT NULL,
      station_name TEXT,
      mode TEXT,
      rainfall_intensity_mm_h REAL,
      rainfall_24h_mm REAL,
      rainfall_72h_mm REAL,
      river_water_level_m REAL,
      water_level_rise_rate_m_h REAL,
      river_discharge_m3_s REAL,
      soil_moisture_pct REAL,
      reservoir_level_m REAL,
      reservoir_inflow_m3_s REAL,
      reservoir_outflow_m3_s REAL,
      latitude REAL,
      longitude REAL,
      sensor_timestamp TEXT,
      risk_level TEXT,
      provenance TEXT,
      ingest_key TEXT,
      source TEXT,
      simulation INTEGER DEFAULT 1,
      created_at TEXT,
      received_at TEXT DEFAULT CURRENT_TIMESTAMP,
      synced INTEGER DEFAULT 0
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS flood_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id TEXT,
      risk_level TEXT,
      severity TEXT,
      title TEXT,
      message TEXT,
      trigger_type TEXT,
      trigger_telemetry_id TEXT,
      contributing_parameters TEXT,
      dedup_key TEXT UNIQUE,
      active INTEGER DEFAULT 1,
      alert_code TEXT,
      alert_params TEXT,
      hazard_type TEXT DEFAULT 'flood',
      zone_code TEXT,
      trace_id TEXT,
      issued_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    // Additive columns for pre-existing local SQLite databases
    for (const alterSql of [
      `ALTER TABLE flood_alerts ADD COLUMN alert_code TEXT`,
      `ALTER TABLE flood_alerts ADD COLUMN alert_params TEXT`,
      `ALTER TABLE flood_alerts ADD COLUMN hazard_type TEXT DEFAULT 'flood'`,
      `ALTER TABLE flood_alerts ADD COLUMN zone_code TEXT`,
      `ALTER TABLE flood_alerts ADD COLUMN trace_id TEXT`,
    ]) {
      db.run(alterSql, () => {});
    }
    db.run(`CREATE INDEX IF NOT EXISTS idx_flood_alerts_issued_at ON flood_alerts (issued_at DESC)`);
    db.run(`CREATE TABLE IF NOT EXISTS alert_zones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      zone_code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      region_id TEXT NOT NULL DEFAULT 'east-godavari',
      center_lat REAL NOT NULL,
      center_lng REAL NOT NULL,
      radius_km REAL NOT NULL DEFAULT 80,
      station_id TEXT,
      hazard_types TEXT NOT NULL DEFAULT '["flood","earthquake"]',
      active INTEGER DEFAULT 1,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`, () => {
      const z = DEFAULT_ZONES[0];
      db.run(
        `INSERT OR IGNORE INTO alert_zones
         (zone_code, name, region_id, center_lat, center_lng, radius_km, station_id, hazard_types, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [z.zone_code, z.name, z.region_id, z.center_lat, z.center_lng, z.radius_km, z.station_id, JSON.stringify(z.hazard_types)],
      );
    });
    db.run(`CREATE TABLE IF NOT EXISTS alert_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedup_key TEXT,
      user_id TEXT,
      zone_code TEXT,
      match_reason TEXT,
      distance_band TEXT,
      language TEXT DEFAULT 'en',
      channel TEXT DEFAULT 'realtime',
      triggered_at TEXT,
      delivered_at TEXT,
      latency_ms INTEGER,
      trace_id TEXT,
      acked_at TEXT
    )`);
    for (const alterSql of [
      `ALTER TABLE alert_deliveries ADD COLUMN trace_id TEXT`,
      `ALTER TABLE alert_deliveries ADD COLUMN acked_at TEXT`,
    ]) {
      db.run(alterSql, () => {});
    }
    db.run(`CREATE INDEX IF NOT EXISTS idx_alert_deliveries_time ON alert_deliveries (delivered_at DESC)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_alert_deliveries_trace ON alert_deliveries (trace_id)`);
    db.run(`CREATE TABLE IF NOT EXISTS flood_predictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id TEXT,
      horizon_hours INTEGER,
      flood_probability_pct REAL,
      risk_category TEXT,
      warning_status TEXT,
      model_name TEXT,
      model_status TEXT,
      calibrated INTEGER,
      model_confidence REAL,
      contributing_parameters TEXT,
      input_snapshot TEXT,
      trigger_telemetry_id TEXT,
      predicted_for TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    void envData.ensureTables().catch(() => {});
  });
});

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}
function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}
function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function broadcast(type, data) {
  wss.clients.forEach((client) => {
    if (client.readyState === 1) client.send(JSON.stringify({ type, data }));
  });
}

const envData = createEnvDataService({
  dbRun,
  dbAll,
  supabase,
  onEarthquakeAlert: async (evt) => {
    const dedupKey = `eq:${evt.event_id}`;
    const alertParams = {
      event_id: evt.event_id,
      magnitude: evt.magnitude,
      depth_km: evt.depth_km,
      distance_km: evt.distance_km,
      place: evt.place,
      event_time: evt.event_time,
    };
    const title = `Earthquake M${evt.magnitude.toFixed(1)} - ${evt.place}`;
    const message = `Magnitude ${evt.magnitude.toFixed(1)} earthquake detected ${evt.distance_km} km from East Godavari (depth ${evt.depth_km ?? 'unknown'} km). Source: USGS.`;
    await dbRun(
      `INSERT OR IGNORE INTO flood_alerts
       (station_id, risk_level, severity, title, message, trigger_type, trigger_telemetry_id,
        contributing_parameters, dedup_key, active, alert_code, alert_params, hazard_type, issued_at)
       VALUES (?, ?, ?, ?, ?, 'measurement', ?, ?, ?, 1, ?, ?, 'earthquake', ?)`,
      [
        'USGS-REGIONAL',
        evt.magnitude >= 5.5 ? 'CRITICAL' : evt.magnitude >= 4.5 ? 'HIGH' : 'MODERATE',
        evt.severity,
        title,
        message,
        evt.event_id,
        JSON.stringify(alertParams),
        dedupKey,
        evt.alert_code,
        JSON.stringify(alertParams),
        evt.event_time,
      ],
    ).catch(() => {});
  },
});

async function getActiveAlertZones() {
  try {
    if (supabase && IS_PRODUCTION) {
      const { data, error } = await supabase.from('alert_zones').select('*').eq('active', true);
      if (!error && Array.isArray(data) && data.length) return data;
    }
    const rows = await dbAll('SELECT * FROM alert_zones WHERE active = 1');
    if (rows && rows.length) {
      return rows.map((r) => ({
        ...r,
        hazard_types: (() => {
          try {
            return Array.isArray(r.hazard_types) ? r.hazard_types : JSON.parse(r.hazard_types || '["flood","earthquake"]');
          } catch {
            return ['flood', 'earthquake'];
          }
        })(),
      }));
    }
  } catch {
    // fall back to default zone
  }
  return DEFAULT_ZONES;
}

/* -------------------------------------------------------------------------- */
/* Alerts: threshold based, traceable to telemetry, deduplicated              */
/* -------------------------------------------------------------------------- */
function dedupKeyForAlert(row, riskLevel) {
  const hour = String(row.sensor_timestamp || new Date().toISOString()).slice(0, 13);
  return `${row.station_id}:${riskLevel}:${hour}`;
}

function alertMessageFor(row, riskLevel) {
  const level = Number(row.river_water_level_m).toFixed(2);
  return `River water level ${level} m at station ${row.station_id} (rainfall ${Number(row.rainfall_intensity_mm_h).toFixed(1)} mm/h, soil moisture ${Number(row.soil_moisture_pct).toFixed(0)}%, reservoir ${Number(row.reservoir_level_m).toFixed(2)} m). Risk: ${riskLevel}. Configurable local thresholds; simulated/measured source: ${row.source}.`;
}

const alertSubscribers = new Map();

function uuidOrNull(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)
    ? trimmed
    : null;
}

async function evaluateFloodAlerts(row, telemetryId = null, cloudTelemetryId = null) {
  const risk = normalizeRiskLabel(row.risk_level) || classifyFloodRisk(row.river_water_level_m);
  const severity = risk ? FLOOD_ALERT_SEVERITY[risk] : null;
  if (!risk || !severity) return null;

  const traceId = crypto.randomUUID();
  const title = `${risk === 'CRITICAL' ? 'Critical' : risk === 'HIGH' ? 'High' : 'Moderate'} flood ${risk === 'MODERATE' ? 'watch' : 'risk'} - ${row.station_id}`;
  const message = alertMessageFor(row, risk);
  const dedupKey = dedupKeyForAlert(row, risk);
  const alertCode = alertCodeForRisk(risk, 'flood');
  const triggeredAt = row.sensor_timestamp || new Date().toISOString();
  const issuedAt = new Date().toISOString();
  const alertParams = {
    station_id: row.station_id,
    river_water_level_m: Math.round(Number(row.river_water_level_m) * 100) / 100,
    rainfall_intensity_mm_h: Math.round(Number(row.rainfall_intensity_mm_h) * 10) / 10,
    soil_moisture_pct: Math.round(Number(row.soil_moisture_pct)),
    reservoir_level_m: Math.round(Number(row.reservoir_level_m) * 100) / 100,
    risk_level: risk,
    simulation: row.simulation !== false,
    trace_id: traceId,
    triggered_at: triggeredAt,
  };
  const parameters = {
    river_water_level_m: row.river_water_level_m,
    rainfall_intensity_mm_h: row.rainfall_intensity_mm_h,
    soil_moisture_pct: row.soil_moisture_pct,
    reservoir_level_m: row.reservoir_level_m,
    water_level_rise_rate_m_h: row.water_level_rise_rate_m_h,
    threshold_spec: 'shared/risk_thresholds.json v2 (configurable local operational thresholds)',
  };

  // Local alert store (deduplicated by dedup_key).
  let inserted = 0;
  try {
    const insertResult = await dbRun(
      `INSERT OR IGNORE INTO flood_alerts
       (station_id, risk_level, severity, title, message, trigger_type, trigger_telemetry_id,
        contributing_parameters, dedup_key, active, alert_code, alert_params, hazard_type, zone_code, trace_id, issued_at)
       VALUES (?, ?, ?, ?, ?, 'measurement', ?, ?, ?, 1, ?, ?, 'flood', ?, ?, ?)`,
      [
        row.station_id,
        risk,
        severity,
        title,
        message,
        telemetryId == null ? null : String(telemetryId),
        JSON.stringify(parameters),
        dedupKey,
        alertCode,
        JSON.stringify(alertParams),
        DEFAULT_ZONES[0].zone_code,
        traceId,
        issuedAt,
      ],
    );
    inserted = insertResult && insertResult.changes ? insertResult.changes : 0;
  } catch (error) {
    console.error('[ALERTS] Local alert write failed:', error.message);
  }

  // Read back the stored alert (created now, or the existing row when deduplicated).
  let storedAlert = null;
  try {
    storedAlert = await dbGet(
      'SELECT id, trace_id, issued_at, dedup_key, risk_level, severity, title, message, alert_code, alert_params, station_id, hazard_type FROM flood_alerts WHERE dedup_key = ? LIMIT 1',
      [dedupKey],
    );
  } catch (error) {
    console.error('[ALERTS] Local alert read failed:', error.message);
  }

  // Cloud alert store (deduplicated by unique dedup_key index in the migration).
  if (supabase) {
    try {
      const { error } = await supabase.from('flood_alerts').upsert(
        [
          {
            title,
            message,
            severity,
            area: 'East Godavari / Kakinada & Godavari Basin',
            water_level_m: row.river_water_level_m,
            source: 'EnviroShield flood threshold engine',
            issued_at: issuedAt,
            updated_at: issuedAt,
            station_id: row.station_id,
            risk_level: risk,
            trigger_type: 'measurement',
            trigger_telemetry_id: uuidOrNull(cloudTelemetryId ?? telemetryId),
            contributing_parameters: parameters,
            dedup_key: dedupKey,
            active: true,
            alert_code: alertCode,
            alert_params: alertParams,
            hazard_type: 'flood',
          },
        ],
        { onConflict: 'dedup_key', ignoreDuplicates: true },
      );
      if (error) throw error;
    } catch (error) {
      // The migration may not be applied yet in local development; local alerts still work.
      console.warn('[ALERTS] Cloud alert sync skipped:', (error && error.message) || String(error));
    }
  }

  const effectiveTraceId = storedAlert?.trace_id || traceId;
  const effectiveIssuedAt = storedAlert?.issued_at || issuedAt;
  const alertSummary = {
    id: storedAlert?.id ?? null,
    trace_id: effectiveTraceId,
    dedup_key: dedupKey,
    station_id: row.station_id,
    risk_level: risk,
    severity,
    title,
    message,
    alert_code: alertCode,
    alert_params: alertParams,
    hazard_type: 'flood',
    triggered_at: triggeredAt,
    issued_at: effectiveIssuedAt,
    status: inserted ? 'created' : 'deduped',
    deduped: inserted === 0,
  };

  // A duplicate trigger for the same station/risk/hour must not re-notify recipients.
  if (inserted === 0) {
    return { ...alertSummary, delivered: 0 };
  }

  // Targeted delivery: only connected subscribers whose location matches the alert zone
  // receive the alert. Subscriber coordinates are held in memory only and never logged.
  let zones = DEFAULT_ZONES;
  try {
    zones = await getActiveAlertZones();
  } catch {
    zones = DEFAULT_ZONES;
  }
  let delivered = 0;
  for (const [ws, subscriber] of alertSubscribers.entries()) {
    if (!ws || ws.readyState !== 1) continue;
    const coords = subscriber.lat !== null && subscriber.lng !== null ? { lat: subscriber.lat, lng: subscriber.lng } : null;
    const match = matchAlertToLocation(
      { station_id: row.station_id, hazard_type: 'flood' },
      coords,
      zones,
    );
    if (!match.matched) continue;
    const deliveredAt = new Date().toISOString();
    const latencyMs = Math.max(0, Date.parse(deliveredAt) - Date.parse(triggeredAt));
    const payload = {
      type: 'alert_new',
      alert_id: alertSummary.id,
      trace_id: effectiveTraceId,
      station_id: row.station_id,
      risk_level: risk,
      severity,
      title,
      message,
      alert_code: alertCode,
      alert_params: alertParams,
      hazard_type: 'flood',
      dedup_key: dedupKey,
      language: subscriber.language,
      match_reason: match.match_reason,
      zone_code: match.zone_code,
      distance_band: match.distance_band,
      triggered_at: triggeredAt,
      issued_at: effectiveIssuedAt,
      delivered_at: deliveredAt,
      latency_ms: Number.isFinite(latencyMs) ? latencyMs : 0,
    };
    try {
      ws.send(JSON.stringify(payload));
      delivered += 1;
    } catch {
      continue;
    }
    try {
      await dbRun(
        `INSERT INTO alert_deliveries
         (dedup_key, user_id, zone_code, match_reason, distance_band, language, channel,
          triggered_at, delivered_at, latency_ms, trace_id)
         VALUES (?, ?, ?, ?, ?, ?, 'in_app', ?, ?, ?, ?)`,
        [
          dedupKey,
          subscriber.recipientId || null,
          match.zone_code,
          match.match_reason,
          match.distance_band,
          subscriber.language,
          triggeredAt,
          deliveredAt,
          Number.isFinite(latencyMs) ? latencyMs : 0,
          effectiveTraceId,
        ],
      );
    } catch (error) {
      console.error('[ALERTS] Delivery record write failed:', error.message);
    }
  }

  return { ...alertSummary, delivered, delivered_at: new Date().toISOString() };
}

/* -------------------------------------------------------------------------- */
/* Supabase persistence helpers                                               */
/* -------------------------------------------------------------------------- */
async function persistTelemetryToSupabase(row) {
  if (!supabase) return null;
  const { data, error } = await supabase.from('flood_telemetry').insert([row]).select();
  if (error) throw new Error(error.message || 'Unknown Supabase insert error');
  return data;
}

async function savePredictionRows(stationId, result, telemetryId) {
  const rows = result.predictions.map((p) => ({
    station_id: p.station_id || stationId,
    horizon_hours: p.horizon_hours,
    flood_probability_pct: p.flood_probability_pct,
    risk_category: p.risk_category,
    warning_status: p.warning_status,
    model_name: result.model?.name || 'none',
    model_version: result.model?.version || null,
    model_status: result.model?.status || 'not_trained',
    calibrated: Boolean(p.calibrated),
    model_confidence: p.model_confidence,
    contributing_parameters: p.contributing_parameters || [],
    input_snapshot: result.input_snapshot || {},
    trigger_telemetry_id: uuidOrNull(telemetryId),
    predicted_for: p.predicted_for || null,
  }));

  if (supabase) {
    try {
      const { error } = await supabase.from('flood_predictions').insert(rows);
      if (error) throw error;
    } catch (error) {
      console.warn('[PREDICTIONS] Cloud persistence skipped:', error.message);
    }
  }
  for (const p of result.predictions) {
    try {
      await dbRun(
        `INSERT INTO flood_predictions
         (station_id, horizon_hours, flood_probability_pct, risk_category, warning_status,
          model_name, model_status, calibrated, model_confidence, contributing_parameters,
          input_snapshot, trigger_telemetry_id, predicted_for, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          stationId,
          p.horizon_hours,
          p.flood_probability_pct,
          p.risk_category,
          p.warning_status,
          result.model?.name || 'none',
          result.model?.status || 'not_trained',
          p.calibrated ? 1 : 0,
          p.model_confidence,
          JSON.stringify(p.contributing_parameters || []),
          JSON.stringify(result.input_snapshot || {}),
          telemetryId == null ? null : String(telemetryId),
          p.predicted_for,
          new Date().toISOString(),
        ],
      );
    } catch (error) {
      console.warn('[PREDICTIONS] Local persistence skipped:', error.message);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Health + telemetry routes                                                  */
/* -------------------------------------------------------------------------- */
app.get('/api/health', async (req, res) => {
  let supabaseStatus = 'not_configured';
  let supabaseDetail = null;
  if (supabase) {
    try {
      const { error } = await supabase.from('flood_telemetry').select('station_id').limit(1);
      if (!error) {
        supabaseStatus = 'connected';
      } else if (error.code === 'PGRST205') {
        // Table missing in schema cache — check whether host/auth is actually reachable via flood_alerts
        const { error: probeErr } = await supabase.from('flood_alerts').select('id').limit(1);
        if (!probeErr) {
          supabaseStatus = 'schema_incomplete';
          supabaseDetail = 'Connected to Supabase, but public.flood_telemetry is missing (Phase-2 migrations not applied).';
        } else {
          supabaseStatus = 'unavailable';
          supabaseDetail = `${probeErr.code ? probeErr.code + ': ' : ''}${probeErr.message || 'Query failed'}`.slice(0, 160);
        }
      } else {
        supabaseStatus = 'unavailable';
        supabaseDetail = `${error.code ? error.code + ': ' : ''}${error.message || 'Query failed'}`.slice(0, 160);
      }
    } catch (err) {
      supabaseStatus = 'unavailable';
      supabaseDetail = String((err && err.message) || err).slice(0, 160);
    }
  }
  const model = modelInfo();
  res.json({
    status: 'ok',
    backend: 'online',
    module: 'flood-only',
    supabase: {
      configured: Boolean(supabase),
      status: supabaseStatus,
      ...(supabaseDetail ? { detail: supabaseDetail } : {}),
    },
    bridge: 'unknown',
    renode: 'unknown',
    latestSensorTimestamp: latestTelemetryAt,
    currentStation: stationState.station_id,
    currentFloodRisk: stationState.risk_level,
    aiModel: { status: model.info.status, trained: model.info.trained },
  });
});

app.get('/api/sensors', (req, res) => {
  res.json(stationState);
});

app.post('/api/sensors/manual', authenticateUser, requireAdmin, limiters.control, async (req, res) => {
  if (IS_PRODUCTION) {
    return res.status(501).json({ error: 'Renode controls are disabled in production' });
  }
  const body = req.body || {};
  const row = {
    station_id: stationState.station_id,
    mode: 'MANUAL',
    source: 'manual',
    simulation: true,
    sensor_timestamp: new Date().toISOString(),
    rainfall_intensity_mm_h: sanitizeNumber(body.rainfall_intensity_mm_h, stationState.rainfall_intensity_mm_h),
    river_water_level_m: sanitizeNumber(body.river_water_level_m, stationState.river_water_level_m),
    rainfall_24h_mm: body.rainfall_24h_mm ?? stationState.rainfall_24h_mm,
    rainfall_72h_mm: body.rainfall_72h_mm ?? stationState.rainfall_72h_mm,
    water_level_rise_rate_m_h: body.water_level_rise_rate_m_h ?? stationState.water_level_rise_rate_m_h,
    river_discharge_m3_s: body.river_discharge_m3_s ?? stationState.river_discharge_m3_s,
    soil_moisture_pct: sanitizeNumber(body.soil_moisture_pct, stationState.soil_moisture_pct),
    reservoir_level_m: sanitizeNumber(body.reservoir_level_m, stationState.reservoir_level_m),
    reservoir_inflow_m3_s: body.reservoir_inflow_m3_s ?? stationState.reservoir_inflow_m3_s,
    reservoir_outflow_m3_s: body.reservoir_outflow_m3_s ?? stationState.reservoir_outflow_m3_s,
  };
  row.risk_level = classifyFloodRisk(row.river_water_level_m) || 'MODERATE';
  const nextState = updateStationState(row);

  const syncResult = await forwardControlToBridge({
    action: 'set',
    rainfall_intensity_mm_h: nextState.rainfall_intensity_mm_h,
    river_water_level_m: nextState.river_water_level_m,
    soil_moisture_pct: nextState.soil_moisture_pct,
    reservoir_level_m: nextState.reservoir_level_m,
    water_level_rise_rate_m_h: nextState.water_level_rise_rate_m_h,
    mode: 'manual',
  });
  res.json({ status: 'ok', station: nextState, bridge: syncResult });
});

app.post('/api/sensors/mode', authenticateUser, requireAdmin, limiters.control, async (req, res) => {
  if (IS_PRODUCTION) {
    return res.status(501).json({ error: 'Renode controls are disabled in production' });
  }
  const mode = String(req.body?.mode || 'AUTO').toUpperCase();
  let row = { ...stationState, mode, source: 'manual', sensor_timestamp: new Date().toISOString() };
  if (mode === 'HIGH_FLOOD_RISK' || mode === 'HIGH_EXTREME') {
    row = {
      ...row,
      rainfall_intensity_mm_h: 65.0,
      river_water_level_m: 8.4,
      soil_moisture_pct: 92,
      reservoir_level_m: 16.5,
      source: 'manual',
    };
    await forwardControlToBridge({ action: 'scenario', scenario: 'high_flood_risk' });
  } else if (mode === 'RESERVOIR_SURGE' || mode === 'MEDIUM_HEAVY') {
    row = {
      ...row,
      rainfall_intensity_mm_h: 42.0,
      river_water_level_m: 5.2,
      soil_moisture_pct: 78,
      reservoir_level_m: 18.5,
      source: 'manual',
    };
    await forwardControlToBridge({ action: 'scenario', scenario: 'reservoir_surge' });
  } else if (mode === 'NORMAL' || mode === 'LOW_NORMAL') {
    row = {
      ...row,
      rainfall_intensity_mm_h: 8.5,
      river_water_level_m: 2.65,
      soil_moisture_pct: 62,
      reservoir_level_m: 11.2,
      source: 'manual',
    };
    await forwardControlToBridge({ action: 'scenario', scenario: 'normal' });
  } else if (mode === 'MANUAL') {
    await forwardControlToBridge({ action: 'mode', mode: 'manual' });
  } else {
    await forwardControlToBridge({ action: 'mode', mode: 'auto' });
    row = { ...row, source: 'simulation' };
  }
  row.risk_level = classifyFloodRisk(row.river_water_level_m) || 'MODERATE';
  res.json({ status: 'ok', station: updateStationState(row) });
});

app.post('/api/telemetry', limiters.telemetry, async (req, res, next) => {
  try {
    const payload = req.body;
    const validationError = validateFloodTelemetry(payload);
    if (validationError) return res.status(400).json({ error: validationError });
    if (IS_PRODUCTION && !supabase) {
      return res.status(503).json({ error: 'Supabase storage is not configured' });
    }

    const row = normalizeFloodPayload(payload, {
      source: payload.source || 'renode',
      simulation: payload.simulation !== false,
    });
    const state = updateStationState(row);
    latestTelemetryAt = row.sensor_timestamp;

    if (IS_PRODUCTION) {
      try {
        const data = await persistTelemetryToSupabase(row);
        const saved = data && data[0];
        const alert = await evaluateFloodAlerts(row, saved ? saved.id : null);
        if (saved) broadcast('telemetry_update', saved);
        return res.json({ success: true, id: saved ? saved.id : null, station: state, alert, supabase: 'inserted' });
      } catch (error) {
        console.error('[SUPABASE] Insert failed:', error.message || String(error));
        return res.status(502).json({ success: false, error: 'Telemetry could not be persisted to Supabase' });
      }
    }

    const result = await dbRun(
      `INSERT INTO flood_telemetry
       (station_id, station_name, mode, rainfall_intensity_mm_h, rainfall_24h_mm, rainfall_72h_mm,
        river_water_level_m, water_level_rise_rate_m_h, river_discharge_m3_s, soil_moisture_pct,
        reservoir_level_m, reservoir_inflow_m3_s, reservoir_outflow_m3_s, latitude, longitude,
        sensor_timestamp, risk_level, provenance, ingest_key, source, simulation, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.station_id, row.station_name, row.mode, row.rainfall_intensity_mm_h, row.rainfall_24h_mm,
        row.rainfall_72h_mm, row.river_water_level_m, row.water_level_rise_rate_m_h,
        row.river_discharge_m3_s, row.soil_moisture_pct, row.reservoir_level_m,
        row.reservoir_inflow_m3_s, row.reservoir_outflow_m3_s, row.latitude, row.longitude,
        row.sensor_timestamp, row.risk_level, JSON.stringify(row.provenance), row.ingest_key,
        row.source, row.simulation ? 1 : 0, row.created_at,
      ],
    );

    let cloudTelemetryId = null;
    let cloudSyncStatus = supabase ? 'pending' : 'skipped';
    if (supabase) {
      try {
        const cloudSaved = await persistTelemetryToSupabase(row);
        cloudTelemetryId = cloudSaved && cloudSaved[0] ? cloudSaved[0].id : null;
        await dbRun('UPDATE flood_telemetry SET synced = 1 WHERE id = ?', [result.lastID]);
        cloudSyncStatus = 'inserted';
      } catch (error) {
        console.error('[SUPABASE] Insert failed:', error.message || String(error));
        cloudSyncStatus = 'failed';
      }
    }

    const alert = await evaluateFloodAlerts(row, result.lastID, cloudTelemetryId);

    if (cloudSyncStatus === 'failed') {
      return res.json({
        success: true,
        cloudSync: 'failed',
        error: 'Telemetry was stored locally, but cloud sync failed',
        id: result.lastID,
        station: state,
        alert,
      });
    }

    res.json({
      success: true,
      id: result.lastID,
      station: state,
      alert,
      ...(supabase ? { supabase: 'inserted' } : { cloudSync: 'skipped' }),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/telemetry/latest', async (req, res, next) => {
  try {
    const stationId = String(req.query.station_id || DEFAULT_STATION_ID).slice(0, 128);
    if (IS_PRODUCTION) {
      if (!supabase) return res.status(503).json({ error: 'Supabase storage is not configured' });
      const { data, error } = await supabase
        .from('flood_telemetry')
        .select('*')
        .eq('station_id', stationId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return res.json(data || null);
    }
    const row = await dbGet(
      'SELECT * FROM flood_telemetry WHERE station_id = ? ORDER BY received_at DESC LIMIT 1',
      [stationId],
    );
    res.json(row);
  } catch (error) {
    next(error);
  }
});

app.get('/api/telemetry/history', async (req, res, next) => {
  try {
    const hours = req.query.hours === undefined ? 24 : Number(req.query.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
      return res.status(400).json({ error: 'hours must be an integer between 1 and 720' });
    }
    const stationId = String(req.query.station_id || DEFAULT_STATION_ID).slice(0, 128);
    if (IS_PRODUCTION) {
      if (!supabase) return res.status(503).json({ error: 'Supabase storage is not configured' });
      const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
      const { data, error } = await supabase
        .from('flood_telemetry')
        .select('*')
        .eq('station_id', stationId)
        .gte('created_at', since)
        .order('created_at', { ascending: true })
        .limit(2000);
      if (error) throw error;
      return res.json(data || []);
    }
    const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
    const rows = await dbAll(
      'SELECT * FROM flood_telemetry WHERE station_id = ? AND created_at >= ? ORDER BY created_at ASC',
      [stationId, since],
    );
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

/* -------------------------------------------------------------------------- */
/* Flood prediction routes                                                    */
/* -------------------------------------------------------------------------- */
app.get('/api/flood/predictions', async (req, res, next) => {
  try {
    const stationId = String(req.query.station_id || DEFAULT_STATION_ID).slice(0, 128);
    const hours = req.query.horizon === undefined ? null : Number(req.query.horizon);
    if (hours !== null && !HORIZONS.includes(hours)) {
      return res.status(400).json({ error: `horizon must be one of ${HORIZONS.join(', ')}` });
    }

    // Cloud latest predictions (when the migration and backend have written some).
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('flood_predictions')
          .select('*')
          .eq('station_id', stationId)
          .order('created_at', { ascending: false })
          .limit(100);
        if (!error && Array.isArray(data) && data.length) {
          const latest = {};
          for (const row of data) {
            if (!latest[row.horizon_hours]) latest[row.horizon_hours] = row;
          }
          const predictions = HORIZONS.filter((h) => latest[h]).map((h) => latest[h]);
          if (predictions.length) {
            if (hours) return res.json({
              station_id: stationId,
              model: modelInfo().info,
              available: modelInfo().trained,
              predictions: predictions.filter((p) => p.horizon_hours === hours),
            });
            return res.json({
              station_id: stationId,
              model: modelInfo().info,
              available: modelInfo().trained,
              predictions,
            });
          }
        }
      } catch {
        // fall through to local / not_trained response
      }
    }

    const status = modelInfo();
    if (!status.trained) {
      const response = notTrainedResponse(stationId, latestTelemetryAt || undefined);
      response.available = false;
      response.predictions = hours
        ? response.predictions.filter((p) => p.horizon_hours === hours)
        : response.predictions;
      return res.json(response);
    }

    // Local stored trained predictions.
    const rows = await dbAll(
      'SELECT * FROM flood_predictions WHERE station_id = ? ORDER BY created_at DESC LIMIT 100',
      [stationId],
    );
    const latest = {};
    for (const row of rows) if (!latest[row.horizon_hours]) latest[row.horizon_hours] = row;
    if (Object.keys(latest).length) {
      let predictions = HORIZONS.filter((h) => latest[h]).map((h) => latest[h]);
      if (hours) predictions = predictions.filter((p) => p.horizon_hours === hours);
      return res.json({
        station_id: stationId,
        model: status.info,
        available: true,
        predictions,
      });
    }
    const response = notTrainedResponse(stationId);
    response.available = false;
    return res.json(response);
  } catch (error) {
    next(error);
  }
});

app.post('/api/flood/predictions/run', authenticateUser, requireAdmin, limiters.control, async (req, res, next) => {
  try {
    const stationId = String(req.body?.station_id || DEFAULT_STATION_ID).slice(0, 128);
    let reading = null;
    if (supabase) {
      const { data } = await supabase
        .from('flood_telemetry')
        .select('*')
        .eq('station_id', stationId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      reading = data || null;
    }
    if (!reading) {
      reading = await dbGet(
        'SELECT * FROM flood_telemetry WHERE station_id = ? ORDER BY id DESC LIMIT 1',
        [stationId],
      );
    }
    if (!reading) {
      return res.status(404).json({ error: 'No flood telemetry exists for this station yet' });
    }

    const status = modelInfo();
    let result = status.trained ? runTrainedPrediction(reading) : null;
    let persisted = false;
    if (result) {
      await savePredictionRows(stationId, result, reading.id || null);
      persisted = true;
    } else {
      result = {
        ...notTrainedResponse(stationId, reading.sensor_timestamp || reading.created_at),
        input_snapshot: reading,
      };
      await savePredictionRows(stationId, result, reading.id || null);
    }
    res.json({ success: true, persisted, ...result });
  } catch (error) {
    next(error);
  }
});

async function queryAlertsHandler(req, res, next) {
  try {
    const wantsPaginated =
      req.query.page !== undefined ||
      req.query.limit !== undefined ||
      req.query.paginated === 'true';
    const days = req.query.days === undefined ? 30 : Number(req.query.days);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      return res.status(400).json({ error: 'days must be an integer between 1 and 365' });
    }
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    if (!Number.isInteger(page) || page < 1) {
      return res.status(400).json({ error: 'page must be a positive integer' });
    }
    const limit = req.query.limit === undefined ? (wantsPaginated ? 100 : 500) : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return res.status(400).json({ error: 'limit must be an integer between 1 and 500' });
    }
    const since = new Date(Date.now() - days * 86400 * 1000).toISOString();
    const riskLevel = req.query.risk_level ? String(req.query.risk_level).toUpperCase().slice(0, 16) : null;
    const stationId = req.query.station_id ? String(req.query.station_id).slice(0, 128) : null;
    const hazardType = req.query.hazard_type ? String(req.query.hazard_type).toLowerCase().slice(0, 24) : null;
    const offset = (page - 1) * limit;

    let items = [];
    let total = 0;

    if (supabase && IS_PRODUCTION) {
      let query = supabase
        .from('flood_alerts')
        .select('*', { count: 'exact' })
        .gte('issued_at', since)
        .order('issued_at', { ascending: false })
        .range(offset, offset + limit - 1);
      if (riskLevel) query = query.eq('risk_level', riskLevel);
      if (stationId) query = query.eq('station_id', stationId);
      if (hazardType) query = query.eq('hazard_type', hazardType);
      const { data, count, error } = await query;
      if (error) throw error;
      items = data || [];
      total = Number.isInteger(count) ? count : items.length;
    } else {
      const clauses = ['issued_at >= ?'];
      const params = [since];
      if (riskLevel) {
        clauses.push('upper(risk_level) = ?');
        params.push(riskLevel);
      }
      if (stationId) {
        clauses.push('station_id = ?');
        params.push(stationId);
      }
      if (hazardType) {
        clauses.push("coalesce(hazard_type, 'flood') = ?");
        params.push(hazardType);
      }
      const where = clauses.join(' AND ');
      const countRow = await dbGet(`SELECT COUNT(*) AS total FROM flood_alerts WHERE ${where}`, params);
      total = countRow ? Number(countRow.total) : 0;
      const rawRows = await dbAll(
        `SELECT * FROM flood_alerts WHERE ${where} ORDER BY issued_at DESC LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      );
      items = rawRows.map((r) => ({
        ...r,
        alert_params: (() => {
          try {
            return typeof r.alert_params === 'string' ? JSON.parse(r.alert_params) : r.alert_params || {};
          } catch {
            return {};
          }
        })(),
      }));
    }

    res.setHeader('X-Total-Count', String(total));
    res.setHeader('X-Window-Days', String(days));

    if (!wantsPaginated) {
      return res.json(items);
    }
    const totalPages = Math.max(1, Math.ceil(total / limit));
    res.json({
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        days,
        since,
        hasMore: page < totalPages,
      },
    });
  } catch (error) {
    next(error);
  }
}

app.get('/api/flood/alerts', queryAlertsHandler);
app.get('/api/alerts', queryAlertsHandler);

/* -------------------------------------------------------------------------- */
/* Phase-2 R1: Regional Environmental Data Fusion (Weather + River + USGS EQ) */
/* -------------------------------------------------------------------------- */
app.get('/api/environment/fusion', async (req, res, next) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const snapshot = await envData.getRegionalSnapshot({ forceRefresh, stationState });
    res.json(snapshot);
  } catch (error) {
    next(error);
  }
});

app.get('/api/environment/weather', async (req, res, next) => {
  try {
    res.json(await envData.getWeather({ forceRefresh: req.query.refresh === 'true' }));
  } catch (error) {
    next(error);
  }
});

app.get('/api/environment/river', async (req, res, next) => {
  try {
    const forecast = await envData.getRiverForecast({ forceRefresh: req.query.refresh === 'true' });
    res.json({
      forecast,
      station: stationState,
      provenance_note:
        'River discharge forecast is Open-Meteo GloFAS v4 (modelled). Station water level is simulated Renode/cloud telemetry. No verified live CWC water-level gauge feed is connected.',
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/environment/earthquakes', async (req, res, next) => {
  try {
    const days = req.query.days === undefined ? 30 : Number(req.query.days);
    const radiusKm = req.query.radius_km === undefined ? 350 : Number(req.query.radius_km);
    res.json(await envData.getEarthquakes({ forceRefresh: req.query.refresh === 'true', days, radiusKm }));
  } catch (error) {
    next(error);
  }
});

app.post('/api/environment/refresh', authenticateUser, requireAdmin, limiters.control, async (req, res, next) => {
  try {
    const snapshot = await envData.getRegionalSnapshot({ forceRefresh: true, stationState });
    res.json({ refreshed: true, ...snapshot });
  } catch (error) {
    next(error);
  }
});

/* -------------------------------------------------------------------------- */
/* Phase-2 R1.2: Monitoring Zones & In-Memory Location-Targeted Alerts        */
/* -------------------------------------------------------------------------- */
app.get('/api/alert-zones', async (req, res, next) => {
  try {
    const zones = await getActiveAlertZones();
    res.json({ zones });
  } catch (error) {
    next(error);
  }
});

app.post('/api/alert-zones', authenticateUser, requireAdmin, limiters.control, async (req, res, next) => {
  try {
    const b = req.body || {};
    const zoneCode = String(b.zone_code || '').trim().toUpperCase().slice(0, 64);
    const name = String(b.name || '').trim().slice(0, 128);
    const centerLat = Number(b.center_lat);
    const centerLng = Number(b.center_lng);
    const radiusKm = Number(b.radius_km);
    if (!zoneCode || !name) {
      return res.status(400).json({ error: 'zone_code and name are required' });
    }
    if (!Number.isFinite(centerLat) || centerLat < -90 || centerLat > 90) {
      return res.status(400).json({ error: 'center_lat must be between -90 and 90' });
    }
    if (!Number.isFinite(centerLng) || centerLng < -180 || centerLng > 180) {
      return res.status(400).json({ error: 'center_lng must be between -180 and 180' });
    }
    if (!Number.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > 500) {
      return res.status(400).json({ error: 'radius_km must be between 0 and 500' });
    }
    const stationId = b.station_id ? String(b.station_id).slice(0, 128) : 'ENVIRO-001';
    const hazardTypes = Array.isArray(b.hazard_types)
      ? b.hazard_types.filter((h) => h === 'flood' || h === 'earthquake')
      : ['flood', 'earthquake'];

    await dbRun(
      `INSERT INTO alert_zones (zone_code, name, region_id, center_lat, center_lng, radius_km, station_id, hazard_types, active, updated_at)
       VALUES (?, ?, 'east-godavari', ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(zone_code) DO UPDATE SET
         name = excluded.name,
         center_lat = excluded.center_lat,
         center_lng = excluded.center_lng,
         radius_km = excluded.radius_km,
         station_id = excluded.station_id,
         hazard_types = excluded.hazard_types,
         updated_at = excluded.updated_at`,
      [zoneCode, name, centerLat, centerLng, radiusKm, stationId, JSON.stringify(hazardTypes), new Date().toISOString()],
    );
    res.json({
      success: true,
      zone: { zone_code: zoneCode, name, center_lat: centerLat, center_lng: centerLng, radius_km: radiusKm, station_id: stationId, hazard_types: hazardTypes },
    });
  } catch (error) {
    next(error);
  }
});

// Privacy-preserving: caller coordinates are evaluated in memory only and NEVER persisted or logged.
app.post('/api/alerts/match-location', limiters.general, async (req, res, next) => {
  try {
    const b = req.body || {};
    const hasLat = typeof b.lat === 'number' && Number.isFinite(b.lat);
    const hasLng = typeof b.lng === 'number' && Number.isFinite(b.lng);
    if (hasLat !== hasLng) {
      return res.status(400).json({ error: 'lat and lng must be provided together' });
    }
    if (hasLat && (b.lat < -90 || b.lat > 90 || b.lng < -180 || b.lng > 180)) {
      return res.status(400).json({ error: 'lat/lng out of valid bounds' });
    }
    const language = ['en', 'te', 'hi'].includes(b.language) ? b.language : 'en';
    const userCoords = hasLat ? { lat: b.lat, lng: b.lng } : null;
    const zones = await getActiveAlertZones();
    const since = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
    const rows = await dbAll(
      `SELECT id, station_id, risk_level, severity, title, message, alert_code, alert_params, hazard_type, dedup_key, trace_id, issued_at
       FROM flood_alerts WHERE issued_at >= ? AND active = 1 ORDER BY issued_at DESC LIMIT 200`,
      [since],
    );
    const deliveredAt = new Date().toISOString();
    const matched = [];
    let excludedCount = 0;

    for (const row of rows) {
      const m = matchAlertToLocation(row, userCoords, zones);
      if (m.matched) {
        const latencyMs = Math.max(0, Date.parse(deliveredAt) - Date.parse(row.issued_at || deliveredAt));
        let parsedParams = {};
        try {
          parsedParams = typeof row.alert_params === 'string' ? JSON.parse(row.alert_params) : row.alert_params || {};
        } catch {
          parsedParams = {};
        }
        matched.push({
          ...row,
          alert_params: parsedParams,
          trace_id: row.trace_id || parsedParams.trace_id || null,
          triggered_at: parsedParams.triggered_at || row.issued_at || null,
          match_reason: m.match_reason,
          zone_code: m.zone_code,
          distance_band: m.distance_band,
          delivered_at: deliveredAt,
          latency_ms: Number.isFinite(latencyMs) ? latencyMs : 0,
        });
      } else {
        excludedCount += 1;
      }
    }

    res.json({
      location_permission: userCoords ? 'granted' : 'ungranted',
      language,
      matched_count: matched.length,
      excluded_count: excludedCount,
      zones_checked: zones.length,
      delivered_at: deliveredAt,
      alerts: matched,
    });
  } catch (error) {
    next(error);
  }
});

/* -------------------------------------------------------------------------- */
/* Phase-2 R2: Unified proxy & live-data fusion with East Godavari risk-engine */
/* -------------------------------------------------------------------------- */
const RISK_ENGINE_TIMEOUT_MS = 25000;
let cachedRiskMetadata = null;
let cachedRiskMetadataAt = 0;

async function fetchRiskEngineJson(targetPath, { method = 'GET', body, timeoutMs = RISK_ENGINE_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const opts = {
      method,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
    };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      opts.body = JSON.stringify(body);
    }
    const upstream = await fetch(`${RISK_ENGINE_URL}${targetPath}`, opts);
    const text = await upstream.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (!upstream.ok) {
      const err = new Error(json?.detail || json?.error || `Risk Engine returned HTTP ${upstream.status}`);
      err.status = upstream.status;
      err.payload = json;
      throw err;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function getRiskEngineMetadata() {
  if (cachedRiskMetadata && Date.now() - cachedRiskMetadataAt < 10 * 60 * 1000) {
    return cachedRiskMetadata;
  }
  const meta = await fetchRiskEngineJson('/api/risk/metadata');
  cachedRiskMetadata = meta;
  cachedRiskMetadataAt = Date.now();
  return meta;
}

app.get('/api/environment/prediction', async (req, res, next) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const includeScenarios = req.query.include_scenarios !== 'false';
    const targetDate = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : null;

    const featureBundle = await envData.getModelFeatures({ forceRefresh, targetDate });
    const weather = featureBundle.weather || {};
    const river = featureBundle.river || {};
    const weatherSummary = {
      temperature_c: weather.temperature_c ?? null,
      temperature_mean_c: featureBundle.features.temperature_mean_c ?? null,
      rainfall_current_mm_h: weather.rainfall_intensity_mm_h ?? null,
      rainfall_today_mm: weather.rainfall_24h_mm ?? featureBundle.features.precipitation_mm ?? null,
      rain_3d_mm: featureBundle.features.rain_3d_mm ?? null,
      rain_7d_mm: featureBundle.features.rain_7d_mm ?? null,
      humidity_pct: weather.humidity_pct ?? null,
      soil_moisture_0_7_m3_m3: featureBundle.features.soil_moisture_0_7 ?? weather.soil_moisture_0_7_m3_m3 ?? null,
      soil_moisture_7_28_m3_m3: featureBundle.features.soil_moisture_7_28 ?? weather.soil_moisture_7_28_m3_m3 ?? null,
      condition_label: weather.condition_label ?? null,
      source: weather.source || 'open-meteo',
      fetch_status: weather.fetch_status || weather.data_status || 'UNAVAILABLE',
      data_status: weather.data_status || 'UNAVAILABLE',
      persistence_status: weather.persistence_status || 'NOT_CONFIGURED',
      persistence_error: weather.persistence_error || null,
      observed_at: weather.observed_at || null,
      retrieved_at: weather.retrieved_at || null,
      error: weather.error || null,
    };
    const riverSummary = {
      station_id: river.station_id || 'GLOFAS-DOWLAISWARAM',
      station_name: river.station_name || 'Godavari near Dowlaiswaram (GloFAS v4 grid)',
      river_discharge_m3_s: featureBundle.features.river_discharge_m3s ?? river.river_discharge_m3_s ?? null,
      river_discharge_change_3d_m3s:
        featureBundle.features.river_discharge_change_3d_m3s ?? river.river_discharge_change_3d_m3s ?? null,
      river_water_level_m: null,
      river_level_status: 'UNAVAILABLE',
      river_level_note:
        'No verified live CWC water-level gauge (m) is connected. GloFAS v4 discharge (m3/s) is never converted into water level (m).',
      measurement_timestamp: river.measurement_timestamp || null,
      measurement_date: river.measurement_date || featureBundle.target_date || null,
      source: river.source || 'open-meteo-glofas',
      fetch_status: river.fetch_status || river.data_status || 'UNAVAILABLE',
      data_status: river.data_status || 'UNAVAILABLE',
      persistence_status: river.persistence_status || 'NOT_CONFIGURED',
      persistence_error: river.persistence_error || null,
      retrieved_at: river.retrieved_at || null,
      error: river.error || null,
    };

    const basePayload = {
      prediction_engine: 'east-godavari-risk-engine',
      district: 'East Godavari',
      risk_engine_url: RISK_ENGINE_URL,
      forecast_date: featureBundle.target_date,
      inputs: featureBundle.features,
      units: featureBundle.units,
      river_water_level_m: null,
      river_level_status: 'UNAVAILABLE',
      river_level_note: riverSummary.river_level_note,
      provenance: featureBundle.sources,
      weather_summary: weatherSummary,
      river_summary: riverSummary,
      generated_at: new Date().toISOString(),
    };

    if (!featureBundle.complete) {
      return res.json({
        ...basePayload,
        status: 'MISSING_INPUTS',
        model_available: null,
        missing_fields: featureBundle.missing,
        invalid_fields: featureBundle.invalid,
        prediction: null,
        scenarios: null,
        message:
          'Incomplete live Open-Meteo or GloFAS inputs. Missing features are not fabricated, so no ML probability is computed.',
      });
    }

    let prediction;
    let metadata = null;
    let scenarios = null;
    try {
      const [predRes, metaRes, scenRes] = await Promise.all([
        fetchRiskEngineJson('/api/risk/predict', {
          method: 'POST',
          body: {
            features: featureBundle.features,
            context: 'forecast_input',
            location_id: 'rajamahendravaram',
          },
        }),
        getRiskEngineMetadata().catch(() => null),
        includeScenarios
          ? fetchRiskEngineJson('/api/risk/scenarios', {
              method: 'POST',
              body: { features: featureBundle.features },
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      prediction = predRes;
      metadata = metaRes;
      scenarios = scenRes;
    } catch (err) {
      const isValidationError = err && err.status === 422;
      return res.status(isValidationError ? 422 : 503).json({
        ...basePayload,
        status: isValidationError ? 'INVALID_INPUTS' : 'RISK_ENGINE_UNAVAILABLE',
        model_available: false,
        prediction: null,
        scenarios: null,
        error: isValidationError
          ? err.message
          : `East Godavari Risk Engine is unreachable at ${RISK_ENGINE_URL}.`,
        hint: 'Start risk-engine with: uvicorn risk_engine.api:app --host 127.0.0.1 --port 8010',
      });
    }

    const inputStale =
      weather.data_status === 'STALE' || river.data_status === 'STALE';
    const metaVal = metadata?.validation || null;

    return res.json({
      ...basePayload,
      status: inputStale ? 'STALE_INPUTS' : 'OK',
      model_available: true,
      model: {
        name: metadata?.model_name || 'logistic_regression',
        display_name: metadata?.model_display_name || prediction?.model_name || 'Logistic Regression',
        training_period: metadata?.training_period || null,
        training_rows: metadata?.training_rows ?? null,
        positive_days: metadata?.positive_days ?? null,
        event_count: metadata?.event_count ?? null,
        alert_threshold: metadata?.alert_threshold ?? prediction?.alert_threshold ?? 0.5,
      },
      validation: metaVal
        ? {
            loeo_hit_rate: metaVal.loeo_hit_rate ?? null,
            loeo_events_detected: metaVal.loeo_events_detected ?? null,
            loeo_events_total: metadata?.event_count ?? null,
            loeo_false_positive_rate: metaVal.loeo_false_positive_rate ?? null,
            chronological_hit_rate: metaVal.chronological_hit_rate ?? null,
            chronological_roc_auc: metaVal.chronological_roc_auc ?? null,
            chronological_false_positive_rate: metaVal.chronological_false_positive_rate ?? null,
            target_hit_rate: 0.7,
            note:
              metadata.target_note ||
              'Both Leave-One-Event-Out (LOEO) and chronological 2023-2024 holdout results are reported honestly.',
          }
        : null,
      prediction,
      scenarios,
      disclaimer:
        prediction?.disclaimer ||
        metadata?.disclaimer ||
        'Research model, not an official flood warning. Follow CWC and APSDMA advisories.',
    });
  } catch (error) {
    next(error);
  }
});

async function proxyToRiskEngine(req, res, targetPath) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RISK_ENGINE_TIMEOUT_MS);
  try {
    const queryIdx = req.originalUrl.indexOf('?');
    const qs = queryIdx >= 0 ? req.originalUrl.slice(queryIdx) : '';
    const url = `${RISK_ENGINE_URL}${targetPath}${qs}`;
    const opts = {
      method: req.method,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      opts.body = JSON.stringify(req.body || {});
    }
    const upstream = await fetch(url, opts);
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
    return res.send(text);
  } catch {
    return res.status(503).json({
      error: 'East Godavari risk-engine is unavailable',
      risk_engine_url: RISK_ENGINE_URL,
      hint: 'Start risk-engine with: uvicorn risk_engine.api:app --host 127.0.0.1 --port 8010',
    });
  } finally {
    clearTimeout(timer);
  }
}

app.get('/api/risk/metadata', (req, res) => void proxyToRiskEngine(req, res, '/api/risk/metadata'));
app.get('/api/risk/inputs', (req, res) => void proxyToRiskEngine(req, res, '/api/risk/inputs'));
app.get('/api/risk/validation', (req, res) => void proxyToRiskEngine(req, res, '/api/risk/validation'));
app.get('/api/risk/locations', (req, res) => void proxyToRiskEngine(req, res, '/api/risk/locations'));
app.get('/api/risk/evacuation', (req, res) => void proxyToRiskEngine(req, res, '/api/risk/evacuation'));
app.get('/api/risk/history', (req, res) => void proxyToRiskEngine(req, res, '/api/risk/history'));
app.post('/api/risk/predict', (req, res) => void proxyToRiskEngine(req, res, '/api/risk/predict'));
app.post('/api/risk/scenarios', (req, res) => void proxyToRiskEngine(req, res, '/api/risk/scenarios'));
app.post('/api/assistant/chat', (req, res) => void proxyToRiskEngine(req, res, '/api/assistant/chat'));

// Control Endpoint to command Renode via Serial Bridge
app.post('/api/control', authenticateUser, requireAdmin, limiters.control, async (req, res) => {
  if (IS_PRODUCTION) {
    return res.status(501).json({ error: 'Renode controls are disabled in production' });
  }
  const result = await forwardControlToBridge(req.body || {});
  let bridgeResponse;
  try {
    bridgeResponse = JSON.parse(result.body);
  } catch {
    return res.status(502).json({ success: false, error: 'Serial bridge returned an invalid response' });
  }
  if (result.statusCode < 200 || result.statusCode >= 300 || bridgeResponse.status !== 'ok') {
    const statusCode = result.statusCode >= 400 ? result.statusCode : 503;
    return res.status(statusCode).json({
      success: false,
      error: bridgeResponse.message || 'Serial bridge could not deliver the command to Renode',
      status: bridgeResponse.status || 'error',
    });
  }
  res.json({ success: true, status: 'ok', connected: bridgeResponse.connected });
});

wss.on('connection', (ws, req) => {
  const origin = req.headers.origin;
  if (origin && !allowedCorsOrigins.has(origin)) {
    ws.close(1008, 'Origin not allowed');
    return;
  }
  console.log('Frontend connected to local websocket');
  ws.on('message', async (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      ws.send(JSON.stringify({ type: 'error', error: 'Invalid JSON message' }));
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'subscribe_alerts') {
      const hasLat = typeof message.lat === 'number' && Number.isFinite(message.lat);
      const hasLng = typeof message.lng === 'number' && Number.isFinite(message.lng);
      const validPair = hasLat === hasLng;
      const inRange =
        !hasLat ||
        (message.lat >= -90 && message.lat <= 90 && message.lng >= -180 && message.lng <= 180);
      if (!validPair || !inRange) {
        ws.send(JSON.stringify({ type: 'error', error: 'Invalid subscription coordinates' }));
        return;
      }
      const language = ['en', 'te', 'hi'].includes(message.language) ? message.language : 'en';
      alertSubscribers.set(ws, {
        lat: hasLat ? message.lat : null,
        lng: hasLng ? message.lng : null,
        language,
        recipientId:
          typeof message.recipient_id === 'string' && message.recipient_id.trim()
            ? message.recipient_id.trim().slice(0, 64)
            : null,
      });
      ws.send(
        JSON.stringify({
          type: 'subscribed',
          language,
          location_permission: hasLat ? 'granted' : 'ungranted',
        }),
      );
      return;
    }
    if (message.type === 'alert_ack') {
      const traceId = typeof message.trace_id === 'string' ? message.trace_id.slice(0, 64) : null;
      if (!traceId) {
        ws.send(JSON.stringify({ type: 'error', error: 'trace_id is required' }));
        return;
      }
      const ackedAt = new Date().toISOString();
      try {
        await dbRun('UPDATE alert_deliveries SET acked_at = ? WHERE trace_id = ?', [ackedAt, traceId]);
      } catch (error) {
        console.error('[ALERTS] Delivery ack write failed:', error.message);
      }
      ws.send(JSON.stringify({ type: 'alert_acknowledged', trace_id: traceId, acked_at: ackedAt }));
    }
  });
  ws.on('close', () => {
    alertSubscribers.delete(ws);
  });
});

// R4 routes: authentication events, own profile, private locations, SOS,
// admin user management and admin audit logs.
registerR4Routes(app, { limiters, authenticateUser, requireAdmin });

// Test-only graceful shutdown so coverage tools can flush V8 coverage from a
// spawned server. Never enabled outside NODE_ENV=test with explicit opt-in.
if (process.env.NODE_ENV === 'test' && process.env.ENVIROSHIELD_TEST_SHUTDOWN === '1') {
  app.post('/api/__test__/shutdown', (req, res) => {
    res.json({ status: 'shutting_down' });
    setImmediate(() => {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      wss.close();
      server.close(() => {
        db.close(() => process.exit(0));
      });
      setTimeout(() => process.exit(0), 1500).unref();
    });
  });
}

app.use('/api', (req, res) => {
  res.status(404).json(errorPayload('NOT_FOUND', 'API endpoint not found'));
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  let statusCode = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Internal server error';
  let details;

  if (error instanceof AppError) {
    statusCode = error.status;
    code = error.code;
    message = error.message;
    details = error.details;
  } else if (error && error.type === 'entity.parse.failed') {
    statusCode = 400;
    code = 'INVALID_JSON';
    message = 'Invalid JSON body';
  } else if (error && error.type === 'entity.too.large') {
    statusCode = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body is too large';
  } else if (Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
    statusCode = error.status;
    code = 'BAD_REQUEST';
    message = 'Invalid request';
  } else if (error && error.code === 'SQLITE_ERROR') {
    statusCode = 500;
    code = 'STORAGE_UNAVAILABLE';
    message = 'Storage is unavailable';
  }

  if (statusCode >= 500) {
    const safeDetail = error && error.code ? String(error.code).slice(0, 64) : 'unexpected_error';
    console.error('[HTTP] Request failed:', code, safeDetail);
  }
  res.status(statusCode).json(errorPayload(code, message, details));
});

const PORT = process.env.PORT === undefined ? 3001 : Number(process.env.PORT);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}
server.on('error', (error) => {
  console.error('[HTTP] Backend server failed:', error.message);
  process.exit(1);
});
server.listen(PORT, () => {
  console.log(`EnviroShield flood backend running on port ${PORT}`);
});

module.exports = { validateFloodTelemetry, normalizeFloodPayload, uuidOrNull };
