#!/usr/bin/env node
/**
 * NFR-1 Alert SLA test (reproducible).
 *
 * Measures: trigger_created_at -> alert visible to the intended recipient.
 * Path exercised:
 *   synthetic telemetry POST /api/telemetry
 *     -> validation + risk threshold evaluation + alert creation (SQLite)
 *     -> location/zone recipient matching (monitoring zone radius)
 *     -> language selection (en / te / hi)
 *     -> in-app WebSocket delivery (test delivery adapter; no real SMS/WhatsApp/push)
 *     -> recipient visibility via WebSocket + /api/alerts/match-location
 *     -> recipient acknowledgement (alert_ack)
 *     -> backend restart and persisted history visibility.
 *
 * A distant subscriber (Hyderabad, outside the 80 km zone) must never receive the
 * East Godavari alert. A duplicate trigger must be deduplicated and not re-delivered.
 *
 * Usage (from project root): node scripts/alert-sla-test.mjs
 * Writes: NFR-evidence/alert-sla-results.json and NFR-evidence/ALERT-SLA-EVIDENCE.md
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const BACKEND_DIR = path.join(ROOT, 'backend');
const requireBackend = createRequire(path.join(BACKEND_DIR, 'package.json'));
const WebSocket = requireBackend('ws');
const sqlite3 = requireBackend('sqlite3');

const { localizeAlertRecord } = await import(
  pathToFileURL(path.join(ROOT, 'frontend', 'src', 'lib', 'alert-localization.ts')).href
);
const { translate } = await import(
  pathToFileURL(path.join(ROOT, 'frontend', 'src', 'lib', 'i18n-core.ts')).href
);

const TRIGGERS = 20;
const SLA_MS = 60_000;
const NEAR = { lat: 16.99, lng: 82.25 };
const FAR = { lat: 17.385, lng: 78.4867 };
const LANGUAGES = ['en', 'te', 'hi'];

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

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await sleep(100);
  }
  throw new Error(`Backend did not become healthy at ${baseUrl}`);
}

function startBackend(port, dbPath) {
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
      RISK_ENGINE_URL: 'http://127.0.0.1:1',
      RATE_LIMIT_GENERAL_MAX: '10000',
      RATE_LIMIT_TELEMETRY_MAX: '10000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });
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

function openSubscriber(url, { recipientId, lat, lng, language }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];
    let subscribed = false;

    const checkWaiters = () => {
      for (let i = 0; i < waiters.length; i += 1) {
        const waiter = waiters[i];
        const index = messages.findIndex((m) => waiter.predicate(m));
        if (index >= 0) {
          const [found] = messages.splice(index, 1);
          waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(found);
          i -= 1;
        }
      }
    };

    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      message._received_at = new Date().toISOString();
      message._received_at_ms = Date.now();
      if (message.type === 'subscribed' && !subscribed) {
        subscribed = true;
        resolve({
          ws,
          messages,
          recipientId,
          language,
          lat,
          lng,
          waitFor(predicate, timeoutMs = SLA_MS + 5000) {
            return new Promise((resolveWaiter, rejectWaiter) => {
              const existing = messages.findIndex((m) => predicate(m));
              if (existing >= 0) {
                const [found] = messages.splice(existing, 1);
                resolveWaiter(found);
                return;
              }
              const waiter = {
                predicate,
                resolve: resolveWaiter,
                reject: rejectWaiter,
                timer: setTimeout(() => {
                  const idx = waiters.indexOf(waiter);
                  if (idx >= 0) waiters.splice(idx, 1);
                  rejectWaiter(new Error(`Timed out waiting for message (${recipientId})`));
                }, timeoutMs),
              };
              waiters.push(waiter);
            });
          },
          sendAck(traceId) {
            ws.send(JSON.stringify({ type: 'alert_ack', trace_id: traceId }));
          },
          close() {
            try {
              ws.close();
            } catch {
              // ignore
            }
          },
        });
        return;
      }
      messages.push(message);
      checkWaiters();
    });
    ws.on('error', (err) => reject(err));
    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'subscribe_alerts',
          recipient_id: recipientId,
          lat,
          lng,
          language,
        }),
      );
    });
  });
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function queryAll(dbPath, sql, params = []) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath);
    db.all(sql, params, (err, rows) => {
      db.close();
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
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

async function run() {
  const dbPath = path.join(os.tmpdir(), `enviroshield-alert-sla-${process.pid}-${Date.now()}.db`);
  let port = await getFreePort();
  let baseUrl = `http://127.0.0.1:${port}`;
  let child = startBackend(port, dbPath);
  let nearSubscribers = [];
  let farSubscriber = null;
  const evidenceDir = path.join(ROOT, 'NFR-evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });

  try {
    await waitForHealth(baseUrl);
    const wsUrl = `ws://127.0.0.1:${port}`;
    nearSubscribers = await Promise.all(
      LANGUAGES.map((language, idx) =>
        openSubscriber(wsUrl, {
          recipientId: `TEST-RECIPIENT-NEAR-${idx + 1}-${language.toUpperCase()}`,
          lat: NEAR.lat,
          lng: NEAR.lng,
          language,
        }),
      ),
    );
    farSubscriber = await openSubscriber(wsUrl, {
      recipientId: 'TEST-RECIPIENT-FAR-EN',
      lat: FAR.lat,
      lng: FAR.lng,
      language: 'en',
    });

    const rows = [];
    let duplicatesSuppressed = 0;
    let duplicateDelivered = 0;
    let farLeakCount = 0;

    for (let i = 0; i < TRIGGERS; i += 1) {
      const stationId = `SLA-TEST-${String(i + 1).padStart(2, '0')}`;
      const riskLevel = i % 2 === 0 ? 'CRITICAL' : 'HIGH';
      const waterLevel = riskLevel === 'CRITICAL' ? 8.6 : 6.4;
      const primaryLanguage = LANGUAGES[i % LANGUAGES.length];
      const primarySubscriber = nearSubscribers.find((s) => s.language === primaryLanguage);

      const triggerMs = Date.now();
      const triggerCreatedAt = new Date(triggerMs).toISOString();
      const payload = {
        station_id: stationId,
        station_name: `SLA synthetic test station ${i + 1}`,
        mode: 'TEST',
        rainfall_intensity_mm_h: 62.5,
        rainfall_24h_mm: 140.2,
        rainfall_72h_mm: 245.8,
        river_water_level_m: waterLevel,
        water_level_rise_rate_m_h: 0.42,
        river_discharge_m3_s: 4200,
        soil_moisture_pct: 88,
        reservoir_level_m: 15.8,
        latitude: NEAR.lat,
        longitude: NEAR.lng,
        sensor_timestamp: triggerCreatedAt,
        source: 'sla-test-synthetic',
        simulation: true,
        provenance: {
          river_water_level_m: 'SIMULATED_TEST',
          rainfall_intensity_mm_h: 'SIMULATED_TEST',
          soil_moisture_pct: 'SIMULATED_TEST',
          reservoir_level_m: 'SIMULATED_TEST',
        },
      };
      const response = await postJson(`${baseUrl}/api/telemetry`, payload);
      const responseAtMs = Date.now();
      if (response.status !== 200 || !response.body?.alert?.trace_id) {
        rows.push({
          index: i + 1,
          station_id: stationId,
          risk_level: riskLevel,
          receiver_language: primaryLanguage,
          status: 'FAILED',
          reason: `Telemetry trigger failed: HTTP ${response.status}`,
          trigger_created_at: triggerCreatedAt,
        });
        continue;
      }
      const traceId = response.body.alert.trace_id;
      const issuedAt = response.body.alert.issued_at;

      const visibility = {};
      const localizations = {};
      for (const subscriber of nearSubscribers) {
        try {
          const message = await subscriber.waitFor((m) => m.type === 'alert_new' && m.trace_id === traceId);
          const visibleMs = message._received_at_ms;
          const visibleAt = message._received_at;
          visibility[subscriber.language] = {
            recipient_id: subscriber.recipientId,
            visible_at: visibleAt,
            delivery_ws_ms: visibleMs - triggerMs,
            server_delivered_at: message.delivered_at,
            server_latency_ms: message.latency_ms,
            match_reason: message.match_reason,
            zone_code: message.zone_code,
            distance_band: message.distance_band,
          };
          const translator = (key, params) => translate(subscriber.language, key, params);
          const localized = localizeAlertRecord(
            {
              alert_code: message.alert_code,
              alert_params: message.alert_params,
              risk_level: message.risk_level,
              title: message.title,
              message: message.message,
              severity: message.severity,
              station_id: message.station_id,
            },
            translator,
          );
          localizations[subscriber.language] = {
            title: localized.title,
            message: localized.message,
            action: localized.action,
          };
        } catch (err) {
          visibility[subscriber.language] = {
            recipient_id: subscriber.recipientId,
            error: err.message,
          };
        }
      }

      // Recipient acknowledges receipt.
      let ackAt = null;
      try {
        primarySubscriber.sendAck(traceId);
        const ack = await primarySubscriber.waitFor(
          (m) => m.type === 'alert_acknowledged' && m.trace_id === traceId,
          5000,
        );
        ackAt = ack.acked_at;
      } catch {
        ackAt = null;
      }

      // Independent visibility check through the HTTP location matching endpoint.
      const matchResponse = await postJson(`${baseUrl}/api/alerts/match-location`, {
        lat: NEAR.lat,
        lng: NEAR.lng,
        language: primaryLanguage,
      });
      const matchMs = Date.now();
      const matchAlert = (matchResponse.body?.alerts || []).find((a) => a.trace_id === traceId);
      const matchLatencyMs = matchAlert ? matchMs - triggerMs : null;

      // Distant subscriber must never see this alert.
      await sleep(20);
      if (farSubscriber.messages.some((m) => m.trace_id === traceId)) farLeakCount += 1;

      const primaryVisibility = visibility[primaryLanguage] || {};
      const delivered =
        response.body.alert.delivered >= nearSubscribers.length &&
        Boolean(primaryVisibility.visible_at) &&
        Boolean(matchAlert);
      const latencyMs = primaryVisibility.delivery_ws_ms ?? null;
      const localized = localizations[primaryLanguage] || {};
      const englishTitle = localizations.en?.title || '';
      const localizedDiffersFromEnglish =
        primaryLanguage === 'en' ? true : Boolean(localized.title && localized.title !== englishTitle);

      rows.push({
        index: i + 1,
        station_id: stationId,
        risk_level: riskLevel,
        alert_id: response.body.alert.id,
        trace_id: traceId,
        dedup_key: response.body.alert.dedup_key,
        test_delivery: 'SIMULATED_TEST_WEBSOCKET_IN_APP',
        trigger_created_at: triggerCreatedAt,
        telemetry_received_at: response.body.station?.sensor_timestamp || triggerCreatedAt,
        backend_response_at: new Date(responseAtMs).toISOString(),
        alert_issued_at: issuedAt,
        alert_visible_at: primaryVisibility.visible_at || null,
        recipient_ack_at: ackAt,
        recipient_language: primaryLanguage,
        recipient_id: primarySubscriber.recipientId,
        match_zone: primaryVisibility.zone_code || null,
        match_reason: primaryVisibility.match_reason || null,
        distance_band: primaryVisibility.distance_band || null,
        server_reported_delivered: response.body.alert.delivered,
        server_latency_ms: primaryVisibility.server_latency_ms ?? null,
        match_endpoint_latency_ms: matchLatencyMs,
        latency_ms: latencyMs,
        latency_seconds: latencyMs === null ? null : Math.round((latencyMs / 100) / 10) / 100,
        within_60s: latencyMs !== null && latencyMs <= SLA_MS,
        delivered_all_near_recipients: response.body.alert.delivered === nearSubscribers.length,
        all_near_visible: nearSubscribers.every((s) => Boolean(visibility[s.language]?.visible_at)),
        far_recipient_received: farLeakCount > 0,
        localized_title: localized.title || null,
        localized_message: localized.message || null,
        localized_action: localized.action || null,
        localized_differs_from_english: localizedDiffersFromEnglish,
        status: delivered && latencyMs <= SLA_MS && localizedDiffersFromEnglish ? 'DELIVERED' : 'FAILED',
        reason: delivered ? null : 'Expected near recipient did not observe the alert',
      });
      if (delivered && latencyMs <= SLA_MS && !localizedDiffersFromEnglish) {
        rows[rows.length - 1].status = 'FAILED';
        rows[rows.length - 1].reason = 'Localized alert text missing or fell back to English';
      }

      // Duplicate trigger check on the first alert: same station + risk + hour.
      if (i === 0) {
        const duplicate = await postJson(`${baseUrl}/api/telemetry`, payload);
        if (duplicate.body?.alert?.deduped === true || duplicate.body?.alert?.status === 'deduped') {
          duplicatesSuppressed += 1;
        }
        await sleep(250);
        const extra = nearSubscribers.reduce(
          (sum, s) => sum + s.messages.filter((m) => m.type === 'alert_new' && m.trace_id === traceId).length,
          0,
        );
        duplicateDelivered += extra;
      }
    }

    farLeakCount += farSubscriber.messages.filter((m) => m.type === 'alert_new').length;

    // Restart / reconnect safety: stop the backend, start it again with the same SQLite file,
    // and verify the persisted alerts are still visible to the intended recipient.
    for (const subscriber of [...nearSubscribers, farSubscriber]) subscriber.close();
    await stopBackend(child, baseUrl);
    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    child = startBackend(port, dbPath);
    await waitForHealth(baseUrl);

    const historyRes = await fetch(`${baseUrl}/api/flood/alerts?days=30&paginated=true&limit=100`);
    const historyBody = await historyRes.json();
    const historyTraceIds = new Set((historyBody.items || []).map((a) => a.trace_id));
    const matchAfterRestart = await postJson(`${baseUrl}/api/alerts/match-location`, {
      lat: NEAR.lat,
      lng: NEAR.lng,
      language: 'te',
    });
    const afterRestartTraceIds = new Set((matchAfterRestart.body?.alerts || []).map((a) => a.trace_id));
    const persistedVisible = rows.filter(
      (r) => r.trace_id && historyTraceIds.has(r.trace_id) && afterRestartTraceIds.has(r.trace_id),
    ).length;

    await stopBackend(child, baseUrl);
    child = null;

    const deliveryRows = await queryAll(
      dbPath,
      'SELECT dedup_key, user_id, language, channel, match_reason, triggered_at, delivered_at, latency_ms, trace_id, acked_at FROM alert_deliveries ORDER BY id ASC',
    );
    const alertRows = await queryAll(
      dbPath,
      'SELECT id, station_id, risk_level, trace_id, issued_at FROM flood_alerts WHERE station_id LIKE ? ORDER BY id ASC',
      ['SLA-TEST-%'],
    );

    const deliveredRows = rows.filter((r) => r.status === 'DELIVERED');
    const latencies = deliveredRows.map((r) => r.latency_ms).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    const failed = rows.filter((r) => r.status !== 'DELIVERED');
    const missed = rows.filter((r) => !r.alert_visible_at).length;
    const languagesDelivered = [...new Set(deliveredRows.map((r) => r.recipient_language))];
    const ackedTraces = new Set(deliveryRows.filter((d) => d.acked_at).map((d) => d.trace_id));

    const summary = {
      test_kind: 'SIMULATED_TEST_DELIVERY',
      delivery_adapter: 'local WebSocket in-app delivery adapter with location-zone filtering + acknowledgement; no real SMS, WhatsApp or push messages were sent',
      generated_at: new Date().toISOString(),
      command: 'node scripts/alert-sla-test.mjs',
      sla_threshold_seconds: 60,
      total_triggers: rows.length,
      delivered_alerts: deliveredRows.length,
      missed_alerts: missed,
      failed_alerts: failed.length,
      duplicate_triggers_submitted: 1,
      duplicate_triggers_suppressed: duplicatesSuppressed,
      duplicate_alerts_delivered: duplicateDelivered,
      far_recipient_leaks: farLeakCount,
      near_recipients_per_alert: nearSubscribers.length,
      delivery_rows_persisted: deliveryRows.length,
      delivery_rows_by_language: deliveryRows.reduce((acc, row) => {
        acc[row.language] = (acc[row.language] || 0) + 1;
        return acc;
      }, {}),
      delivery_rows_acknowledged: deliveryRows.filter((d) => d.acked_at).length,
      acknowledged_traces: ackedTraces.size,
      languages_delivered: languagesDelivered,
      localized_en_te_hi_verified: deliveredRows.every(
        (r) => r.localized_title && r.localized_message && r.localized_differs_from_english,
      ),
      persisted_alerts_after_restart: alertRows.length,
      alerts_visible_after_restart: persistedVisible,
      latency_ms: {
        min: latencies.length ? latencies[0] : null,
        average: latencies.length
          ? Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 100) / 100
          : null,
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        max: latencies.length ? latencies[latencies.length - 1] : null,
      },
      delivered_within_60_seconds: deliveredRows.filter((r) => r.within_60s).length,
      failures: failed.map((r) => ({ index: r.index, station_id: r.station_id, reason: r.reason })),
      last_alert_stage_breakdown: rows[rows.length - 1]
        ? {
            trigger_created_at: rows[rows.length - 1].trigger_created_at,
            backend_response_at: rows[rows.length - 1].backend_response_at,
            alert_issued_at: rows[rows.length - 1].alert_issued_at,
            alert_visible_at: rows[rows.length - 1].alert_visible_at,
            recipient_ack_at: rows[rows.length - 1].recipient_ack_at,
            latency_ms: rows[rows.length - 1].latency_ms,
          }
        : null,
      acceptance: {
        every_trigger_delivered_within_60s: failed.length === 0 && deliveredRows.every((r) => r.within_60s),
        p95_under_or_equal_60s: percentile(latencies, 95) !== null && percentile(latencies, 95) <= SLA_MS,
        no_missed_deliveries_hidden: missed === failed.filter((r) => !r.alert_visible_at).length,
        no_duplicate_deliveries: duplicateDelivered === 0 && duplicatesSuppressed === 1,
        no_far_recipient_leaks: farLeakCount === 0,
        restart_safe: persistedVisible === deliveredRows.length,
        language_paths_en_te_hi: ['en', 'te', 'hi'].every((l) => languagesDelivered.includes(l)),
      },
      rows,
    };
    summary.passed = Object.values(summary.acceptance).every(Boolean);

    fs.writeFileSync(
      path.join(evidenceDir, 'alert-sla-results.json'),
      JSON.stringify(summary, null, 2),
    );

    const md = [
      '# NFR-1 Alert Delivery SLA Evidence',
      '',
      `Generated: ${summary.generated_at}`,
      '',
      '> **Simulated test delivery only.** This test uses a local WebSocket in-app delivery adapter with synthetic test telemetry and synthetic test recipients. No real SMS, WhatsApp, push or email notification was sent. The latency does not prove the SLA of external SMS/WhatsApp providers.',
      '',
      '## Summary',
      '',
      `- Command: \`${summary.command}\``,
      `- Total triggers: **${summary.total_triggers}**`,
      `- Delivered alerts (intended recipient visible): **${summary.delivered_alerts}**`,
      `- Missed alerts: **${summary.missed_alerts}**`,
      `- Failed alerts: **${summary.failed_alerts}**`,
      `- Duplicate triggers suppressed: **${summary.duplicate_triggers_suppressed}/${summary.duplicate_triggers_submitted}**`,
      `- Duplicate alerts delivered: **${summary.duplicate_alerts_delivered}**`,
      `- Far/outside-zone recipient leaks: **${summary.far_recipient_leaks}**`,
      `- Delivery records persisted: **${summary.delivery_rows_persisted}** (${JSON.stringify(summary.delivery_rows_by_language)})`,
      `- Delivery rows acknowledged: **${summary.delivery_rows_acknowledged}** (${summary.acknowledged_traces} unique traces)`,
      `- Languages delivered: **${summary.languages_delivered.join(', ')}**`,
      `- EN/TE/HI localized alert text verified: **${summary.localized_en_te_hi_verified}**`,
      `- Alerts visible after backend restart: **${summary.alerts_visible_after_restart}/${summary.persisted_alerts_after_restart}**`,
      `- Latency ms: min **${summary.latency_ms.min}**, avg **${summary.latency_ms.average}**, p50 **${summary.latency_ms.p50}**, p95 **${summary.latency_ms.p95}**, max **${summary.latency_ms.max}**`,
      `- Delivered within 60 s: **${summary.delivered_within_60_seconds}/${summary.total_triggers}**`,
      `- Acceptance: **${summary.passed ? 'PASS' : 'FAIL'}**`,
      '',
      '## Per-trigger timings (UTC, synthetic test delivery)',
      '',
      '| # | Station | Risk | Lang | Trace ID | Trigger created | Alert visible | Ack | Latency (ms) | Within 60 s | Status |',
      '|---|---|---|---|---|---|---|---|---|---|---|',
      ...rows.map(
        (r) =>
          `| ${r.index} | ${r.station_id} | ${r.risk_level} | ${r.recipient_language} | \`${r.trace_id || '-'}\` | ${r.trigger_created_at} | ${r.alert_visible_at || '-'} | ${r.recipient_ack_at || '-'} | ${r.latency_ms ?? '-'} | ${r.within_60s ? 'yes' : 'no'} | ${r.status} |`,
      ),
      '',
      '## Failures',
      '',
      failed.length ? failed.map((r) => `- #${r.index} ${r.station_id}: ${r.reason}`).join('\n') : 'None.',
      '',
      '## Notes and limitations',
      '',
      '- The measured interval is `trigger_created_at` (client clock before the telemetry HTTP POST) to `alert_visible_at` (recipient WebSocket receive). It covers validation, threshold classification, alert creation, zone matching, language selection and delivery.',
      '- This is a single-host local measurement. External notification channels (SMS/WhatsApp/push) are not configured, so their real-world SLA is NOT verified.',
      '- Recipient coordinates are used in memory only. `alert_deliveries` stores the zone, distance band, language, timestamps and latency; it does not store precise GPS coordinates.',
      '- Coordinate matching is pull/subscription based. Alerts are persisted in SQLite (or Supabase in production), so recipients can still see them after a backend restart through `/api/alerts/match-location` and the 30-day history API.',
    ].join('\n');
    fs.writeFileSync(path.join(evidenceDir, 'ALERT-SLA-EVIDENCE.md'), md);

    console.log(JSON.stringify({ passed: summary.passed, ...summary.latency_ms, delivered: summary.delivered_alerts, missed: summary.missed_alerts, duplicates: summary.duplicate_alerts_delivered, far_leaks: summary.far_recipient_leaks }, null, 2));
    console.log(`Evidence written: ${path.join(evidenceDir, 'alert-sla-results.json')}`);
    if (!summary.passed) process.exitCode = 1;
  } finally {
    for (const subscriber of [...nearSubscribers, farSubscriber].filter(Boolean)) subscriber.close();
    if (child) await stopBackend(child, baseUrl);
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${dbPath}${suffix}`);
      } catch {
        // ignore missing temp file
      }
    }
  }
}

run().catch((err) => {
  console.error('Alert SLA test error:', err);
  process.exit(1);
});
