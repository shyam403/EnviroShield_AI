const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const { WebSocketServer } = require('ws');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { createClient } = require('@supabase/supabase-js');
const {
  SENSOR_THRESHOLDS,
  classifySensorRisk,
  normalizeRiskLabel,
  isRecognisedRiskLabel,
} = require('./risk-thresholds.generated.js');
const envCandidates = [
  path.resolve(__dirname, '.env'),
  path.resolve(__dirname, '..', '.env'),
];
const envPath = envCandidates.find(candidate => fs.existsSync(candidate));
if (envPath) {
  require('dotenv').config({ path: envPath });
}

// R4 security modules (loaded after .env so rate limits and keys are ready).
const { AppError, errorPayload } = require('./errors');
const { authenticateUser, requireAdmin } = require('./auth');
const { createLimiters } = require('./rate-limit');
const { registerR4Routes } = require('./r4-routes');

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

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

const DEFAULT_SENSOR_STATE = {
  temperature: 28.4,
  humidity: 67.5,
  waterLevel: 42,
  rainfall: 12.2,
  pressure: 1008.5,
  soilMoisture: 61.5,
  mode: 'AUTO',
  floodRisk: 'LOW',
  timestamp: new Date().toISOString(),
  source: 'simulation'
};

let sensorState = { ...DEFAULT_SENSOR_STATE };
let latestTelemetryAt = null;

// The frontend dev server runs on :8080 (see README/RUNBOOK), and the Android
// build of the same frontend calls from the Capacitor app origin.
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
    .map(origin => origin.trim())
    .filter(Boolean)
);

if (allowedCorsOrigins.has('*')) {
  throw new Error('CORS_ORIGINS must contain explicit origins; wildcard origins are not allowed.');
}

app.disable('x-powered-by');
// Never trust client-spoofed X-Forwarded-For headers for rate limiting or logs.
app.set('trust proxy', false);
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
// Generous baseline limit for all API routes; health checks are skipped.
app.use('/api', limiters.general);

function sanitizeNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function validateTelemetryPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'Telemetry payload must be a JSON object';
  }
  if (typeof payload.device_id !== 'string' || !payload.device_id.trim() || payload.device_id.length > 128) {
    return 'device_id must be a non-empty string of at most 128 characters';
  }

  const numericFields = [
    ['water_distance_cm', 'waterLevel', 0, 200],
    ['earthquake_level', 'earthquakeLevel', 0, 100],
    ['air_quality', 'airQuality', 0, 100],
    ['water_quality', 'waterQuality', 0, 100],
  ];
  for (const [field, alias, minimum, maximum] of numericFields) {
    const value = payload[field] ?? payload[alias];
    if (value === undefined) continue;
    if ((typeof value !== 'number' && typeof value !== 'string') ||
        (typeof value === 'string' && !value.trim())) {
      return `${field} must be a number between ${minimum} and ${maximum}`;
    }
    const number = Number(value);
    if (!Number.isFinite(number) || number < minimum || number > maximum) {
      return `${field} must be a number between ${minimum} and ${maximum}`;
    }
  }

  if (payload.created_at !== undefined &&
      (typeof payload.created_at !== 'string' || payload.created_at.length > 64 ||
        Number.isNaN(Date.parse(payload.created_at)))) {
    return 'created_at must be a valid date string';
  }

  for (const field of ['flood_risk', 'earthquake_risk', 'air_risk', 'water_risk', 'mode']) {
    if (payload[field] !== undefined &&
        (typeof payload[field] !== 'string' || payload[field].length > 32)) {
      return `${field} must be a string of at most 32 characters`;
    }
  }

  // Supplied risk labels are diagnostic only; classifications are always
  // recomputed from the numeric readings. An unrecognised label is reported and
  // normalised to MEDIUM, never to SAFE.
  for (const field of ['flood_risk', 'earthquake_risk', 'air_risk', 'water_risk']) {
    const label = payload[field];
    if (label === undefined) continue;
    if (!isRecognisedRiskLabel(label)) {
      console.warn(
        `[TELEMETRY] Unrecognised ${field} label "${label}"; treating it as ${normalizeRiskLabel(label)}`
      );
    }
  }

  return null;
}

