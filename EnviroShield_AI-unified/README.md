# EnviroShield AI

Unified project destination for the EnviroShield AI frontend, Zephyr firmware, Renode simulation, Python serial bridge, Node backend and Supabase schema.

## Structure

- `frontend/` — React, TanStack, Vite and Capacitor dashboard.
- `firmware/` — STM32H753 Zephyr firmware source.
- `renode/` — Renode platform and simulation scripts plus the Python UART bridge.
- `backend/` — Express, SQLite and optional Supabase telemetry backend.
- `supabase/` — Supabase configuration and migrations.
- `documentation/` — Source startup and integration notes.

## Normal workflow: cloud simulation (no Renode)

The app runs on its own against Supabase. Renode, the Python serial bridge and the local backend are **not** required, and no localhost port is used by the cloud path.

1. Configure `frontend/.env` with `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (publishable/anon key only).
2. Sign in with an owner account (new sign-ups are viewers until promoted: `select public.promote_owner('you@example.com');`).
3. **Settings → Developer Options → Sensor Control** → switch it **ON** (it is off by default and owner-only).
4. **Home → Sensor Control** → edit water distance, seismic index, air quality and water quality → **Save**.
5. The value is stored through the owner-only `owner_set_telemetry` RPC as **CLOUD SIMULATION** and every signed-in app receives it instantly over Supabase Realtime.

The Developer Options preference is stored on the device (`localStorage`) and survives restarts and sign-ins. It only controls what is displayed; it never grants database permissions.

Owner-entered values are always labelled `CLOUD SIMULATION` and are never presented as physical sensor measurements. Viewers can read telemetry but cannot change it; the role is re-checked in the database, not just in the UI.

## Sensor locations on the map

Map markers for sensors come from the `sensor_devices` table created by `supabase/migrations/20261204090000_sensor_device_locations.sql`. Apply that additive migration once; until it exists the app states that the sensor location registry is not installed and plots no sensor pins. Owners enter coordinates in **Settings → Developer Options → Sensor locations** (manual decimals or **Pick on map**); viewers only read them. A device without coordinates, an inactive device or one outside the offline map extent is labelled accordingly and never plotted at a guessed position.

## Simulation notes

The Renode sensor values, buttons and scenarios are simulation data. The firmware source is the authoritative current Renode implementation and does not read external physical sensor hardware. Renode peripherals in the `.repl` file are simulation models, not evidence of a deployed physical sensor.

## Optional Renode integration (not required by the app)

The files in `renode/`, the Zephyr firmware and `backend/` are kept as an optional hardware/simulation integration for future work. Only when you use them do these ports matter:

- Renode socket: `127.0.0.1:12345`
- Serial bridge command HTTP server: `127.0.0.1:3002`
- Local backend and WebSocket: `127.0.0.1:3001`

Standalone app operation uses none of them. The firmware console uses the board's Zephyr `USART3` console at `115200` baud, and the Renode script connects that UART to TCP port `12345`.

Start the bridge after Renode, with the device secret in `renode/.env`:

```bash
cd renode && python serial_bridge.py
```

Bridge behaviour worth knowing:

- Readings are uploaded through the device-authenticated `ingest_telemetry` RPC and stored as **RENODE SIMULATION** (`source = 'renode-simulation'`), never as a physical sensor.
- The firmware re-prints the same values every 2 s. The bridge now skips an identical reading and re-sends it only as a keepalive (`BRIDGE_KEEPALIVE_SECONDS`, default 30 s), so a Renode snapshot cannot repeatedly overwrite a newer owner **CLOUD SIMULATION** reading and the table is not flooded.
- After an owner **CLOUD SIMULATION** save, `ingest_telemetry` holds device readings for 2 minutes (`accepted: false`), so a live Renode feed cannot replace the owner's snapshot seconds later. The feed resumes on its own after the window, and the bridge logs `HELD … reading not stored` instead of spooling those readings.
- Each row is labelled with its real source, so Renode input and owner cloud simulation coexist without a hidden second writer.

If a Renode scenario change does not appear in the app, check the bridge log first: `UNCHANGED ... no upload` means the firmware printed the same four values (in AUTO mode SW2–SW4 used to be ignored). The firmware now applies scenario values immediately and switches to MANUAL mode; rebuild `firmware/build/zephyr/zephyr.elf` after changing `firmware/src/main.c`.

## Setup

See the [project runbook](documentation/RUNBOOK.md) for dependency installation, firmware build, startup, validation, and troubleshooting. Keep operational commands there so the setup process has one source of truth.
