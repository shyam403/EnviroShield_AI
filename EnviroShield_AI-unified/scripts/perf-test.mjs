#!/usr/bin/env node
/**
 * EnviroShield AI reproducible performance test (NFR Section 3).
 *
 * Starts an isolated local stack with deterministic mocked external feeds:
 *   mock Open-Meteo/GloFAS/USGS fixture -> Node backend (temporary SQLite)
 *   -> real East Godavari Risk Engine (FastAPI + trained model artifact).
 *
 * No public API is load-tested and no real notification is sent.
 * Cold-start timings are recorded separately and never mixed into warm averages.
 *
 * Usage (from project root):
 *   node scripts/perf-test.mjs [--duration 3000] [--concurrency 4]
 *
 * Outputs:
 *   NFR-evidence/performance-results.json
 *   NFR-PERFORMANCE-REPORT.md
 * Exits non-zero if a configured acceptance threshold fails.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND_DIR = path.join(ROOT, 'backend');
const RISK_DIR = path.join(ROOT, 'risk-engine');
const EVIDENCE_DIR = path.join(ROOT, 'NFR-evidence');

function argValue(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const DURATION_MS = Math.max(1000, Number(argValue('duration', '3000')) || 3000);
const CONCURRENCY = Math.max(1, Number(argValue('concurrency', '4')) || 4);
const THRESHOLDS = {
  backend_health_p95_ms: Number(argValue('health-p95-ms', '500')),
  fusion_p95_ms: Number(argValue('fusion-p95-ms', '2000')),
  prediction_p95_ms: Number(argValue('prediction-p95-ms', '5000')),
  warm_risk_predict_p95_ms: Number(argValue('risk-p95-ms', '5000')),
  max_error_rate: Number(argValue('max-error-rate', '0.01')),
};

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
    dates.push(new Date(base.getTime() + offset * 86400 * 1000).toISOString().slice(0, 10));
  }
  return dates;
}

function weatherFixture(today) {
  const dates = isoDatesAround(today, 7, 1);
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
    hourly: { time: [`${today}T12:00`], precipitation: [10.0], soil_moisture_0_to_7cm: [0.34] },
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
    daily: { time: dates, river_discharge: [400, 410, 420, 430, 450, 480, 520, 600, 640] },
  };
}

function startMockUpstream(today) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/v1/forecast') return res.end(JSON.stringify(weatherFixture(today)));
    if (url.pathname === '/v1/flood') return res.end(JSON.stringify(riverFixture(today)));
    if (url.pathname === '/fdsnws/event/1/query') {
      return res.end(
        JSON.stringify({
          features: [
            {
              id: 'eq-perf-fixture',
              properties: { mag: 3.2, time: Date.now() - 60_000, place: 'Test fixture' },
              geometry: { coordinates: [82.2, 17.0, 10] },
            },
          ],
        }),
      );
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function riskEnginePython() {
  const envPython = process.env.RISK_ENGINE_PYTHON;
  if (envPython && fs.existsSync(envPython)) return envPython;
  const win = path.join(RISK_DIR, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(win)) return win;
  const nix = path.join(RISK_DIR, '.venv', 'bin', 'python');
  if (fs.existsSync(nix)) return nix;
  return 'python';
}

async function waitForHealth(url, label, timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await sleep(120);
  }
  throw new Error(`${label} did not become healthy at ${url}`);
}

function startRiskEngine(port) {
  const child = spawn(
    riskEnginePython(),
    ['-m', 'uvicorn', 'risk_engine.api:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'warning'],
    { cwd: RISK_DIR, env: { ...process.env, PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout.on('data', (c) => (output += c.toString()));
  child.stderr.on('data', (c) => (output += c.toString()));
  child.getOutput = () => output;
  return child;
}

function startBackend(port, dbPath, upstreamPort, riskPort) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: BACKEND_DIR,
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
      // The isolated load-test instance raises rate limits so 429s do not
      // distort endpoint latency. Production defaults stay unchanged.
      RATE_LIMIT_GENERAL_MAX: '100000',
      RATE_LIMIT_TELEMETRY_MAX: '100000',
      RATE_LIMIT_CONTROL_MAX: '100000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (c) => (output += c.toString()));
  child.stderr.on('data', (c) => (output += c.toString()));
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

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

async function timedFetch(url, options = {}) {
  const started = process.hrtime.bigint();
  try {
    const res = await fetch(url, { ...options, signal: AbortSignal.timeout(options.timeoutMs || 15000) });
    await res.text();
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    return { ms: elapsed, status: res.status, error: null, timeout: false };
  } catch (err) {
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    const isTimeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return { ms: elapsed, status: 0, error: err ? err.message : 'unknown', timeout: isTimeout };
  }
}

async function runLoad(name, url, { method = 'GET', makeBody, concurrency, durationMs, timeoutMs = 15000 }) {
  const latencies = [];
  const statusCounts = {};
  const errors = [];
  let timeouts = 0;
  let sequence = 0;
  const startedAt = Date.now();
  const deadline = startedAt + durationMs;

  const worker = async () => {
    while (Date.now() < deadline) {
      let body;
      if (makeBody) body = JSON.stringify(makeBody(sequence++));
      const result = await timedFetch(url, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body,
        timeoutMs,
      });
      latencies.push(result.ms);
      if (result.status > 0) {
        const key = String(result.status);
        statusCounts[key] = (statusCounts[key] || 0) + 1;
      }
      if (result.timeout) timeouts += 1;
      if (result.error) {
        if (errors.length < 20) errors.push(result.error);
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const wallMs = Date.now() - startedAt;
  latencies.sort((a, b) => a - b);
  const total = latencies.length;
  const failed = total - (statusCounts['200'] || 0) - (statusCounts['201'] || 0);
  const errorRate = total ? failed / total : 1;
  return {
    name,
    method,
    url,
    concurrency,
    duration_ms: wallMs,
    requests: total,
    requests_per_second: Math.round((total / (wallMs / 1000)) * 100) / 100,
    successful_requests: statusCounts['200'] || 0,
    failed_requests: failed,
    error_rate: Math.round(errorRate * 10000) / 10000,
    http_status_distribution: statusCounts,
    timeouts,
    errors_sample: errors,
    latency_ms: {
      average: total ? Math.round((latencies.reduce((a, b) => a + b, 0) / total) * 100) / 100 : null,
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      max: total ? Math.round(latencies[total - 1] * 100) / 100 : null,
    },
  };
}

async function main() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const today = todayInIndia();
  const upstream = await startMockUpstream(today);
  const riskPort = await getFreePort();
  const backendPort = await getFreePort();
  const dbPath = path.join(os.tmpdir(), `enviroshield-perf-${process.pid}-${Date.now()}.db`);
  let riskChild = null;
  let backendChild = null;
  const backendUrl = `http://127.0.0.1:${backendPort}`;
  const riskUrl = `http://127.0.0.1:${riskPort}`;
  const cold = {};

  try {
    riskChild = startRiskEngine(riskPort);
    await waitForHealth(riskUrl, `Risk Engine\n${riskChild.getOutput()}`);

    // Warm feature vector copied from the frozen dataset starter (valid for the model).
    const inputsRes = await fetch(`${riskUrl}/api/risk/inputs`);
    const inputsBody = await inputsRes.json();
    const features = inputsBody.features;
    const predictBody = JSON.stringify({ features, context: 'forecast_input', location_id: 'rajamahendravaram' });

    // COLD risk-engine measurement: first model call after process start (includes model load).
    const coldRisk = await timedFetch(`${riskUrl}/api/risk/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: predictBody,
    });
    cold.risk_engine_first_predict_ms = Math.round(coldRisk.ms * 100) / 100;
    cold.risk_engine_first_predict_status = coldRisk.status;

    // Warm up the model once before warm load tests.
    await timedFetch(`${riskUrl}/api/risk/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: predictBody,
    });

    backendChild = startBackend(backendPort, dbPath, upstream.port, riskPort);
    await waitForHealth(backendUrl, `Backend\n${backendChild.getOutput()}`);

    // Check health before load testing.
    const health = await timedFetch(`${backendUrl}/api/health`);
    if (health.status !== 200) throw new Error(`Backend health check failed: ${health.status}`);
    const riskHealth = await timedFetch(`${riskUrl}/api/health`);
    if (riskHealth.status !== 200) throw new Error(`Risk Engine health check failed: ${riskHealth.status}`);

    // COLD backend measurements (uncached fusion + first regional prediction).
    const coldFusion = await timedFetch(`${backendUrl}/api/environment/fusion?refresh=true`);
    cold.backend_first_fusion_refresh_ms = Math.round(coldFusion.ms * 100) / 100;
    cold.backend_first_fusion_status = coldFusion.status;
    const coldPrediction = await timedFetch(`${backendUrl}/api/environment/prediction?date=${today}&include_scenarios=true`);
    cold.backend_first_prediction_ms = Math.round(coldPrediction.ms * 100) / 100;
    cold.backend_first_prediction_status = coldPrediction.status;

    // Seed one flood alert so alert-history reads have real persisted rows.
    const seed = await timedFetch(`${backendUrl}/api/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        station_id: 'PERF-SEED-01',
        mode: 'TEST',
        rainfall_intensity_mm_h: 60,
        river_water_level_m: 6.5,
        soil_moisture_pct: 85,
        reservoir_level_m: 15,
        sensor_timestamp: new Date().toISOString(),
        source: 'performance-test-synthetic',
        simulation: true,
      }),
    });
    if (seed.status !== 200) throw new Error(`Alert seed failed: ${seed.status}`);

    const load = { concurrency: CONCURRENCY, durationMs: DURATION_MS };
    const results = [];

    results.push(
      await runLoad('Backend GET /api/health', `${backendUrl}/api/health`, load),
    );
    results.push(
      await runLoad('Backend GET /api/environment/fusion (cached)', `${backendUrl}/api/environment/fusion`, load),
    );
    results.push(
      await runLoad(
        'Backend GET /api/environment/prediction (cached feeds, warm Risk Engine)',
        `${backendUrl}/api/environment/prediction?date=${today}&include_scenarios=true`,
        load,
      ),
    );
    results.push(
      await runLoad('Backend POST /api/telemetry (alert creation/processing)', `${backendUrl}/api/telemetry`, {
        ...load,
        method: 'POST',
        makeBody: (seq) => ({
          station_id: `PERF-STATION-${seq % 500}`,
          mode: 'TEST',
          rainfall_intensity_mm_h: 58.5,
          river_water_level_m: seq % 2 === 0 ? 6.4 : 8.5,
          soil_moisture_pct: 86,
          reservoir_level_m: 15.4,
          sensor_timestamp: new Date().toISOString(),
          source: 'performance-test-synthetic',
          simulation: true,
        }),
      }),
    );
    results.push(
      await runLoad(
        'Backend GET /api/flood/alerts (30-day history, paginated)',
        `${backendUrl}/api/flood/alerts?days=30&page=1&limit=20&paginated=true`,
        load,
      ),
    );
    results.push(
      await runLoad('Risk Engine GET /api/health', `${riskUrl}/api/health`, load),
    );
    results.push(
      await runLoad('Risk Engine POST /api/risk/predict (warm)', `${riskUrl}/api/risk/predict`, {
        ...load,
        method: 'POST',
        makeBody: () => ({ features, context: 'forecast_input', location_id: 'rajamahendravaram' }),
      }),
    );

    const byName = Object.fromEntries(results.map((r) => [r.name, r]));
    const p95Check = (name, result, limit) => ({
      name,
      actual: result.latency_ms.p95,
      limit,
      passed:
        result.requests > 0 &&
        result.latency_ms.p95 !== null &&
        result.latency_ms.p95 <= limit,
    });
    const thresholdChecks = [
      p95Check(
        'Backend health p95 <= 500 ms',
        byName['Backend GET /api/health'],
        THRESHOLDS.backend_health_p95_ms,
      ),
      p95Check(
        'Cached regional fusion p95 <= 2000 ms',
        byName['Backend GET /api/environment/fusion (cached)'],
        THRESHOLDS.fusion_p95_ms,
      ),
      p95Check(
        'Backend regional prediction p95 <= 5000 ms',
        byName['Backend GET /api/environment/prediction (cached feeds, warm Risk Engine)'],
        THRESHOLDS.prediction_p95_ms,
      ),
      p95Check(
        'Warm Risk Engine prediction p95 <= 5000 ms',
        byName['Risk Engine POST /api/risk/predict (warm)'],
        THRESHOLDS.warm_risk_predict_p95_ms,
      ),
      ...results.map((r) => ({
        name: `${r.name} error rate <= ${THRESHOLDS.max_error_rate * 100}%`,
        actual: r.error_rate,
        limit: THRESHOLDS.max_error_rate,
        passed: r.requests > 0 && r.error_rate <= THRESHOLDS.max_error_rate,
      })),
    ];
    const passed = thresholdChecks.every((c) => c.passed);

    const machine = {
      os_platform: os.platform(),
      os_release: os.release(),
      os_arch: os.arch(),
      cpu_model: (os.cpus()[0] && os.cpus()[0].model) || 'unknown',
      cpu_logical_cores: os.cpus().length,
      total_ram_gb: Math.round((os.totalmem() / 1024 ** 3) * 100) / 100,
      node_version: process.version,
      python_version: 'risk-engine/.venv Python (see health / runtime)',
      test_kind: 'local single-host synthetic load test with mocked external feeds; not production capacity',
    };

    const report = {
      generated_at: new Date().toISOString(),
      command: `node scripts/perf-test.mjs --duration ${DURATION_MS} --concurrency ${CONCURRENCY}`,
      machine,
      configuration: {
        concurrency: CONCURRENCY,
        duration_ms_per_endpoint: DURATION_MS,
        total_load_endpoints: results.length,
        synthetic_data: true,
        external_calls: 'NONE - local fixture server for weather/GloFAS/USGS',
        notifications_sent: 'NONE - no WebSocket subscribers or external notification channels in this test',
        rate_limits: 'raised only on this isolated temporary backend instance; production defaults unchanged',
      },
      cold_start: cold,
      warm_results: results,
      thresholds: THRESHOLDS,
      threshold_checks: thresholdChecks,
      passed,
      notes: [
        'Cold Risk Engine latency is the first model prediction after process start and is reported separately.',
        'Cold backend fusion/prediction preloads caches and metadata and is excluded from warm averages.',
        'Alert delivery SLA is measured separately by node scripts/alert-sla-test.mjs.',
        'A small laptop/Windows test does not demonstrate production-scale capacity.',
      ],
    };
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'performance-results.json'), JSON.stringify(report, null, 2));

    const mdLines = [
      '# NFR Performance Report',
      '',
      `Generated: ${report.generated_at}`,
      '',
      `Command: \`${report.command}\``,
      '',
      '## Test environment',
      '',
      `- OS: ${machine.os_platform} ${machine.os_release} (${machine.os_arch})`,
      `- CPU: ${machine.cpu_model} (${machine.cpu_logical_cores} logical cores)`,
      `- RAM: ${machine.total_ram_gb} GB`,
      `- Node.js: ${machine.node_version}`,
      `- Load: concurrency ${CONCURRENCY}, duration ${DURATION_MS} ms per endpoint`,
      '- External feeds: local HTTP fixture server (Open-Meteo, GloFAS, USGS mocked). No public API was load-tested.',
      '- Notifications: none (no subscribers / external channels).',
      '- Rate limits: raised only on the isolated temporary backend instance; production defaults are unchanged.',
      '',
      '> This is a single-host local test on a laptop-class machine with synthetic data. It does not prove production-scale capacity or a real-world SMS/WhatsApp delivery SLA.',
      '',
      '## Cold-start measurements (separate from warm averages)',
      '',
      '| Stage | Cold latency (ms) | HTTP status |',
      '|---|---|---|',
      `| Risk Engine first warm-up model prediction | ${cold.risk_engine_first_predict_ms} | ${cold.risk_engine_first_predict_status} |`,
      `| Backend first /api/environment/fusion refresh | ${cold.backend_first_fusion_refresh_ms} | ${cold.backend_first_fusion_status} |`,
      `| Backend first /api/environment/prediction | ${cold.backend_first_prediction_ms} | ${cold.backend_first_prediction_status} |`,
      '',
      '## Warm endpoint results',
      '',
      '| Endpoint | Requests/s | OK | Failed | Err rate | p50 ms | p95 ms | p99 ms | Max ms | Timeouts |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...results.map(
        (r) =>
          `| ${r.method} ${r.name} | ${r.requests_per_second} | ${r.successful_requests} | ${r.failed_requests} | ${(r.error_rate * 100).toFixed(2)}% | ${r.latency_ms.p50} | ${r.latency_ms.p95} | ${r.latency_ms.p99} | ${r.latency_ms.max} | ${r.timeouts} |`,
      ),
      '',
      '## Threshold checks',
      '',
      '| Check | Measured | Limit | Result |',
      '|---|---|---|---|',
      ...thresholdChecks.map(
        (c) => `| ${c.name} | ${c.actual} | ${c.limit} | ${c.passed ? 'PASS' : 'FAIL'} |`,
      ),
      '',
      `Overall: **${passed ? 'PASS' : 'FAIL'}**`,
      '',
      '## HTTP status distribution',
      '',
      ...results.map(
        (r) =>
          `- ${r.name}: ${Object.entries(r.http_status_distribution).map(([k, v]) => `${k}: ${v}`).join(', ') || 'none'}${r.errors_sample.length ? `; errors: ${r.errors_sample.join('; ')}` : ''}`,
      ),
      '',
      '## Notes and limitations',
      '',
      '- Warm averages exclude the cold measurements above.',
      '- The training model artifact is the existing East Godavari logistic regression model. No model was retrained.',
      '- Alert creation endpoint used unique synthetic station IDs so each request exercises alert creation/processing without sending any notification.',
      '- Raw results: `NFR-evidence/performance-results.json`.',
    ];
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'NFR-PERFORMANCE-REPORT.md'), mdLines.join('\n'));
    // Also write the canonical deliverable at the project root.
    fs.writeFileSync(path.join(ROOT, 'NFR-PERFORMANCE-REPORT.md'), mdLines.join('\n'));

    console.log('Performance test summary:');
    console.log(JSON.stringify({ passed, cold, config: report.configuration, checks: thresholdChecks }, null, 2));
    if (!passed) process.exitCode = 1;
  } finally {
    await stopBackend(backendChild, backendUrl);
    if (riskChild) {
      try {
        riskChild.kill();
      } catch {
        // ignore
      }
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 2000);
        riskChild.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    await new Promise((resolve) => upstream.server.close(resolve));
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${dbPath}${suffix}`);
      } catch {
        // ignore
      }
    }
  }
}

main().catch((err) => {
  console.error('Performance test error:', err);
  process.exit(1);
});