function updateSensorState(payload = {}, source = 'renode') {
  // waterLevel carries the flood clearance in cm (lower is worse). The field name
  // is kept for API compatibility; it is never read as a water height.
  const waterClearanceCm = sanitizeNumber(payload.waterLevel, sensorState.waterLevel);
  const nextState = {
    temperature: sanitizeNumber(payload.temperature, sensorState.temperature),
    humidity: sanitizeNumber(payload.humidity, sensorState.humidity),
    waterLevel: waterClearanceCm,
    rainfall: sanitizeNumber(payload.rainfall, sensorState.rainfall),
    pressure: sanitizeNumber(payload.pressure, sensorState.pressure),
    soilMoisture: sanitizeNumber(payload.soilMoisture, sensorState.soilMoisture),
    mode: payload.mode || sensorState.mode,
    // Classifications are always recomputed from the numeric reading.
    floodRisk: classifySensorRisk('flood', waterClearanceCm) || 'MEDIUM',
    timestamp: new Date().toISOString(),
    source: source || sensorState.source
  };

  sensorState = nextState;
  broadcast('sensor_state', sensorState);
  return sensorState;
}

function normalizeTelemetryPayload(raw = {}) {
  const numericWater = sanitizeNumber(raw.water_distance_cm ?? raw.waterLevel, sensorState.waterLevel);
  const numericRain = sanitizeNumber(raw.rainfall, sensorState.rainfall);
  const numericPressure = sanitizeNumber(raw.pressure, sensorState.pressure);
  const numericSoil = sanitizeNumber(raw.soilMoisture, sensorState.soilMoisture);
  const numericTemp = sanitizeNumber(raw.temperature, sensorState.temperature);
  const numericHumidity = sanitizeNumber(raw.humidity, sensorState.humidity);
  const numericEarthquake = sanitizeNumber(raw.earthquake_level ?? raw.earthquakeLevel, 0);
  const numericAir = sanitizeNumber(raw.air_quality ?? raw.airQuality, 70);
  const numericWaterQuality = sanitizeNumber(raw.water_quality ?? raw.waterQuality, 80);

  // Rainfall, soil moisture and humidity are not measured by the node and are
  // deliberately not used to classify flood risk.
  return {
    device_id: raw.device_id || 'ENVIRO-001',
    temperature: numericTemp,
    humidity: numericHumidity,
    waterLevel: numericWater,
    rainfall: numericRain,
    pressure: numericPressure,
    soilMoisture: numericSoil,
    earthquakeLevel: numericEarthquake,
    airQuality: numericAir,
    waterQuality: numericWaterQuality,
    mode: String(raw.mode || sensorState.mode).toUpperCase(),
    floodRisk: classifySensorRisk('flood', numericWater) || 'MEDIUM',
    earthquakeRisk: classifySensorRisk('earthquake', numericEarthquake) || 'MEDIUM',
    airRisk: classifySensorRisk('air', numericAir) || 'MEDIUM',
    waterRisk: classifySensorRisk('water', numericWaterQuality) || 'MEDIUM',
    timestamp: raw.timestamp || new Date().toISOString(),
    source: raw.source || 'renode'
  };
}

function toSupabaseRow(raw = {}) {
  const deviceId = String(raw.device_id || 'ENVIRO-001');
  const waterDistanceCm = Number(raw.water_distance_cm ?? raw.waterLevel ?? 0);
  const earthquakeLevelValue = Number(raw.earthquake_level ?? raw.earthquakeLevel ?? 0);
  const airQualityValue = Number(raw.air_quality ?? raw.airQuality ?? 70);
  const waterQualityValue = Number(raw.water_quality ?? raw.waterQuality ?? 80);
  // Every label is derived from its own numeric reading. A label is never taken
  // from the client and never inferred from a different sensor.
  const floodRiskValue = classifySensorRisk('flood', waterDistanceCm) || 'MEDIUM';
  const earthquakeRiskValue = classifySensorRisk('earthquake', earthquakeLevelValue) || 'MEDIUM';
  const airRiskValue = classifySensorRisk('air', airQualityValue) || 'MEDIUM';
  const waterRiskValue = classifySensorRisk('water', waterQualityValue) || 'MEDIUM';
  const modeValue = String(raw.mode || 'AUTO').toUpperCase();
  const createdAtValue = raw.created_at || raw.timestamp || new Date().toISOString();

  return {
    device_id: deviceId,
    water_distance_cm: waterDistanceCm,
    flood_risk: floodRiskValue,
    earthquake_level: earthquakeLevelValue,
    earthquake_risk: earthquakeRiskValue,
    air_quality: airQualityValue,
    air_risk: airRiskValue,
    water_quality: waterQualityValue,
    water_risk: waterRiskValue,
    mode: modeValue,
    created_at: new Date(createdAtValue).toISOString(),
  };
}

