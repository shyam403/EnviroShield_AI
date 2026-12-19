"""Shared pytest fixtures for the East Godavari flood-risk engine tests.

All tests use a temporary SQLite audit database and mocked external forecast
responses. No external API, production database or real user data is used.
The trained model artifact in risk-engine/model/ is the real artifact.
"""
from __future__ import annotations

import copy
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from risk_engine import api, live, service, storage


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "risk_engine_test.db")
    yield


@pytest.fixture()
def client():
    return TestClient(api.app)


@pytest.fixture()
def valid_features():
    return dict(service.inputs_response()["features"])


def build_fake_live_payload(features, *, location_status="ok", river_status="ok"):
    locations_doc = service.load_locations_doc()
    horizon = ["2026-12-19", "2026-12-20"]
    location_payloads = {}
    for loc in locations_doc["locations"]:
        if loc["id"] == "kakinada" and location_status == "unavailable":
            location_payloads[loc["id"]] = {
                "status": "unavailable",
                "reason": "Simulated weather timeout",
            }
            continue
        location_payloads[loc["id"]] = {
            "status": "ok",
            "source": "test fixture (mocked Open-Meteo)",
            "response_latitude": loc["lat"],
            "response_longitude": loc["lng"],
            "elevation_m": 12.0,
            "target_dates": list(horizon),
            "days": {day: copy.deepcopy(features) for day in horizon},
        }
    generated = datetime.now(timezone.utc).isoformat()
    return {
        "status": "live" if river_status == "ok" else "unavailable",
        "generated_at_utc": generated,
        "fetched_epoch": 1797000000.0,
        "horizon_dates": horizon,
        "locations": location_payloads,
        "river": {
            "status": river_status,
            "response_latitude": 16.975,
            "response_longitude": 81.725,
            "error": None if river_status == "ok" else "Simulated river timeout",
        },
        "errors": [] if river_status == "ok" else ["Simulated river timeout"],
        "weather_note": "Mocked forecast fixture (TEST).",
        "forecast_horizon_note": "Mocked horizon note.",
    }


@pytest.fixture()
def mocked_live(monkeypatch, valid_features):
    payload = build_fake_live_payload(valid_features)

    def fake_get_live_forecast(force=False):
        return copy.deepcopy(payload), True

    monkeypatch.setattr(live, "get_live_forecast", fake_get_live_forecast)
    return payload
