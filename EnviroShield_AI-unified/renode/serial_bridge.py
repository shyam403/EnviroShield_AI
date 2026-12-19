"""EnviroShield AI flood serial bridge.

Renode UART socket -> validated flood telemetry -> Supabase (secure RPC ingestion).

The bridge is the only component that holds the device-ingestion secret. It is
read from the local environment file (renode/.env) and is never built into the
web bundle or the Android APK.

Only the flood-only contract in shared/flood_telemetry_contract.json is
accepted and transmitted. Every reading is uploaded with a stable ingest key, so
a retry after a network failure is stored at most once. Failed uploads are
spooled to a local JSONL file and retried with backoff; missing readings stay
NULL and are never invented.
"""

import json
import os
import socket
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent


def load_env_file(path: Path) -> None:
    """Minimal .env loader: KEY=VALUE lines, no dependency on python-dotenv."""
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


load_env_file(BASE_DIR / ".env")
load_env_file(BASE_DIR.parent / ".env")

RENODE_HOST = os.getenv("RENODE_HOST", "127.0.0.1")
RENODE_PORT = int(os.getenv("RENODE_PORT", "12345"))
COMMAND_PORT = int(os.getenv("BRIDGE_COMMAND_PORT", "3002"))

SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY") or os.getenv("SUPABASE_ANON_KEY", "")
STATION_ID = os.getenv("STATION_ID") or os.getenv("DEVICE_ID", "ENVIRO-001")
STATION_NAME = os.getenv("STATION_NAME", "Godavari Basin river gauge (simulated)")
DEVICE_SECRET = os.getenv("DEVICE_INGEST_SECRET", "")
SIMULATION = os.getenv("DEVICE_SIMULATION", "true").lower() not in ("0", "false", "no")
SPOOL_PATH = Path(os.getenv("BRIDGE_SPOOL_PATH", str(BASE_DIR / ".bridge-spool.jsonl")))
COMMAND_POLL_SECONDS = float(os.getenv("BRIDGE_COMMAND_POLL_SECONDS", "2"))
HTTP_TIMEOUT = float(os.getenv("BRIDGE_HTTP_TIMEOUT", "10"))
KEEPALIVE_SECONDS = float(os.getenv("BRIDGE_KEEPALIVE_SECONDS", "30"))
HOLD_LOG_SECONDS = 30.0
TELEMETRY_BACKEND = os.getenv("TELEMETRY_BACKEND", "").strip()

# Default station coordinates (Kakinada District / Godavari Basin demo position).
DEFAULT_LATITUDE = float(os.getenv("STATION_LATITUDE", "16.9891"))
DEFAULT_LONGITUDE = float(os.getenv("STATION_LONGITUDE", "82.2475"))

FIELDS = (
    ("rainfall_intensity_mm_h", 0.0, 500.0, True),
    ("rainfall_24h_mm", 0.0, 2000.0, False),
    ("rainfall_72h_mm", 0.0, 4000.0, False),
    ("river_water_level_m", 0.0, 30.0, True),
    ("water_level_rise_rate_m_h", -5.0, 10.0, False),
    ("river_discharge_m3_s", 0.0, 10000.0, False),
    ("soil_moisture_pct", 0.0, 100.0, True),
    ("reservoir_level_m", 0.0, 50.0, True),
    ("reservoir_inflow_m3_s", 0.0, 5000.0, False),
    ("reservoir_outflow_m3_s", 0.0, 5000.0, False),
)

PROVENANCE_DEFAULT = {
    "rainfall_intensity_mm_h": "simulated_direct_sensor",
    "rainfall_24h_mm": "derived",
    "rainfall_72h_mm": "derived",
    "river_water_level_m": "simulated_direct_sensor",
    "water_level_rise_rate_m_h": "derived",
    "river_discharge_m3_s": "derived",
    "soil_moisture_pct": "simulated_direct_sensor",
    "reservoir_level_m": "simulated_direct_sensor",
    "reservoir_inflow_m3_s": "derived",
    "reservoir_outflow_m3_s": "derived",
}

sock = None
sock_lock = threading.Lock()
spool_lock = threading.Lock()
last_upload_signature = None
last_upload_at = 0.0
last_hold_log = 0.0
renode_connect_failures = 0


def log(message: str) -> None:
    print(f"[{datetime.now(timezone.utc).strftime('%H:%M:%S')}] {message}", flush=True)


