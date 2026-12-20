"""Small SQLite audit store for the East Godavari risk engine.

The risk API keeps its model inputs read-only. This store records prediction runs
and live-forecast snapshots so the app can show data freshness and recent runs
without changing the existing sensor telemetry database or Supabase schema.
"""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB_PATH = ROOT / "data" / "risk_engine.db"
DB_PATH = DEFAULT_DB_PATH
_LOCK = threading.Lock()


def _db_path() -> Path:
    override = os.environ.get("RISK_ENGINE_DB_PATH", "").strip()
    if not override:
        return Path(DB_PATH)
    candidate = Path(override).expanduser()
    if not candidate.is_absolute():
        raise ValueError("RISK_ENGINE_DB_PATH must be an absolute path")
    return candidate


def _connect() -> sqlite3.Connection:
    db_path = _db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(db_path, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA journal_mode=WAL")
    return connection


def init_db() -> None:
    with _LOCK, _connect() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS prediction_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at_utc TEXT NOT NULL,
                source TEXT NOT NULL,
                location_id TEXT,
                risk_level TEXT NOT NULL,
                probability REAL NOT NULL,
                inputs_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS forecast_run (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at_utc TEXT NOT NULL,
                data_status TEXT NOT NULL,
                forecast_generated_at_utc TEXT NOT NULL,
                payload_sha256 TEXT NOT NULL UNIQUE,
                payload_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_prediction_log_created
                ON prediction_log (created_at_utc DESC);
            """
        )


def record_prediction(source: str, location_id: str | None, prediction: dict[str, Any]) -> None:
    init_db()
    created = datetime.now(timezone.utc).isoformat()
    with _LOCK, _connect() as connection:
        connection.execute(
            "INSERT INTO prediction_log (created_at_utc, source, location_id, risk_level, probability, inputs_json) VALUES (?, ?, ?, ?, ?, ?)",
            (
                created,
                source,
                location_id,
                str(prediction["risk_level"]),
                float(prediction["flood_probability"]),
                json.dumps(prediction.get("inputs", {}), separators=(",", ":")),
            ),
        )


def record_forecast_snapshot(payload: dict[str, Any]) -> bool:
    """Store a forecast snapshot once. Returns True when a new row was written."""
    init_db()
    compact = {
        "generated_at_utc": payload.get("generated_at_utc"),
        "data_status": payload.get("data_status"),
        "horizon_dates": payload.get("horizon_dates", []),
        "location_statuses": {
            item["id"]: {
                "data_status": item.get("data_status"),
                "today_probability_percent": (item.get("today") or {}).get("probability_percent"),
                "today_risk_level": (item.get("today") or {}).get("risk_level"),
            }
            for item in payload.get("locations", [])
        },
    }
    encoded = json.dumps(compact, sort_keys=True, separators=(",", ":"))
    digest = hashlib.sha256(encoded.encode("utf-8")).hexdigest()
    created = datetime.now(timezone.utc).isoformat()
    with _LOCK, _connect() as connection:
        cursor = connection.execute(
            "INSERT OR IGNORE INTO forecast_run (created_at_utc, data_status, forecast_generated_at_utc, payload_sha256, payload_json) VALUES (?, ?, ?, ?, ?)",
            (
                created,
                str(payload.get("data_status", "unavailable")),
                str(payload.get("generated_at_utc", "")),
                digest,
                json.dumps(compact, separators=(",", ":")),
            ),
        )
        return cursor.rowcount > 0


def history_response(limit: int = 10) -> dict[str, Any]:
    init_db()
    bounded = max(1, min(int(limit), 50))
    with _connect() as connection:
        predictions = connection.execute(
            "SELECT id, created_at_utc, source, location_id, risk_level, probability FROM prediction_log ORDER BY id DESC LIMIT ?",
            (bounded,),
        ).fetchall()
        forecasts = connection.execute(
            "SELECT id, created_at_utc, data_status, forecast_generated_at_utc, payload_json FROM forecast_run ORDER BY id DESC LIMIT ?",
            (bounded,),
        ).fetchall()
    return {
        "database": "risk-engine/data/risk_engine.db (SQLite)",
        "predictions": [
            {
                "id": row["id"],
                "created_at_utc": row["created_at_utc"],
                "source": row["source"],
                "location_id": row["location_id"],
                "risk_level": row["risk_level"],
                "probability_percent": round(float(row["probability"]) * 100, 1),
            }
            for row in predictions
        ],
        "forecast_runs": [
            {
                "id": row["id"],
                "created_at_utc": row["created_at_utc"],
                "data_status": row["data_status"],
                "forecast_generated_at_utc": row["forecast_generated_at_utc"],
                "summary": json.loads(row["payload_json"]),
            }
            for row in forecasts
        ],
    }
