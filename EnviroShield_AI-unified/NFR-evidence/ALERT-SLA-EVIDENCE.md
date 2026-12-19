# NFR-1 Alert Delivery SLA Evidence

Generated: 2026-12-19T20:11:01.715Z

> **Simulated test delivery only.** This test uses a local WebSocket in-app delivery adapter with synthetic test telemetry and synthetic test recipients. No real SMS, WhatsApp, push or email notification was sent. The latency does not prove the SLA of external SMS/WhatsApp providers.

## Summary

- Command: `node scripts/alert-sla-test.mjs`
- Total triggers: **20**
- Delivered alerts (intended recipient visible): **20**
- Missed alerts: **0**
- Failed alerts: **0**
- Duplicate triggers suppressed: **1/1**
- Duplicate alerts delivered: **0**
- Far/outside-zone recipient leaks: **0**
- Delivery records persisted: **60** ({"en":20,"te":20,"hi":20})
- Delivery rows acknowledged: **60** (20 unique traces)
- Languages delivered: **en, te, hi**
- EN/TE/HI localized alert text verified: **true**
- Alerts visible after backend restart: **20/20**
- Latency ms: min **27**, avg **46.1**, p50 **43**, p95 **65**, max **76**
- Delivered within 60 s: **20/20**
- Acceptance: **PASS**

## Per-trigger timings (UTC, synthetic test delivery)