def rpc(function_name: str, payload: dict) -> tuple[int, object]:
    """Call a Supabase PostgREST RPC with the publishable (public) key."""
    if not SUPABASE_URL or not SUPABASE_KEY:
        raise RuntimeError("SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY are not configured")

    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        f"{SUPABASE_URL}/rest/v1/rpc/{function_name}",
        body,
        {
            "Content-Type": "application/json",
            "apikey": SUPABASE_KEY,
            "Authorization": f"Bearer {SUPABASE_KEY}",
            "Prefer": "return=representation",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT) as response:
            raw = response.read().decode("utf-8")
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code}: {raw[:300]}") from exc


# ---------------------------------------------------------------------------
# Renode UART socket
# ---------------------------------------------------------------------------

def connect_to_renode() -> None:
    global sock, renode_connect_failures
    while True:
        try:
            if sock is not None:
                try:
                    sock.close()
                except OSError:
                    pass
                sock = None
            if renode_connect_failures == 0:
                log(f"Attempting to connect to Renode on {RENODE_HOST}:{RENODE_PORT}")
            new_sock = socket.create_connection((RENODE_HOST, RENODE_PORT), timeout=2)
            new_sock.settimeout(1)
            sock = new_sock
            renode_connect_failures = 0
            log(f"Connected to Renode on {RENODE_HOST}:{RENODE_PORT}")
            return
        except OSError:
            renode_connect_failures += 1
            if renode_connect_failures == 1 or renode_connect_failures % 30 == 0:
                log(
                    f"Renode not reachable on {RENODE_HOST}:{RENODE_PORT} "
                    f"(attempt {renode_connect_failures}); start renode/enviroshield.resc. "
                    "Retrying every 2s..."
                )
            time.sleep(2)


def send_to_renode(payload: bytes) -> bool:
    with sock_lock:
        current = sock
        if current is None:
            return False
        try:
            current.sendall(payload)
            return True
        except OSError:
            log("Renode socket closed while sending; the reader will reconnect.")
            return False


# ---------------------------------------------------------------------------
# Flood telemetry validation + upload
# ---------------------------------------------------------------------------

