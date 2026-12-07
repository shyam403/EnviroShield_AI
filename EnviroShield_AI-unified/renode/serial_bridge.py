"""EnviroShield AI serial bridge.

Renode UART socket -> validated telemetry -> Supabase (secure RPC ingestion).

The bridge is the only component that holds the device-ingestion secret. It is
read from the local environment file (renode/.env) and is never built into the
web bundle or the Android APK.

Every reading is uploaded with a stable ingest key, so a retry after a network
failure is stored at most once. Failed uploads are spooled to a local JSONL file
and retried with backoff; nothing is invented when a reading is missing.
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
DEVICE_ID = os.getenv("DEVICE_ID", "ENVIRO-001")
DEVICE_SECRET = os.getenv("DEVICE_INGEST_SECRET", "")
SIMULATION = os.getenv("DEVICE_SIMULATION", "true").lower() not in ("0", "false", "no")
SPOOL_PATH = Path(os.getenv("BRIDGE_SPOOL_PATH", str(BASE_DIR / ".bridge-spool.jsonl")))
COMMAND_POLL_SECONDS = float(os.getenv("BRIDGE_COMMAND_POLL_SECONDS", "2"))
HTTP_TIMEOUT = float(os.getenv("BRIDGE_HTTP_TIMEOUT", "10"))

# The firmware re-prints the same four values every 2 s. Re-uploading an
# identical snapshot floods the table and lets a Renode value that did not
# change overwrite a newer owner CLOUD SIMULATION reading. Identical readings
# are therefore re-sent only as a keepalive, which also keeps the newest row
# inside the app's 2-minute STALE window.
KEEPALIVE_SECONDS = float(os.getenv("BRIDGE_KEEPALIVE_SECONDS", "30"))
# Do not repeat the "held" notice for every suppressed frame.
HOLD_LOG_SECONDS = 30.0

# Optional local backend mirror (legacy). Disabled unless configured.
TELEMETRY_BACKEND = os.getenv("TELEMETRY_BACKEND", "").strip()

sock = None
sock_lock = threading.Lock()
spool_lock = threading.Lock()

# Deduplication state: signature of the last successfully stored reading.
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
            # Keep retrying quietly: a wall of identical lines hides real errors.
            renode_connect_failures += 1
            if renode_connect_failures == 1 or renode_connect_failures % 30 == 0:
                log(
                    f"Renode not reachable on {RENODE_HOST}:{RENODE_PORT} "
                    f"(attempt {renode_connect_failures}); start renode/enviroshield.resc. "
                    "Retrying every 2s..."
                )
            time.sleep(2)


def send_to_renode(payload: bytes) -> bool:
    """Best-effort write to Renode.

    Reconnection is owned by the reader loop. Reconnecting here while holding
    sock_lock used to block the reader (which needs the same lock) and stall all
    telemetry until Renode came back.
    """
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
# Telemetry validation + upload
# ---------------------------------------------------------------------------

def _number(payload: dict, *names: str):
    for name in names:
        if name in payload and payload[name] is not None:
            value = payload[name]
            if isinstance(value, bool):
                return None
            try:
                return float(value)
            except (TypeError, ValueError):
                return None
    return None


def build_reading(payload: dict) -> dict | None:
    """Validate one Renode reading. Returns None when it must not be uploaded."""
    if not isinstance(payload, dict):
        return None

    water = _number(payload, "water_distance_cm", "waterLevel")
    earthquake = _number(payload, "earthquake_level", "earthquakeLevel")
    air = _number(payload, "air_quality", "airQuality")
    water_quality = _number(payload, "water_quality", "waterQuality")

    if None in (water, earthquake, air, water_quality):
        log(f"REJECTED reading: missing required sensor fields: {json.dumps(payload)[:200]}")
        return None

    ranges = (
        ("water_distance_cm", water, 0, 200),
        ("earthquake_level", earthquake, 0, 100),
        ("air_quality", air, 0, 100),
        ("water_quality", water_quality, 0, 100),
    )
    for name, value, minimum, maximum in ranges:
        if not (minimum <= value <= maximum):
            log(f"REJECTED reading: {name}={value} outside {minimum}-{maximum}")
            return None

    device_id = str(payload.get("device_id") or DEVICE_ID).strip()[:128]
    if not device_id:
        log("REJECTED reading: empty device_id")
        return None

    recorded_at = payload.get("recorded_at") or payload.get("timestamp") or payload.get("created_at")
    if recorded_at:
        try:
            parsed = datetime.fromisoformat(str(recorded_at).replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            # Reject timestamps that cannot be the current simulation run.
            # A reading cannot be from the future by more than a clock skew.
            if parsed > datetime.now(timezone.utc) + timedelta(minutes=5):
                recorded_at = None
            else:
                recorded_at = parsed.astimezone(timezone.utc).isoformat()
        except ValueError:
            log(f"REJECTED timestamp {recorded_at!r}; using receive time")
            recorded_at = None

    return {
        "device_id": device_id,
        "ingest_key": str(payload.get("ingest_key") or uuid.uuid4()),
        "water_distance_cm": water,
        "earthquake_level": earthquake,
        "air_quality": air,
        "water_quality": water_quality,
        "mode": str(payload.get("mode") or "AUTO").upper()[:32],
        "recorded_at": recorded_at,
        "simulation": SIMULATION,
    }


def upload_reading(reading: dict) -> tuple[bool, str]:
    global last_hold_log

    payload = {
        "p_device_id": reading["device_id"],
        "p_secret": DEVICE_SECRET,
        "p_ingest_key": reading["ingest_key"],
        "p_water_distance_cm": reading["water_distance_cm"],
        "p_earthquake_level": reading["earthquake_level"],
        "p_air_quality": reading["air_quality"],
        "p_water_quality": reading["water_quality"],
        "p_mode": reading["mode"],
    }
    if reading.get("recorded_at"):
        payload["p_recorded_at"] = reading["recorded_at"]

    try:
        status, result = rpc("ingest_telemetry", payload)
    except Exception as exc:  # noqa: BLE001 - transport failures are retried
        return False, str(exc)

    if status >= 300:
        return False, f"HTTP {status}"

    row = result if isinstance(result, dict) else (result[0] if result else {})

    # The database suppresses device rows while an owner CLOUD SIMULATION
    # snapshot is fresh. That is a deliberate outcome, not a failure: do not
    # spool it and do not retry it forever.
    if isinstance(row, dict) and row.get("accepted") is False:
        now = time.monotonic()
        if now - last_hold_log > HOLD_LOG_SECONDS:
            last_hold_log = now
            log(
                f"HELD {reading['device_id']} water={reading['water_distance_cm']}cm: "
                f"owner CLOUD SIMULATION active until {row.get('held_until')}; reading not stored"
            )
        return True, "held (owner CLOUD SIMULATION active)"

    if not isinstance(row, dict) or not row.get("id"):
        return False, f"unexpected response: {str(result)[:200]}"

    label = "duplicate (already stored)" if row.get("duplicate") else "stored"
    log(
        f"UPLOAD OK {reading['device_id']} water={reading['water_distance_cm']}cm "
        f"flood={row.get('flood_risk')} sim={row.get('simulation')} -> {label} id={row.get('id')}"
    )
    return True, label


def spool_append(reading: dict) -> None:
    with spool_lock:
        SPOOL_PATH.parent.mkdir(parents=True, exist_ok=True)
        with SPOOL_PATH.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(reading) + "\n")


def spool_drain() -> None:
    """Retry spooled readings oldest-first. Keeps the ingest key, so no duplicates."""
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
            json.dumps({**reading, "source": "renode", "timestamp": reading.get("recorded_at")}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=2) as response:
            log(f"Local backend mirror: HTTP {response.status}")
    except Exception as exc:  # noqa: BLE001 - mirror is optional
        log(f"Local backend mirror failed: {exc}")


def reading_signature(reading: dict) -> tuple:
    return (
        reading["device_id"],
        reading["mode"],
        float(reading["water_distance_cm"]),
        float(reading["earthquake_level"]),
        float(reading["air_quality"]),
        float(reading["water_quality"]),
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
        f"RX {reading['device_id']} water={reading['water_distance_cm']}cm "
        f"quake={reading['earthquake_level']} air={reading['air_quality']} waterQ={reading['water_quality']}"
    )

    signature = reading_signature(reading)
    since_last = time.monotonic() - last_upload_at
    if signature == last_upload_signature and since_last < KEEPALIVE_SECONDS:
        log(
            f"UNCHANGED {reading['device_id']} water={reading['water_distance_cm']}cm; "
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
        try:
            water = int(payload["water_distance_cm"])
            earth = int(payload["earthquake_level"])
            air = int(payload["air_quality"])
            waterq = int(payload["water_quality"])
        except (KeyError, TypeError, ValueError):
            return False, "invalid set payload"
        if not (0 <= water <= 200 and 0 <= earth <= 100 and 0 <= air <= 100 and 0 <= waterq <= 100):
            return False, "value outside allowed range"
        sent = send_to_renode(f"CMD:SET:{water}:{earth}:{air}:{waterq}\n".encode("utf-8"))
        return sent, "set forwarded" if sent else "Renode socket not connected"

    if action == "scenario":
        scenario = str(payload.get("scenario", "")).lower()
        if scenario == "high_flood_risk":
            sent = send_to_renode(b"CMD:SCENARIO:FLOOD\n")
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
                {"p_device_id": DEVICE_ID, "p_secret": DEVICE_SECRET},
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
                    "p_device_id": DEVICE_ID,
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
            try:
                water = int(cmd.get("water_distance_cm", 28))
                earth = int(cmd.get("earthquake_level", 12))
                air = int(cmd.get("air_quality", 74))
                waterq = int(cmd.get("water_quality", 88))
                if not (0 <= water <= 200 and 0 <= earth <= 100 and 0 <= air <= 100 and 0 <= waterq <= 100):
                    recognized = False
                else:
                    success = send_to_renode(f"CMD:SET:{water}:{earth}:{air}:{waterq}\n".encode("utf-8"))
            except (TypeError, ValueError):
                recognized = False
        elif action == "scenario":
            scenario = cmd.get("scenario")
            if scenario == "high_flood_risk":
                success = send_to_renode(b"CMD:SCENARIO:FLOOD\n")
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

            # Read through a local reference: another thread may clear `sock`
            # between the check above and the read.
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
    log(f"Starting EnviroShield serial bridge for {DEVICE_ID} (simulation={SIMULATION})")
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
