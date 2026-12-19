# NFR Acceptance Matrix

Status values: PASS, PARTIAL, FAIL, BLOCKED, NOT TESTED.  
Audit date: 2026-12-19.

## Executed acceptance checks

| Requirement | Actual command | Actual evidence | Status |
|---|---|---|---|
| NFR-1 alert delivery within 60 s | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\enviroshield.ps1 test` | Final wrapper exit 0. Alert SLA: 20/20 delivered, 0 missed, 0 duplicate alerts, 0 far-recipient leaks, p95 51 ms, min 26, avg 39.6, max 53. **SIMULATED local WebSocket in-app delivery only.** | PASS |
| NFR-2 coverage >=60% | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\enviroshield.ps1 coverage` | Exit 0. Backend 79.05% lines; Python 95.69% lines (26 tests). HTML reports generated. | PASS |
| NFR-3 main-flow integration | `cd backend && npm run test:integration` (inside final wrapper) | Exit 0. 7/7 passed. Real East Godavari Risk Engine model + mocked upstream + temporary SQLite. | PASS |
| NFR-4 one-command setup/start/status/stop | `.\scripts\enviroshield.ps1 up`; `.\scripts\enviroshield.ps1 status`; `.\scripts\enviroshield.ps1 setup`; `.\scripts\enviroshield.ps1 status`; `.\scripts\enviroshield.ps1 down` | `up` started risk-engine/backend/frontend with HTTP 200. `setup` while managed services were running stopped only managed services, reinstalled backend/frontend dependencies, and exited 0. Post-setup status showed primary services stopped. Earlier `down` left the unrelated Renode process untouched. **Clean-machine `.env`/`.venv` creation branches were not exercised.** | PARTIAL |
| Performance thresholds | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\enviroshield.ps1 perf` | Exit 0. Backend health p95 8.1 ms, cached fusion 15.27 ms, backend prediction 1704.93 ms, warm Risk Engine 437.74 ms, 0 errors. Local synthetic single-host test only. | PASS |
| Backend suite | `cd backend && npm test` (inside final wrapper) | 67/67 passed. | PASS |
| Python suite | `cd risk-engine && .\.venv\Scripts\python.exe -m pytest tests -q` (inside final wrapper) | 26 passed. | PASS |
| Frontend suite | `cd frontend && npm test` (inside final wrapper) | 44/44 passed, including 3 TTS, 1 onboarding, 2 SOS schedule tests. | PASS |
| Frontend TypeScript | `cd frontend && npx tsc --noEmit` (inside final wrapper) | Exit 0. | PASS |
| Frontend production build/PWA | `cd frontend && npm run build` | Exit 0. PWA 24 precache entries, 2165.97 KiB; prerendered `/`; PWA output check passed. | PASS |
| R1 sources, provenance, location alerts, history | `cd backend && npm test`; `cd backend && npm run test:integration`; `node scripts/alert-sla-test.mjs` | Main-flow and edge tests passed. 20/20 simulated location-targeted delivery. Live CWC and external SMS/WhatsApp/push remain unverified. | PASS |
| R2 East Godavari model | `cd risk-engine && .\.venv\Scripts\python.exe -m pytest tests -q`; `cd backend && npm run test:integration` | 26 Python tests and 7 integration tests passed. Primary model remains trained; legacy `ai/model` remains `not_trained`. | PASS |
| R3 safe routing and emergency contacts | `cd frontend && npm test`; `cd backend && npm test` | Routing tests 6/6 passed; existing R4 SOS/helpline tests passed. | PASS |
| R3 periodic SOS location updates | `cd frontend && npm test`; browser inspection of the profile flow | Unit schedule tests confirm 30-second interval, 15-minute duration, 30 updates. Implementation uses explicit confirmation, in-memory location, `/api/location/me` updates, stop control, and page-open limitation. Actual 15-minute wall-clock run was not waited. | PARTIAL |
| R4 RBAC/privacy/audit | `cd backend && npm test`; `cd frontend && npm test` | Backend 67/67 including 26 R4 tests; frontend roles 3/3. Live Supabase R4 remains NOT TESTED. | PASS |
| R5 English/Telugu/Hindi TTS | `cd frontend && npm test`; browser 360 px inspection | Locale mapping tests pass for `en-IN`, `te-IN`, `hi-IN`; Settings TTS UI and read-aloud buttons render. Browser `speechSynthesis` was supported, but the test browser exposed 0 installed voices, so actual spoken playback was not verified. | PARTIAL |
| R5 onboarding <=5 steps + replay | `cd frontend && npm test`; browser 360 px inspection | 5-step onboarding completed in browser; replay button opened the dialog again; Settings UI visible. | PASS |
| R5 360 px layout | Playwright browser at `360x800` | App, Settings, and onboarding at 360 px: `innerWidth=360`, `documentElement.scrollWidth=360`, `body.scrollWidth=360`. | PASS |
| Supabase schema | Read-only `list_tables`, `list_migrations`, and catalog `SELECT`s; `SUPABASE-SCHEMA-AUDIT.md` | Six Phase-2 tables missing; `flood_alerts`/`sensor_devices` missing pending columns; live migration history does not match local filenames. No SQL mutation performed. | BLOCKED |

## Requirement detail

| Area | Check | Status | Evidence |
|---|---|---|---|
| R1 | Source provenance/units and no fabricated CWC river level | PASS | Main-flow and edge tests |
| R1 | Location-targeted alert matching and dedup | PASS | Alert SLA 20/20, far leaks 0 |
| R1 | 30-day history/pagination | PASS | Main-flow integration |
| R2 | East Godavari model schema/top-3/scenarios/freshness | PASS | Python + integration tests |
| R3 | Safe routing/avoidance | PASS | Routing tests 6/6 |
| R3 | Periodic SOS 30 s x 15 min | PARTIAL | Schedule helper/unit test; no actual wall-clock 15-minute run |
| R3 | Background-location limitation disclosed | PASS | Profile UI says updates run only while the app page is open |
| R3 | Test-mode suppression | PASS | `testMode=1` suppresses SOS server/share/periodic actions |
| R4 | Citizen/Admin checks, validation, 429, audit/privacy | PASS | Backend R4 suite |
| R4 | Live Supabase R4 | NOT TESTED | Requires authorized sandbox |
| R5 | Translation parity | PASS | 44 frontend tests and i18n parity tests |
| R5 | TTS locale mapping/UI | PARTIAL | Unit/browser evidence; no device voices |
| R5 | Onboarding and replay | PASS | Browser step 1 to step 5 and replay |
| R5 | 360 px no horizontal scroll | PASS | Browser metrics |

## Current limitations

- Alert SLA covers only the local in-app WebSocket test adapter; real SMS/WhatsApp/push are NOT TESTED.
- Performance is a local synthetic benchmark, not production capacity.
- Clean-machine setup was not tested on a never-used VM; the current machine already had `.env` and `.venv`.
- A 15-minute SOS wall-clock test was not run.
- Actual TTS speech playback was not verified because the test browser had no installed voices.
- Supabase migrations are BLOCKED pending explicit approval.
- Live Supabase R4 and optional staging tests are NOT TESTED.