def _number(payload: dict, name: str):
    if name not in payload or payload[name] is None:
        return None
    value = payload[name]
    if isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def build_reading(payload: dict) -> dict | None:
    """Validate one Renode flood reading. Returns None when it must not be uploaded."""
    if not isinstance(payload, dict):
        return None
    if "earthquake_level" in payload or "air_quality" in payload or "water_quality" in payload:
        log("REJECTED reading: obsolete pollution/earthquake telemetry is not accepted")
        return None

    station_id = str(payload.get("station_id") or STATION_ID).strip()[:128]
    if not station_id:
        log("REJECTED reading: empty station_id")
        return None

    reading = {
        "station_id": station_id,
        "station_name": str(payload.get("station_name") or STATION_NAME)[:128],
        "mode": str(payload.get("mode") or "AUTO").upper()[:32],
        "simulation": SIMULATION,
        "provenance": dict(PROVENANCE_DEFAULT),
    }
    if isinstance(payload.get("provenance"), dict):
        for key, value in payload["provenance"].items():
            if key in PROVENANCE_DEFAULT and value in (
                "simulated_direct_sensor",
                "derived",
                "external_weather",
            ):
                reading["provenance"][key] = value

    for name, minimum, maximum, required in FIELDS:
        value = _number(payload, name)
        if value is None:
            if required:
                log(f"REJECTED reading: missing required flood field {name}")
                return None
            reading[name] = None
            continue
        if not (minimum <= value <= maximum):
            log(f"REJECTED reading: {name}={value} outside {minimum}-{maximum}")
            return None
        reading[name] = value

    latitude = _number(payload, "latitude")
    longitude = _number(payload, "longitude")
    if (latitude is None) != (longitude is None):
        log("REJECTED reading: latitude and longitude must be supplied together")
        return None
    if latitude is None:
        latitude, longitude = DEFAULT_LATITUDE, DEFAULT_LONGITUDE
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        log("REJECTED reading: station coordinate outside range")
        return None
    reading["latitude"] = latitude
    reading["longitude"] = longitude

    recorded_at = payload.get("sensor_timestamp") or payload.get("recorded_at") or payload.get("timestamp")
    if recorded_at:
        try:
            parsed = datetime.fromisoformat(str(recorded_at).replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            if parsed > datetime.now(timezone.utc) + timedelta(minutes=5):
                recorded_at = None
            else:
                recorded_at = parsed.astimezone(timezone.utc).isoformat()
        except ValueError:
            log(f"REJECTED timestamp {recorded_at!r}; using receive time")
            recorded_at = None
    if not recorded_at:
        recorded_at = datetime.now(timezone.utc).isoformat()
    reading["sensor_timestamp"] = recorded_at
    reading["ingest_key"] = str(payload.get("ingest_key") or uuid.uuid4())
    return reading


def upload_reading(reading: dict) -> tuple[bool, str]:
    global last_hold_log

    payload = {
        "p_station_id": reading["station_id"],
        "p_secret": DEVICE_SECRET,
        "p_ingest_key": reading["ingest_key"],
        "p_rainfall_intensity_mm_h": reading["rainfall_intensity_mm_h"],
        "p_rainfall_24h_mm": reading["rainfall_24h_mm"],
        "p_rainfall_72h_mm": reading["rainfall_72h_mm"],
        "p_river_water_level_m": reading["river_water_level_m"],
        "p_water_level_rise_rate_m_h": reading["water_level_rise_rate_m_h"],
        "p_river_discharge_m3_s": reading["river_discharge_m3_s"],
        "p_soil_moisture_pct": reading["soil_moisture_pct"],
        "p_reservoir_level_m": reading["reservoir_level_m"],
        "p_reservoir_inflow_m3_s": reading["reservoir_inflow_m3_s"],
        "p_reservoir_outflow_m3_s": reading["reservoir_outflow_m3_s"],
        "p_latitude": reading["latitude"],
        "p_longitude": reading["longitude"],
        "p_sensor_timestamp": reading["sensor_timestamp"],
        "p_mode": reading["mode"],
        "p_provenance": reading["provenance"],
    }

    try:
        status, result = rpc("ingest_flood_telemetry", payload)
    except Exception as exc:  # noqa: BLE001 - transport failures are retried
        return False, str(exc)

    if status >= 300:
        return False, f"HTTP {status}"

    row = result if isinstance(result, dict) else (result[0] if result else {})
    if isinstance(row, dict) and row.get("accepted") is False:
        now = time.monotonic()
        if now - last_hold_log > HOLD_LOG_SECONDS:
            last_hold_log = now
            log(
                f"HELD {reading['station_id']} level={reading['river_water_level_m']}m: "
                f"owner CLOUD SIMULATION active until {row.get('held_until')}; reading not stored"
            )
        return True, "held (owner CLOUD SIMULATION active)"

    if not isinstance(row, dict) or not row.get("id"):
        return False, f"unexpected response: {str(result)[:200]}"

    label = "duplicate (already stored)" if row.get("duplicate") else "stored"
    log(
        f"UPLOAD OK {reading['station_id']} level={reading['river_water_level_m']}m "
        f"rain={reading['rainfall_intensity_mm_h']}mm/h risk={row.get('risk_level')} "
        f"sim={row.get('simulation')} -> {label} id={row.get('id')}"
    )
    return True, label


def spool_append(reading: dict) -> None:
    with spool_lock:
        SPOOL_PATH.parent.mkdir(parents=True, exist_ok=True)
        with SPOOL_PATH.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(reading) + "\n")


def spool_drain() -> None:
    with spool_lock:
        if not SPOOL_PATH.exists():
            return
        lines = [line for line in SPOOL_PATH.read_text(encoding="utf-8").splitlines() if line.strip()]
    if not lines:
        SPOOL_PATH.unlink(missing_ok=True)
        return

    remaining = []
    for index, line in enumerate(lines):
        try:
            reading = json.loads(line)
        except json.JSONDecodeError:
            continue
        ok, detail = upload_reading(reading)
        if not ok:
            log(f"SPOOL retry failed ({detail}); keeping {len(lines) - index} reading(s)")
            remaining.extend(lines[index:])
            break

    with spool_lock:
        if remaining:
            SPOOL_PATH.write_text("\n".join(remaining) + "\n", encoding="utf-8")
        else:
            SPOOL_PATH.unlink(missing_ok=True)
            log("SPOOL empty: all queued readings uploaded")


