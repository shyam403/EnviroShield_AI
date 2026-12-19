# Supabase Security Remediation Report

Date: 2026-12-19  
Project: `jbsshqcvyyzbiuzmxxzf` (`My Project`, PostgreSQL 17.12.0.002)  
Remediation migration: `supabase/migrations/20261219180000_phase2_security_and_rls_hardening.sql` (local, **NOT yet applied to remote**)

## 1. Executive Summary

Every database security finding from `SUPABASE-REMOTE-LOCAL-COMPARISON.md` was independently verified read-only against the live remote API on 2026-12-19. A strictly additive, non-destructive hardening migration (`20261219180000_phase2_security_and_rls_hardening.sql`) has been written, statically tested, and staged for approval. No existing migrations were edited, and no remote database mutation was executed.

## 2. Live Findings Verified (Read-Only Probe)

| Finding | Live Evidence (2026-12-19) | Severity | Local Remediation | Remote Status |
|---|---|---|---|---|
| `assert_device(text,text)` executable by `anon`/`authenticated` & returns `secret_sha256` | `anon POST /rest/v1/rpc/assert_device` returned **HTTP 403 `28000 device authentication failed`** (proves `EXECUTE` is granted to `anon`) | **HIGH** | Created `verify_device_credentials(text,text)` returning only `(device_id, simulation, is_active)` — never selects/returns `secret_sha256`. Revoked `assert_device` and `verify_device_credentials` from `PUBLIC, anon, authenticated`. | PENDING APPROVAL |
| `is_owner()` executable by `PUBLIC`/`anon` | `anon POST /rest/v1/rpc/is_owner` returned **HTTP 200 `false`** | **MEDIUM** | Revoked `EXECUTE` on `public.is_owner()` from `PUBLIC, anon`; kept `authenticated, service_role` (matching `is_admin()`). | PENDING APPROVAL |
| `is_admin()` protection | `anon POST /rest/v1/rpc/is_admin` returned **HTTP 401 `42501 permission denied`** | **PASS** | Re-asserted `REVOKE ... FROM PUBLIC, anon`. | PASS |
| Broad table grants on `profiles`, `sensor_telemetry_backup_20261202`, `flood_alerts`, `hazard_zones`, `road_closures`, `shelters`, `simulation_commands` | `anon GET /rest/v1/profiles` returned **HTTP 200 `[]`** (RLS blocks rows, but `SELECT` grant remains); `anon GET` on `user_locations`, `user_location_history`, `sos_events`, `security_audit_logs`, `device_credentials`, `sensor_telemetry` returned **HTTP 401 `42501`** | **MEDIUM** | `REVOKE ALL ... FROM PUBLIC, anon, authenticated` followed by minimal grants (`SELECT` on `profiles`; `SELECT, INSERT` on `simulation_commands`; `service_role` only on `sensor_telemetry_backup_20261202`). | PENDING APPROVAL |
| `SECURITY DEFINER` `search_path` hardening | Device RPCs used `SET search_path = public, pg_temp` | **LOW-MEDIUM** | Re-created `verify_device_credentials`, `claim_simulation_command`, `finish_simulation_command`, and `ingest_flood_telemetry` with `SET search_path = ''` and fully qualified `pg_catalog.*` / `public.*` identifiers. | PENDING APPROVAL |
| Auth RLS InitPlan warnings (per-row `auth.uid()` / `is_owner()` / `is_admin()` evaluation) | Reported on `profiles`, `simulation_commands`, `security_audit_logs`, `user_locations`, `user_location_history`, `sos_events`, `user_profiles`, `alert_deliveries`, `sensor_devices` | **LOW-MEDIUM** | Re-created all listed policies using scalar subqueries `(SELECT auth.uid())`, `(SELECT public.is_owner())`, and `(SELECT public.is_admin())`. | PENDING APPROVAL |
| Multiple permissive `SELECT` policies | `FOR ALL` owner policies overlapped `FOR SELECT USING (true)` on `flood_alerts`, `hazard_zones`, `road_closures`, `shelters`, and pending `alert_zones` | **LOW-MEDIUM** | Split every `FOR ALL` owner policy into separate `FOR INSERT`, `FOR UPDATE`, `FOR DELETE` policies with `(SELECT public.is_owner())`. | PENDING APPROVAL |
| Unindexed foreign keys | `sensor_devices.updated_by`, `simulation_commands.requested_by` | **LOW** | Added `sensor_devices_updated_by_idx` and `simulation_commands_requested_by_idx`. | PENDING APPROVAL |
| Legacy RPCs still exposed remotely | `ingest_telemetry`, `owner_set_telemetry` present in remote OpenAPI | **MEDIUM** | Revoked by `20261219120000` and re-asserted in `20261219180000`. | PENDING APPROVAL |
| Supabase Auth leaked-password protection disabled | Advisor warning (cannot be toggled via REST API) | **MEDIUM** | Manual Supabase Dashboard action required (see Section 5). | MANUAL ACTION |