async function persistTelemetryToSupabase(rawTelemetry = {}) {
  if (!supabase) {
    return null;
  }

  const row = toSupabaseRow(rawTelemetry);

  console.log('[SUPABASE] Inserting telemetry row for device:', row.device_id);
  const { data, error } = await supabase
    .from('sensor_telemetry')
    .insert([row])
    .select();

  if (error) {
    const safeMessage = error.message || 'Unknown Supabase insert error';
    console.error('[SUPABASE] Insert failed:', safeMessage);
    throw new Error(safeMessage);
  }

  console.log('[SUPABASE] Insert successful for device:', row.device_id);
  return data;
}

function forwardControlToBridge(payload) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload || {});
    const req = http.request({
      hostname: '127.0.0.1',
      port: 3002,
      path: '/command',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 3000
    }, (res) => {
      let responseBody = '';
      res.on('data', chunk => responseBody += chunk);
      res.on('end', () => resolve({ statusCode: res.statusCode, body: responseBody }));
    });

    req.on('error', () => resolve({ statusCode: 503, body: '{"status":"deferred"}' }));
    req.write(body);
    req.end();
  });
}

// Initialize SQLite database
const SQLITE_DB_PATH = process.env.SQLITE_DB_PATH
  ? path.resolve(process.env.SQLITE_DB_PATH)
  : path.resolve(__dirname, 'local_store.db');
const db = new sqlite3.Database(SQLITE_DB_PATH, (err) => {
  if (err) console.error('Error opening database', err);
  else {
    console.log('Connected to local SQLite database');
    db.run(`CREATE TABLE IF NOT EXISTS telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT,
      water_distance_cm INTEGER,
      flood_risk TEXT,
      earthquake_level INTEGER,
      earthquake_risk TEXT,
      air_quality INTEGER,
      air_risk TEXT,
      water_quality INTEGER,
      water_risk TEXT,
      mode TEXT,
      received_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      synced INTEGER DEFAULT 0
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      severity TEXT,
      title TEXT,
      message TEXT,
      source TEXT,
      issued_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      synced INTEGER DEFAULT 0
    )`);
  }
});

// Broadcast to WebSocket clients
function broadcast(type, data) {
  wss.clients.forEach(client => {
    if (client.readyState === 1 /* WebSocket.OPEN */) {
      client.send(JSON.stringify({ type, data }));
    }
  });
}

// REST Endpoints
app.get('/api/health', async (req, res) => {
  let supabaseStatus = 'not_configured';
  if (supabase) {
    try {
      const { error } = await supabase
        .from('sensor_telemetry')
        .select('device_id')
        .limit(1);
      if (error) {
        console.error('[SUPABASE] Health check failed:', error.message);
        supabaseStatus = 'unavailable';
      } else {
        supabaseStatus = 'connected';
      }
    } catch (error) {
      console.error('[SUPABASE] Health check failed:', error.message || String(error));
      supabaseStatus = 'unavailable';
    }
  }

  res.json({
    status: 'ok',
    backend: 'online',
    supabase: {
      configured: Boolean(supabase),
      status: supabaseStatus,
    },
    bridge: 'unknown',
    renode: 'unknown',
    latestSensorTimestamp: latestTelemetryAt,
    currentMode: sensorState.mode,
    currentFloodRisk: sensorState.floodRisk
  });
});

app.get('/api/sensors', (req, res) => {
  res.json(sensorState);
});

app.post('/api/sensors/manual', authenticateUser, requireAdmin, limiters.control, async (req, res) => {
  if (IS_PRODUCTION) {
    return res.status(501).json({ error: 'Renode controls are disabled in production' });
  }

  const body = req.body || {};
  const updates = {
    temperature: sanitizeNumber(body.temperature, sensorState.temperature),
    humidity: sanitizeNumber(body.humidity, sensorState.humidity),
    waterLevel: sanitizeNumber(body.waterLevel, sensorState.waterLevel),
    rainfall: sanitizeNumber(body.rainfall, sensorState.rainfall),
    pressure: sanitizeNumber(body.pressure, sensorState.pressure),
    soilMoisture: sanitizeNumber(body.soilMoisture, sensorState.soilMoisture),
    mode: 'MANUAL',
    source: 'manual'
  };

  const nextState = updateSensorState(updates, 'manual');

  const syncResult = await forwardControlToBridge({
    action: 'set',
    temperature: nextState.temperature,
    humidity: nextState.humidity,
    waterLevel: nextState.waterLevel,
    rainfall: nextState.rainfall,
    pressure: nextState.pressure,
    soilMoisture: nextState.soilMoisture,
    mode: 'manual'
  });

  res.json({ status: 'ok', sensor: nextState, bridge: syncResult });
});