def forward_to_local_backend(reading: dict) -> None:
    if not TELEMETRY_BACKEND:
        return
    try:
        request = urllib.request.Request(
            TELEMETRY_BACKEND,
            json.dumps({**reading, "source": "renode"}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=2) as response:
            log(f"Local backend mirror: HTTP {response.status}")
    except Exception as exc:  # noqa: BLE001 - mirror is optional
        log(f"Local backend mirror failed: {exc}")


def reading_signature(reading: dict) -> tuple:
    return (
        reading["station_id"],
        reading["mode"],
        tuple(float(reading.get(name) or 0.0) for name, _, _, _ in FIELDS),
    )


def forward_telemetry(line: str) -> None:
    global last_upload_signature, last_upload_at
    try:
        payload = json.loads(line)
    except json.JSONDecodeError:
        log(f"REJECTED non-JSON line: {line[:200]}")
        return

    reading = build_reading(payload)
    if reading is None:
        return

    log(
        f"RX {reading['station_id']} level={reading['river_water_level_m']}m "
        f"rain={reading['rainfall_intensity_mm_h']}mm/h soil={reading['soil_moisture_pct']}% "
        f"reservoir={reading['reservoir_level_m']}m"
    )

    signature = reading_signature(reading)
    since_last = time.monotonic() - last_upload_at
    if signature == last_upload_signature and since_last < KEEPALIVE_SECONDS:
        log(
            f"UNCHANGED {reading['station_id']} level={reading['river_water_level_m']}m; "
            f"no upload ({since_last:.0f}s since last, keepalive {KEEPALIVE_SECONDS:.0f}s)"
        )
        return

    ok, detail = upload_reading(reading)
    if ok:
        last_upload_signature = signature
        last_upload_at = time.monotonic()
    else:
        log(f"UPLOAD FAILED ({detail}); spooling for retry")
        spool_append(reading)

    forward_to_local_backend(reading)


def spool_worker() -> None:
    backoff = 2
    while True:
        time.sleep(backoff)
        try:
            spool_drain()
            backoff = 2 if not SPOOL_PATH.exists() else min(backoff * 2, 60)
        except Exception as exc:  # noqa: BLE001
            log(f"SPOOL worker error: {exc}")
            backoff = min(backoff * 2, 60)


# ---------------------------------------------------------------------------
# Cloud command queue (owner app -> bridge -> Renode)
# ---------------------------------------------------------------------------

def _set_command(payload: dict) -> tuple[bool, str]:
    try:
        rain = int(round(float(payload["rainfall_intensity_mm_h"]) * 10))
        level = int(round(float(payload["river_water_level_m"]) * 100))
        soil = int(round(float(payload["soil_moisture_pct"])))
        res = int(round(float(payload["reservoir_level_m"]) * 100))
        rise = int(round(float(payload.get("water_level_rise_rate_m_h", 0)) * 100))
    except (KeyError, TypeError, ValueError):
        return False, "invalid flood set payload"
    if not (0 <= rain <= 5000 and 0 <= level <= 3000 and 0 <= soil <= 100 and 0 <= res <= 5000):
        return False, "flood value outside allowed range"
    if not (-500 <= rise <= 1000):
        return False, "rise rate outside allowed range"
    sent = send_to_renode(f"CMD:SET:{rain}:{level}:{soil}:{res}:{rise}\n".encode("utf-8"))
    return sent, "set forwarded" if sent else "Renode socket not connected"


def execute_command(command: dict) -> tuple[bool, str]:
    action = command.get("action")
    payload = command.get("payload") or {}

    if action == "mode":
        mode = str(payload.get("mode", "auto")).lower()
        if mode not in ("auto", "manual"):
            return False, f"invalid mode {mode!r}"
        sent = send_to_renode(f"CMD:MODE:{mode}\n".encode("utf-8"))
        return sent, "mode forwarded" if sent else "Renode socket not connected"

    if action == "set":
        return _set_command(payload)

    if action == "scenario":
        scenario = str(payload.get("scenario", "")).lower()
        if scenario in ("high_flood_risk", "flood", "flood_high"):
            sent = send_to_renode(b"CMD:SCENARIO:FLOOD\n")
        elif scenario in ("reservoir_surge", "reservoir"):
            sent = send_to_renode(b"CMD:SCENARIO:RESERVOIR\n")
        elif scenario == "normal":
            sent = send_to_renode(b"CMD:SCENARIO:NORMAL\n")
        else:
            return False, f"unknown scenario {scenario!r}"
        return sent, "scenario forwarded" if sent else "Renode socket not connected"

    return False, f"unknown action {action!r}"


def command_worker() -> None:
    while True:
        time.sleep(COMMAND_POLL_SECONDS)
        try:
            status, result = rpc(
                "claim_simulation_command",
                {"p_device_id": STATION_ID, "p_secret": DEVICE_SECRET},
            )
            if status >= 300 or not result:
                continue
            command = result if isinstance(result, dict) else result[0]
            if not command or not command.get("id"):
                continue
            log(f"CLOUD COMMAND {command.get('action')} {json.dumps(command.get('payload'))[:200]}")
            ok, detail = execute_command(command)
            rpc(
                "finish_simulation_command",
                {
                    "p_device_id": STATION_ID,
                    "p_secret": DEVICE_SECRET,
                    "p_id": command["id"],
                    "p_status": "done" if ok else "failed",
                    "p_result": detail,
                },
            )
            log(f"CLOUD COMMAND {command['id']} -> {'done' if ok else 'failed'}: {detail}")
        except Exception as exc:  # noqa: BLE001 - keep polling
            log(f"Command poll error: {exc}")


# ---------------------------------------------------------------------------
# Local HTTP command endpoint (unchanged local-only control path)
# ---------------------------------------------------------------------------

class CommandHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path not in ("/", "/command"):
            self.send_error(404)
            return
        content_length = int(self.headers.get("Content-Length", "0"))
        post_data = self.rfile.read(content_length)
        try:
            cmd = json.loads(post_data.decode("utf-8"))
        except json.JSONDecodeError:
            self.send_response(400)
            self.end_headers()
            self.wfile.write(b'{"status":"error","message":"invalid json"}')
            return

        action = cmd.get("action")
        success = False
        recognized = True

        if action == "mode":
            mode_val = str(cmd.get("mode", "auto")).lower()
            if mode_val not in ("auto", "manual"):
                recognized = False
            else:
                success = send_to_renode(f"CMD:MODE:{mode_val}\n".encode("utf-8"))
        elif action == "set":
            ok, detail = _set_command(cmd)
            if not ok and detail != "Renode socket not connected":
                recognized = False
            else:
                success = ok
        elif action == "scenario":
            scenario = cmd.get("scenario")
            if scenario in ("high_flood_risk", "flood", "flood_high"):
                success = send_to_renode(b"CMD:SCENARIO:FLOOD\n")
            elif scenario in ("reservoir_surge", "reservoir"):
                success = send_to_renode(b"CMD:SCENARIO:RESERVOIR\n")
            elif scenario == "normal":
                success = send_to_renode(b"CMD:SCENARIO:NORMAL\n")
            else:
                recognized = False
        else:
            recognized = False

        if not recognized:
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"status":"error","message":"invalid command"}')
            return

        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(
            json.dumps({"status": "ok" if success else "deferred", "connected": sock is not None}).encode("utf-8")
        )

    def log_message(self, format, *args):
        log(f"[HTTP {self.address_string()}] {format % args}")


