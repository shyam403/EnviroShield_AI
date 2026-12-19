# R3 and R5 Gap Report

Audit date: 2026-12-19.  
Scope: remaining periodic SOS, TTS, onboarding, and 360 px mobile requirements. The existing map code was not edited.

## R3 — periodic SOS tracking

### Requirement

After SOS activation, update the user's location every 30 seconds for 15 minutes.

### Implementation

- `frontend/src/routes/index.tsx`
  - Sends the existing one-shot `POST /api/sos` record.
  - Uses explicit confirmation before periodic tracking.
  - Updates `PUT /api/location/me` every 30 seconds with `is_shared: true`.
  - Stops after 15 minutes or when the user presses Stop.
  - Clears interval and timeout on unmount.
  - Uses the latest in-memory live/fallback position only.
- `frontend/src/lib/sos-tracking.ts`
  - Defines 30-second interval and 15-minute duration.
  - Defines 30 expected updates.
- `frontend/src/components/ProfileScreen.tsx`
  - Shows active tracking status and a Stop button.
  - Explains that updates work only while the app page stays open.
- `frontend/src/lib/test-mode.ts`
  - `testMode=1` suppresses SOS server, sharing and periodic actions.

### Consent and privacy

- Periodic tracking starts only after a confirmation dialog.
- The initial SOS remains a direct user action.
- Precise coordinates remain in memory for the live/fallback fix and are sent only to the authenticated private location endpoint.
- The UI discloses browser background-location limitations.
- The periodic location endpoint uses the existing R4 private location storage and audit behavior.

### Verification

| Check | Command/evidence | Status |
|---|---|---|
| Schedule constants and 30 updates | `cd frontend && npm test` | PASS |
| Frontend TypeScript | `cd frontend && npx tsc --noEmit` | PASS |
| Browser UI and stop control | Browser 360 px inspection | PASS |
| Actual 15-minute wall-clock interval | Not run | PARTIAL |

Overall R3 periodic SOS status: **PARTIAL**. The implementation and schedule test are complete, but a 15-minute wall-clock run was not waited.

## R5 — text-to-speech

### Requirement

Provide TTS in English, Telugu and Hindi.

### Implementation

- `frontend/src/lib/tts.ts`
  - Maps `en` to `en-IN`, `te` to `te-IN`, `hi` to `hi-IN`.
  - Selects an exact or language-prefix voice.
  - Uses `speechSynthesis`.
  - Provides cancel/pause/resume helpers.
  - Persists TTS enabled preference.
- `frontend/src/components/VoiceReadoutButton.tsx`
  - Adds read-aloud controls to the Home status and Alerts cards.
- `frontend/src/components/SettingsScreen.tsx`
  - Adds TTS enable switch, Test Voice, Stop, and localized unsupported/no-voice status.

### Verification

| Check | Command/evidence | Status |
|---|---|---|
| Locale mapping and voice selection | `cd frontend && npm test` | PASS |
| TypeScript | `cd frontend && npx tsc --noEmit` | PASS |
| Browser TTS API available | Playwright `speechSupported=true` | PASS |
| Browser actual speech playback | Test browser exposed `voiceCount=0` | PARTIAL |

Overall TTS status: **PARTIAL**. The implementation and locale mapping are complete; actual spoken playback is not verified because the test browser has no installed voices.

## R5 — onboarding

### Requirement

First-run onboarding of no more than five steps, with replay.

### Implementation

- `frontend/src/lib/onboarding.ts`
  - Stores completion in `enviroshield_onboarding_completed_v1`.
- `frontend/src/components/OnboardingDialog.tsx`
  - Five steps exactly.
  - Back/Next/Skip/Get Started controls.
  - Step 5 language selection.
  - 360 px-safe layout.
- `frontend/src/routes/index.tsx`
  - Shows onboarding on first run.
  - Marks completion.
- `frontend/src/components/SettingsScreen.tsx`
  - Replay Tutorial button.

### Verification

| Check | Command/evidence | Status |
|---|---|---|
| No more than five steps | `cd frontend && npm test` | PASS |
| Browser first-run step 1 to step 5 | Playwright 360 px inspection | PASS |
| Replay | Browser clicked Replay Tutorial and dialog reopened | PASS |
| TypeScript/build | `npx tsc --noEmit`; `npm run build` | PASS |

Overall onboarding status: **PASS**.

## R5 — 360 px mobile layout

### Implementation

- Global `html/body/#root` width/overflow guard in `frontend/src/styles.css`.
- Onboarding language buttons use a 360 px breakpoint.
- Existing mobile-safe grids and overflow containers remain intact.

### Verification

Playwright viewport `360x800`:

- `innerWidth=360`
- `documentElement.scrollWidth=360`
- `body.scrollWidth=360`
- App, Settings, and onboarding all rendered without horizontal scrolling.

Overall 360 px status: **PASS**.

## Safe test-mode notification handling

`frontend/src/lib/alert-notifications.ts` now skips OS phone-centre notifications when `actions.isTest` is true. Test alerts remain in-app with a `[TEST]` label and still use local sound/vibration behavior.

The SOS test-mode helper suppresses server, sharing and periodic location actions when `testMode=1`.

## Remaining gaps

- Actual 15-minute SOS wall-clock verification.
- Actual TTS playback on a device/browser with installed English, Telugu and Hindi voices.
- Real notification provider delivery remains outside this frontend phase.