| # | Station | Risk | Lang | Trace ID | Trigger created | Alert visible | Ack | Latency (ms) | Within 60 s | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | SLA-TEST-01 | CRITICAL | en | `79fa280b-681a-4b78-93d3-fe9545e02079` | 2026-12-19T20:10:58.395Z | 2026-12-19T20:10:58.454Z | 2026-12-19T20:10:58.477Z | 59 | yes | DELIVERED |
| 2 | SLA-TEST-02 | HIGH | te | `4a07ae82-0e48-4fd9-8cca-6e12e801a215` | 2026-12-19T20:10:58.794Z | 2026-12-19T20:10:58.825Z | 2026-12-19T20:10:58.851Z | 31 | yes | DELIVERED |
| 3 | SLA-TEST-03 | CRITICAL | hi | `ce2194ad-7692-4e0b-9ccf-5306a3b525b3` | 2026-12-19T20:10:58.893Z | 2026-12-19T20:10:58.958Z | 2026-12-19T20:10:58.970Z | 65 | yes | DELIVERED |
| 4 | SLA-TEST-04 | HIGH | en | `e4236268-5b75-4b01-ba04-c921ca08a947` | 2026-12-19T20:10:59.025Z | 2026-12-19T20:10:59.052Z | 2026-12-19T20:10:59.071Z | 27 | yes | DELIVERED |
| 5 | SLA-TEST-05 | CRITICAL | te | `276796a8-22a6-4edc-b247-881ea5a3c65a` | 2026-12-19T20:10:59.116Z | 2026-12-19T20:10:59.162Z | 2026-12-19T20:10:59.186Z | 46 | yes | DELIVERED |
| 6 | SLA-TEST-06 | HIGH | hi | `0148a29d-9e9b-45f2-af07-7dcbf20ce77d` | 2026-12-19T20:10:59.241Z | 2026-12-19T20:10:59.278Z | 2026-12-19T20:10:59.287Z | 37 | yes | DELIVERED |
| 7 | SLA-TEST-07 | CRITICAL | en | `5acb4071-204d-4ddd-90cf-8d7cb1cff7ed` | 2026-12-19T20:10:59.332Z | 2026-12-19T20:10:59.365Z | 2026-12-19T20:10:59.393Z | 33 | yes | DELIVERED |
| 8 | SLA-TEST-08 | HIGH | te | `cba7cdbf-5a5b-488b-94fb-234f9b059312` | 2026-12-19T20:10:59.439Z | 2026-12-19T20:10:59.479Z | 2026-12-19T20:10:59.493Z | 40 | yes | DELIVERED |
| 9 | SLA-TEST-09 | CRITICAL | hi | `b3aa9080-f1f2-445b-9f1b-b0937074a46a` | 2026-12-19T20:10:59.546Z | 2026-12-19T20:10:59.586Z | 2026-12-19T20:10:59.594Z | 40 | yes | DELIVERED |
| 10 | SLA-TEST-10 | HIGH | en | `6bdd1934-1cc1-4e19-95b8-c926816ca1be` | 2026-12-19T20:10:59.628Z | 2026-12-19T20:10:59.662Z | 2026-12-19T20:10:59.680Z | 34 | yes | DELIVERED |
| 11 | SLA-TEST-11 | CRITICAL | te | `fa65bc09-23a2-4fac-bb31-38709ac4a9d5` | 2026-12-19T20:10:59.719Z | 2026-12-19T20:10:59.766Z | 2026-12-19T20:10:59.781Z | 47 | yes | DELIVERED |
| 12 | SLA-TEST-12 | HIGH | hi | `7e172f4f-8670-4258-90e6-1104e10f0017` | 2026-12-19T20:10:59.833Z | 2026-12-19T20:10:59.893Z | 2026-12-19T20:10:59.901Z | 60 | yes | DELIVERED |
| 13 | SLA-TEST-13 | CRITICAL | en | `27ceba3c-88b4-4826-96e4-d418e60a1b27` | 2026-12-19T20:10:59.939Z | 2026-12-19T20:10:59.970Z | 2026-12-19T20:10:59.992Z | 31 | yes | DELIVERED |
| 14 | SLA-TEST-14 | HIGH | te | `bc8a37e9-38a3-4208-9aa4-520e9ddad99a` | 2026-12-19T20:11:00.037Z | 2026-12-19T20:11:00.086Z | 2026-12-19T20:11:00.102Z | 49 | yes | DELIVERED |
| 15 | SLA-TEST-15 | CRITICAL | hi | `5bd59bec-6e35-413f-b52c-f9392d534f10` | 2026-12-19T20:11:00.146Z | 2026-12-19T20:11:00.193Z | 2026-12-19T20:11:00.205Z | 47 | yes | DELIVERED |
| 16 | SLA-TEST-16 | HIGH | en | `05d737fe-837b-4691-8a9b-6867b85d3530` | 2026-12-19T20:11:00.252Z | 2026-12-19T20:11:00.292Z | 2026-12-19T20:11:00.326Z | 40 | yes | DELIVERED |
| 17 | SLA-TEST-17 | CRITICAL | te | `221d1a60-7fc3-4717-9253-8804766c3d2f` | 2026-12-19T20:11:00.392Z | 2026-12-19T20:11:00.451Z | 2026-12-19T20:11:00.472Z | 59 | yes | DELIVERED |
| 18 | SLA-TEST-18 | HIGH | hi | `7a5ea5cc-7b6a-4fbd-817e-b9f35cfea3e4` | 2026-12-19T20:11:00.526Z | 2026-12-19T20:11:00.602Z | 2026-12-19T20:11:00.617Z | 76 | yes | DELIVERED |
| 19 | SLA-TEST-19 | CRITICAL | en | `00c610da-add1-4f5f-937b-15afa8c2e45f` | 2026-12-19T20:11:00.674Z | 2026-12-19T20:11:00.717Z | 2026-12-19T20:11:00.755Z | 43 | yes | DELIVERED |
| 20 | SLA-TEST-20 | HIGH | te | `9fcf9660-8176-4710-be3f-8813947050ec` | 2026-12-19T20:11:00.813Z | 2026-12-19T20:11:00.871Z | 2026-12-19T20:11:00.904Z | 58 | yes | DELIVERED |

## Failures

None.

## Notes and limitations

- The measured interval is `trigger_created_at` (client clock before the telemetry HTTP POST) to `alert_visible_at` (recipient WebSocket receive). It covers validation, threshold classification, alert creation, zone matching, language selection and delivery.
- This is a single-host local measurement. External notification channels (SMS/WhatsApp/push) are not configured, so their real-world SLA is NOT verified.
- Recipient coordinates are used in memory only. `alert_deliveries` stores the zone, distance band, language, timestamps and latency; it does not store precise GPS coordinates.
- Coordinate matching is pull/subscription based. Alerts are persisted in SQLite (or Supabase in production), so recipients can still see them after a backend restart through `/api/alerts/match-location` and the 30-day history API.