app.post('/api/sensors/mode', authenticateUser, requireAdmin, limiters.control, async (req, res) => {
  if (IS_PRODUCTION) {
    return res.status(501).json({ error: 'Renode controls are disabled in production' });
  }

  const mode = String(req.body?.mode || 'AUTO').toUpperCase();
  let nextState = { ...sensorState, mode, source: 'manual' };

  if (mode === 'HIGH_FLOOD_RISK') {
    nextState = {
      ...nextState,
      rainfall: 80,
      // Flood clearance in cm: 8 cm is the canonical CRITICAL band. This field is
      // never used to mean a water height.
      waterLevel: 8,
      humidity: 92,
      soilMoisture: 86,
      pressure: 1000,
      source: 'manual'
    };

    await forwardControlToBridge({ action: 'scenario', scenario: 'high_flood_risk' });
  } else if (mode === 'MANUAL') {
    await forwardControlToBridge({ action: 'mode', mode: 'manual' });
  } else {
    await forwardControlToBridge({ action: 'mode', mode: 'auto' });
    nextState = { ...nextState, source: 'simulation' };
  }

  res.json({ status: 'ok', sensor: updateSensorState(nextState, 'manual') });
});

app.post('/api/telemetry', limiters.telemetry, async (req, res) => {
  const t = req.body;

  const validationError = validateTelemetryPayload(t);
  if (validationError) return res.status(400).json({ error: validationError });
  if (IS_PRODUCTION && !supabase) {
    return res.status(503).json({ error: 'Supabase storage is not configured' });
  }

  console.log('[TELEMETRY] Received from serial bridge:', JSON.stringify({
    device_id: t.device_id,
    water_distance_cm: t.water_distance_cm ?? t.waterLevel,
    flood_risk: t.flood_risk ?? t.floodRisk,
    earthquake_level: t.earthquake_level ?? t.earthquakeLevel,
    air_quality: t.air_quality ?? t.airQuality,
    water_quality: t.water_quality ?? t.waterQuality,
    mode: t.mode
  }));

  const normalized = normalizeTelemetryPayload(t);
  const state = updateSensorState({
    temperature: normalized.temperature,
    humidity: normalized.humidity,
    waterLevel: normalized.waterLevel,
    rainfall: normalized.rainfall,
    pressure: normalized.pressure,
    soilMoisture: normalized.soilMoisture,
    mode: normalized.mode,
    floodRisk: normalized.floodRisk,
    source: normalized.source
  }, normalized.source || 'renode');

  // Storage uses only the labels derived from the numeric readings.
  const supabaseTelemetry = {
    device_id: normalized.device_id,
    water_distance_cm: normalized.waterLevel,
    flood_risk: normalized.floodRisk,
    earthquake_level: normalized.earthquakeLevel,
    earthquake_risk: normalized.earthquakeRisk,
    air_quality: normalized.airQuality,
    air_risk: normalized.airRisk,
    water_quality: normalized.waterQuality,
    water_risk: normalized.waterRisk,
    mode: normalized.mode,
    created_at: t.created_at || new Date().toISOString(),
  };

  if (IS_PRODUCTION) {
    try {
      const data = await persistTelemetryToSupabase(supabaseTelemetry);
      const row = data && data[0];
      latestTelemetryAt = supabaseTelemetry.created_at;
      evaluateAlerts(supabaseTelemetry);
      if (row) broadcast('telemetry_update', row);
      return res.json({
        success: true,
        id: row ? row.id : null,
        sensor: state,
        supabase: 'inserted',
      });
    } catch (supabaseError) {
      const detail = supabaseError && supabaseError.message ? supabaseError.message : String(supabaseError);
      console.error('[SUPABASE] Insert failed:', detail);
      return res.status(502).json({
        success: false,
        error: 'Telemetry could not be persisted to Supabase',
      });
    }
  }

  const stmt = db.prepare(`INSERT INTO telemetry
    (device_id, water_distance_cm, flood_risk, earthquake_level, earthquake_risk,
     air_quality, air_risk, water_quality, water_risk, mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  stmt.run([
    supabaseTelemetry.device_id,
    supabaseTelemetry.water_distance_cm,
    supabaseTelemetry.flood_risk,
    supabaseTelemetry.earthquake_level,
    supabaseTelemetry.earthquake_risk,
    supabaseTelemetry.air_quality,
    supabaseTelemetry.air_risk,
    supabaseTelemetry.water_quality,
    supabaseTelemetry.water_risk,
    supabaseTelemetry.mode,
  ], async function (err) {
    if (err) {
      console.error('[LOCAL_DB] Insert failed:', err.message);
      return res.status(500).json({ error: 'Telemetry could not be stored locally' });
    }

    latestTelemetryAt = supabaseTelemetry.created_at;
    const readStmt = db.prepare('SELECT * FROM telemetry WHERE id = ?');
    readStmt.get(this.lastID, (err, row) => {
      if (!err && row) {
        broadcast('telemetry_update', row);
      }
    });

    evaluateAlerts(supabaseTelemetry);

    try {
      await persistTelemetryToSupabase(supabaseTelemetry);

      res.json({
        success: true,
        id: this.lastID,
        sensor: state,
        ...(supabase ? { supabase: 'inserted' } : { cloudSync: 'skipped' }),
      });
    } catch (supabaseError) {
      const detail = supabaseError && supabaseError.message ? supabaseError.message : String(supabaseError);
      console.error('[SUPABASE] Insert failed:', detail);
      return res.json({
        success: true,
        cloudSync: 'failed',
        error: 'Telemetry was stored locally, but cloud sync failed',
        id: this.lastID,
        sensor: state,
      });
    }
  });
});

app.get('/api/telemetry/latest', async (req, res) => {
  if (IS_PRODUCTION) {
    if (!supabase) return res.status(503).json({ error: 'Supabase storage is not configured' });
    try {
      const { data, error } = await supabase
        .from('sensor_telemetry')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return res.json(data || null);
    } catch (error) {
      console.error('[SUPABASE] Latest telemetry query failed:', error.message || String(error));
      return res.status(503).json({ error: 'Telemetry storage is unavailable' });
    }
  }

  db.get('SELECT * FROM telemetry ORDER BY received_at DESC LIMIT 1', (err, row) => {
    if (err) {
      console.error('[LOCAL_DB] Latest telemetry query failed:', err.message);
      res.status(500).json({ error: 'Telemetry storage is unavailable' });
    }
    else res.json(row || null);
  });
});

app.get('/api/telemetry/history', async (req, res) => {
  const hours = req.query.hours === undefined ? 24 : Number(req.query.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
    return res.status(400).json({ error: 'hours must be an integer between 1 and 720' });
  }

  if (IS_PRODUCTION) {
    if (!supabase) return res.status(503).json({ error: 'Supabase storage is not configured' });
    const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    try {
      const { data, error } = await supabase
        .from('sensor_telemetry')
        .select('*')
        .gte('created_at', since)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return res.json(data || []);
    } catch (error) {
      console.error('[SUPABASE] Telemetry history query failed:', error.message || String(error));
      return res.status(503).json({ error: 'Telemetry storage is unavailable' });
    }
  }

  db.all(`SELECT * FROM telemetry WHERE received_at >= datetime('now', '-${hours} hours') ORDER BY received_at ASC`, (err, rows) => {
    if (err) {
      console.error('[LOCAL_DB] Telemetry history query failed:', err.message);
      res.status(500).json({ error: 'Telemetry storage is unavailable' });
    }
    else res.json(rows);
  });
});

app.get('/api/alerts', (req, res) => {
  // Return last 50 alerts
  db.all('SELECT * FROM alerts ORDER BY issued_at DESC LIMIT 50', (err, rows) => {
    if (err) {
      console.error('[LOCAL_DB] Alerts query failed');
      res.status(500).json(errorPayload('STORAGE_UNAVAILABLE', 'Alerts storage is unavailable'));
    } else {
      res.json(rows);
    }
  });
});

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
    return res.status(502).json({
      success: false,
      error: 'Serial bridge returned an invalid response',
    });
  }

  if (result.statusCode < 200 || result.statusCode >= 300 || bridgeResponse.status !== 'ok') {
    const statusCode = result.statusCode >= 400 ? result.statusCode : 503;
    return res.status(statusCode).json({
      success: false,
      error: bridgeResponse.message || 'Serial bridge could not deliver the command to Renode',
      status: bridgeResponse.status || 'error',
    });
  }

  res.json({
    success: true,
    status: 'ok',
    connected: bridgeResponse.connected,
  });
});

// Local Alert Engine
function generateAlert(severity, title, message, source) {
  // Deduplication cooldown: don't insert same alert title within last 5 minutes
  db.get(`SELECT id FROM alerts WHERE title = ? AND issued_at >= datetime('now', '-5 minutes')`, [title], (err, row) => {
    if (!row) {
      db.run(`INSERT INTO alerts (severity, title, message, source) VALUES (?, ?, ?, ?)`,
        [severity, title, message, source], function(err) {
          if (!err) {
            db.get(`SELECT * FROM alerts WHERE id = ?`, [this.lastID], (e, newAlert) => {
              if (newAlert) broadcast('alert_new', newAlert);
            });
          }
      });
    }
  });
}

function evaluateAlerts(t) {
  const source = 'Local Sensor Node ' + t.device_id;
  const waterDistance = Number(t.water_distance_cm);
  const airQuality = Number(t.air_quality);
  const earthquakeLevel = Number(t.earthquake_level);
  const floodRisk = normalizeRiskLabel(t.flood_risk);
  const earthquakeRisk = normalizeRiskLabel(t.earthquake_risk);
  const airRisk = normalizeRiskLabel(t.air_risk);
  const flood = SENSOR_THRESHOLDS.flood;
  const air = SENSOR_THRESHOLDS.air;
  const earthquake = SENSOR_THRESHOLDS.earthquake;

  // Bounds come from shared/risk_thresholds.json via the generated module.
  // Water quality alerting is intentionally deferred to a later phase.
  if ((Number.isFinite(waterDistance) && waterDistance <= flood.highMax) ||
      floodRisk === 'HIGH' || floodRisk === 'CRITICAL') {
    generateAlert('CRITICAL', 'Critical Flood Risk Detected', `Water clearance has dropped to ${waterDistance}cm. Immediate evacuation recommended for low-lying areas.`, source);
  } else if ((Number.isFinite(waterDistance) && waterDistance <= flood.mediumMax) || floodRisk === 'MEDIUM') {
    generateAlert('WARNING', 'Elevated Water Levels', `Water clearance is at ${waterDistance}cm. Monitor local advisories.`, source);
  }

  if ((Number.isFinite(earthquakeLevel) && earthquakeLevel >= earthquake.highMin) ||
      earthquakeRisk === 'HIGH' || earthquakeRisk === 'CRITICAL') {
    generateAlert('CRITICAL', 'Major Seismic Activity Detected', `High-intensity tremors detected (Level ${earthquakeLevel}). Move to open ground away from structures.`, source);
  } else if ((Number.isFinite(earthquakeLevel) && earthquakeLevel >= earthquake.mediumMin) || earthquakeRisk === 'MEDIUM') {
    generateAlert('WARNING', 'Minor Tremors Detected', `Seismic activity logged at Level ${earthquakeLevel}. Be prepared for aftershocks.`, source);
  }

  if ((Number.isFinite(airQuality) && airQuality <= air.highMax) || airRisk === 'HIGH' || airRisk === 'CRITICAL') {
    generateAlert('HIGH', 'Hazardous Air Quality', `Air quality index has fallen to ${airQuality}. Stay indoors and close windows.`, source);
  }
}

// Background Cloud Sync - Placeholder strategy
setInterval(() => {
  // Here we would implement fetching unsynced records and hitting the remote Supabase API
  // Using node-fetch to POST to Supabase securely.
  // For the sake of local performance, the primary DB is this SQLite one.
}, 30000);

wss.on('connection', (ws, req) => {
  const origin = req.headers.origin;
  if (origin && !allowedCorsOrigins.has(origin)) {
    ws.close(1008, 'Origin not allowed');
    return;
  }
  console.log('Frontend connected to local websocket');
});

// R4 routes: authentication events, own profile, private locations, SOS,
// admin user management and admin audit logs.
registerR4Routes(app, { limiters, authenticateUser, requireAdmin });

// Unknown API routes return a consistent JSON 404 (never an HTML page).
app.use('/api', (req, res) => {
  res.status(404).json(errorPayload('NOT_FOUND', 'API endpoint not found'));
});

// Central error handler. Invalid requests never crash the server, and internal
// errors never expose stack traces, SQL errors or secrets.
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
    // Log only a short safe message/code: never request bodies, tokens or coordinates.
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
  console.log(`EnviroShield backend running on port ${PORT}`);
});
