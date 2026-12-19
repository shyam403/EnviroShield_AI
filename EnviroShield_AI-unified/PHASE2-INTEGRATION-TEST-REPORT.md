# Phase-2 Integration Test Report

Date: 2026-12-19  
Project: `C:\envirosheild\EnviroShield_Merged\EnviroShield_AI-unified`

## 1. Automated Suite Summary

All commands were executed fresh on 2026-12-19 via `.\scripts\enviroshield.ps1`:

| Command / Suite | Result | Exact Metrics |
|---|---|---|
| `.\scripts\enviroshield.ps1 test` — Backend unit/integration | **PASS** | **68/68 passed**, 0 failed |
| `.\scripts\enviroshield.ps1 test` — NFR-3 main-flow integration | **PASS** | **7/7 passed**, 0 failed |
| `.\scripts\enviroshield.ps1 test` — Risk Engine pytest | **PASS** | **26/26 passed**, 0 failed (1 Starlette deprecation warning, 7.72 s) |
| `.\scripts\enviroshield.ps1 test` — Frontend unit tests | **PASS** | **44/44 passed**, 0 failed (459 ms) |
| `.\scripts\enviroshield.ps1 test` — Frontend TypeScript (`tsc --noEmit`) | **PASS** | exit 0, 0 errors |
| `.\scripts\enviroshield.ps1 test` — NFR-1 alert SLA test | **PASS** | 20/20 delivered, 0 missed, 0 duplicates, 0 far leaks, min 27 ms, avg 35.65 ms, p50 33 ms, **p95 43 ms**, max 45 ms |
| `.\scripts\enviroshield.ps1 coverage` — Backend (`c8`, min 60% lines) | **PASS** | **78.83% lines** (3,599/4,565), 91.66% functions, 64.92% branches |
| `.\scripts\enviroshield.ps1 coverage` — Risk Engine (`pytest-cov`, min 60%) | **PASS** | **95.69%** (626 stmts, 27 missed) |
| `.\scripts\enviroshield.ps1 perf` — Reproducible load test (11 checks) | **PASS** | **11/11 passed**, 0% error rate across all 7 endpoints |
| `cd frontend && npm run build` | **PASS** | Production + PWA build OK (**24 precache entries, 2165.97 KiB**) |
| Python `py_compile` (`renode/serial_bridge.py`, `ai/*.py`) | **PASS** | exit 0 |

## 2. Performance Test Breakdown (`NFR-evidence/performance-results.json`)

| Check | Actual | Limit | Status |
|---|---:|---:|---|
| Backend health p95 | 17.38 ms | <= 500 ms | PASS |
| Cached regional fusion p95 | 5.42 ms | <= 2000 ms | PASS |
| Backend regional prediction p95 | 1474.24 ms | <= 5000 ms | PASS |
| Warm Risk Engine prediction p95 | 486.22 ms | <= 5000 ms | PASS |
| Error rates (all 7 load endpoints, concurrency 4) | 0.00% | <= 1.00% | PASS |

Cold start measurements:
- Risk Engine first predict: `2123.39 ms` (HTTP 200)
- Backend first fusion refresh: `102.39 ms` (HTTP 200)
- Backend first prediction: `308.64 ms` (HTTP 200)

## 3. Remote Read-Only Supabase Verification (Project `jbsshqcvyyzbiuzmxxzf`)

- **No remote writes were performed.**
- Verified existing remote tables & exact row counts: `sensor_devices` (1: `ENVIRO-001`), `device_credentials` (1: `ENVIRO-001`), `sensor_telemetry` (9,301), `sensor_telemetry_backup_20261202` (7,014), `profiles` (7), `hazard_zones` (6), `shelters` (10), `flood_alerts` (3), `road_closures` (4), `simulation_commands` (39), `security_audit_logs` (1), `user_profiles` (1), `user_locations` (0), `user_location_history` (0), `sos_events` (0).
- Verified missing tables (HTTP 404 `PGRST205`): `flood_telemetry`, `flood_predictions`, `weather_observations`, `earthquake_events`, `alert_zones`, `alert_deliveries`.
- Verified missing RPCs (HTTP 404 `PGRST202`): `ingest_flood_telemetry`, `owner_set_flood_telemetry`.
- Verified live security probes:
  - `anon POST /rest/v1/rpc/assert_device` → HTTP 403 `28000` (exposed; fixed locally in `20261219180000`)
  - `anon POST /rest/v1/rpc/is_owner` → HTTP 200 `false` (exposed; fixed locally in `20261219180000`)
  - `anon POST /rest/v1/rpc/is_admin` → HTTP 401 `42501` (already locked)
  - `anon GET /rest/v1/profiles` → HTTP 200 `[]` (grant exposed; fixed locally in `20261219180000`)

## 4. Renode & Firmware Artifact Checks

- Verified present: `renode/serial_bridge.py` (`py_compile` PASS), `renode/enviroshield.resc`, `renode/stm32h7_enviroshield.repl`, `firmware/src/main.c`, `firmware/build/zephyr/zephyr.elf` (687,828 bytes).
- Bridge RPC calls (`ingest_flood_telemetry`, `claim_simulation_command`, `finish_simulation_command`) match `20261219120000` + `20261219180000` signatures exactly.
- **Not yet tested end-to-end against live Supabase**: `ingest_flood_telemetry` is missing remotely until approved migrations are applied.
- **Note**: no running Renode process was killed or restarted.

## 5. Known Test Gaps & Honest Limitations

1. Remote Phase-2 migrations (`20261219120000`, `20261219150000`, `20261219180000`) are **NOT yet applied** (awaiting explicit approval). Live Supabase persistence tests for the 6 new tables and bridge RPCs are therefore **PENDING**.
2. Live CWC river water-level gauge (m) is **UNAVAILABLE** (no verified public API connected; GloFAS `m³/s` discharge is never converted to `m`).
3. East Godavari ML model chronological 2023–2024 holdout hit rate remains **25.0%** (disclosed honestly alongside LOEO **80.0%**, 4/4 events).
4. Actual 15-minute SOS wall-clock run and actual spoken TTS playback with installed `en`/`te`/`hi` browser voices remain partial (documented in `R3-R5-GAP-REPORT.md`).
5. Leaked-password protection in Supabase Auth requires manual toggle in the Dashboard.