## 3. `assert_device` Caller Audit

Every source file in `backend/`, `frontend/src/`, `renode/`, and `firmware/src/` was searched for `assert_device`:

- **Frontend**: 0 callers.
- **Backend**: 0 callers.
- **Renode serial bridge (`renode/serial_bridge.py`)**: 0 direct callers (calls `ingest_flood_telemetry`, `claim_simulation_command`, and `finish_simulation_command` using the publishable key + `DEVICE_INGEST_SECRET`).
- **Firmware (`firmware/src/main.c`)**: 0 callers (emits JSON over UART only).
- **Database internal callers**: only `SECURITY DEFINER` functions (`claim_simulation_command`, `finish_simulation_command`, `ingest_flood_telemetry`, legacy `ingest_telemetry`).

Therefore, revoking `assert_device` from `PUBLIC, anon, authenticated` and replacing internal calls with `verify_device_credentials(text, text)` eliminates credential-hash exposure with **zero breaking impact** on any legitimate device or application flow.

## 4. Device Credential Provisioning (`ENVIRO-001`)

- Remote `public.sensor_devices` already contains `ENVIRO-001` (`simulated`, `is_active=true`, `is_demo_location=true`).
- Remote `public.device_credentials` already contains `ENVIRO-001` (`simulation=true`, `is_active=true`, `last_ingest_at=2026-12-18T15:51:41Z`).
- Plaintext secrets are never stored in Supabase or source code; only SHA-256 hex digests live in `device_credentials.secret_sha256`.
- Local provisioning helper `scripts/setup-device-secret.cjs` generates a fresh random secret into `renode/.env` (`DEVICE_INGEST_SECRET`) and writes only its SHA-256 hash to `renode/.device-secret.sha256`. Do NOT run it unless intentionally rotating credentials.

## 5. Manual Auth Dashboard Action (Leaked-Password Protection)

This setting cannot be modified via PostgREST or local SQL migrations:
1. Open **Supabase Dashboard** → Project `jbsshqcvyyzbiuzmxxzf`.
2. Navigate to **Authentication → Providers → Email** (or **Authentication → Policies / Password Security** depending on dashboard version).
3. Enable **Prevent the use of leaked passwords** (HaveIBeenPwned integration).
4. Verify no impact on existing users (applies only on new sign-ups and password resets).
*(Note: Some Supabase plans gate HIBP leaked-password protection on Pro tier; if unavailable on Free tier, enforce strong password policy + backend rate limiting — already active via `limiters.auth`.)*

## 6. Post-Migration Security Verification Checklist

Run these read-only checks AFTER the approved migrations are applied:
1. `anon POST /rest/v1/rpc/assert_device` → MUST return **HTTP 401 `42501 permission denied`** (no longer `403 28000`).
2. `anon POST /rest/v1/rpc/verify_device_credentials` → MUST return **HTTP 401 `42501 permission denied`**.
3. `anon POST /rest/v1/rpc/is_owner` → MUST return **HTTP 401 `42501 permission denied`**.
4. `anon GET /rest/v1/profiles` → MUST return **HTTP 401 `42501 permission denied`**.
5. `anon GET /rest/v1/flood_telemetry`, `flood_predictions`, `weather_observations`, `earthquake_events`, `alert_zones`, `alert_deliveries` → MUST return **HTTP 401 `42501`**.
6. Authenticated Citizen cannot read `security_audit_logs`, cannot update `profiles.role`, and cannot read another user's `user_locations` / `user_location_history` / `sos_events`.
7. Renode bridge authenticates via `ingest_flood_telemetry` using `DEVICE_INGEST_SECRET` and receives `{ accepted: true, ... }` without any hash returned.
8. Supabase Security Advisor & Performance Advisor show zero `assert_device` exposure, zero `is_owner` anon execution, zero RLS initplan warnings, and zero multiple-permissive-SELECT warnings on covered tables.