def run_http_server():
    server = HTTPServer(("127.0.0.1", COMMAND_PORT), CommandHandler)
    log(f"Local command server running on port {COMMAND_PORT}")
    server.serve_forever()


# ---------------------------------------------------------------------------
# Main loop
# ---------------------------------------------------------------------------

def read_from_renode():
    global sock
    buffer = ""

    while True:
        try:
            current = sock
            if current is None:
                connect_to_renode()
                buffer = ""
                continue

            data = current.recv(4096)
            if not data:
                log("Renode closed the socket. Reconnecting...")
                if sock is current:
                    sock = None
                buffer = ""
                continue

            buffer += data.decode("utf-8", errors="ignore")
            while "\n" in buffer:
                line, buffer = buffer.split("\n", 1)
                line = line.strip()
                if not line:
                    continue
                if line.startswith("{") and line.endswith("}"):
                    forward_telemetry(line)
                else:
                    log(f"RX {line}")
        except socket.timeout:
            continue
        except OSError as exc:
            log(f"UART Bridge Error: {exc}")
            sock = None
            buffer = ""
            time.sleep(2)


if __name__ == "__main__":
    log(f"Starting EnviroShield FLOOD serial bridge for {STATION_ID} (simulation={SIMULATION})")
    if not SUPABASE_URL or not SUPABASE_KEY:
        log("WARNING: SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY missing; cloud upload disabled")
    if not DEVICE_SECRET:
        log("WARNING: DEVICE_INGEST_SECRET missing; cloud upload will be rejected")
    if SPOOL_PATH.exists():
        log(f"Found {len(SPOOL_PATH.read_text(encoding='utf-8').splitlines())} spooled reading(s) to retry")

    threading.Thread(target=run_http_server, daemon=True).start()
    threading.Thread(target=spool_worker, daemon=True).start()
    if SUPABASE_URL and SUPABASE_KEY and DEVICE_SECRET:
        threading.Thread(target=command_worker, daemon=True).start()

    read_from_renode()
