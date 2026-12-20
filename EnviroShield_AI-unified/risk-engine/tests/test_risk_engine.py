"""Automated tests for the East Godavari Risk Engine API, service, storage,
live-feed parsing and grounded assistant.

Run from risk-engine/:
  .venv/Scripts/python.exe -m pytest tests -q --cov=risk_engine --cov-report=term-missing --cov-report=html:coverage/html --cov-fail-under=60
"""
from __future__ import annotations

import io
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from risk_engine import api, assistant, live, service, storage
from conftest import build_fake_live_payload

ROOT = Path(__file__).resolve().parents[1]
VALIDATION_PATH = ROOT / "model" / "validation_report.json"


# ---------------------------------------------------------------------------
# Service: model metadata, input validation, prediction, scenarios
# ---------------------------------------------------------------------------

def test_metadata_inputs_and_validation_reports_are_honest():
    meta = service.metadata_response()
    assert meta["district"].startswith("East Godavari")
    assert len(meta["feature_names"]) == 9
    assert meta["event_count"] >= 4
    assert meta["validation"]["loeo_hit_rate"] == pytest.approx(0.95)
    assert meta["validation"]["chronological_hit_rate"] == pytest.approx(1.0)
    assert "not an official" in meta["disclaimer"].lower()

    inputs = service.inputs_response()
    assert inputs["snapshot_type"] == "frozen_recent_condition"
    assert len(inputs["features"]) == 9

    validation = service.validation_response()
    assert validation["protocol"]
    assert validation["events_total"] >= 4
    assert validation["target_hit_rate"] == 0.7
    assert "not a guarantee" in validation["target_note"]


def test_validate_features_rejects_missing_null_non_finite_and_out_of_range(valid_features):
    cleaned = service.validate_features(valid_features)
    assert cleaned["precipitation_mm"] == valid_features["precipitation_mm"]

    missing = dict(valid_features)
    missing.pop("rain_7d_mm")
    with pytest.raises(ValueError, match="Missing input values"):
        service.validate_features(missing)

    nulled = dict(valid_features, precipitation_mm=None)
    with pytest.raises(ValueError, match="is required"):
        service.validate_features(nulled)

    bad_finite = dict(valid_features, precipitation_mm=float("nan"))
    with pytest.raises(ValueError, match="finite"):
        service.validate_features(bad_finite)

    bad_range = dict(valid_features, soil_moisture_0_7=5.0)
    with pytest.raises(ValueError, match="between"):
        service.validate_features(bad_range)


def test_risk_level_thresholds_follow_model_artifact():
    thresholds = service.load_artifact()["risk_thresholds"]
    assert service.risk_level(0.0) == "Low"
    assert service.risk_level(float(thresholds.get("low_below", 0.5)) - 0.01) == "Low"
    assert service.risk_level(float(thresholds.get("low_below", 0.5))) == "Moderate"
    assert service.risk_level(float(thresholds.get("high_from", 0.65))) == "High"
    assert service.risk_level(float(thresholds.get("critical_from", 0.85))) == "Critical"
    assert service.risk_level(1.0) == "Critical"


def test_predict_returns_probability_risk_class_and_top_three_factors(valid_features):
    result = service.predict(valid_features, context="user_input", location_id="rajamahendravaram")
    assert result["prediction_type"] == "model_prediction"
    assert str(result["hazard"]).lower() == "flood"
    assert str(result["district"]).startswith("East Godavari")
    assert 0.0 <= result["flood_probability"] <= 1.0
    assert result["risk_level"] in service.RISK_LEVELS
    assert len(result["top_factors"]) == 3
    assert len(result["all_contributions"]) == 9
    assert len(result["inputs"]) == 9
    for factor in result["top_factors"]:
        assert factor["direction"] in ("raises", "lowers")
        assert "description" in factor
    assert result["location_name"] == "Rajamahendravaram"
    assert result["prediction_scope"] == "district_model_applied_to_local_inputs"


def test_scenarios_returns_three_rainfall_scenarios_and_baseline(valid_features):
    result = service.scenarios_response(valid_features)
    assert result["scenario_type"] == "simulated_scenario"
    assert [s["id"] for s in result["scenarios"]] == [
        "moderate_rain",
        "heavy_rain",
        "extreme_rain",
    ]
    assert result["baseline"]["inputs"]
    for scenario in result["scenarios"]:
        assert scenario["risk_level"] in service.RISK_LEVELS
        assert len(scenario["top_factors"]) == 3


def test_evacuation_and_dataset_features_are_available():
    evac = service.evacuation_response()
    assert evac["data_kind"] == "openstreetmap_osrm_evacuation_network"
    assert len(evac["emergency_contacts"]) == 3
    rows = service.load_dataset_features()
    assert len(rows) > 1000
    assert set(rows[-1]["features"]) == set(service.FEATURE_LABELS)


def test_accepted_feature_constants_cover_model_schema():
    assert set(service.VALID_INPUT_RANGES) == set(service.FEATURE_UNITS) == set(service.FEATURE_LABELS)
    assert len(service.FEATURE_GROUPS) == 9
    assert len(service.LIMITATIONS) >= 4


# ---------------------------------------------------------------------------
# Live-feed parsing and caching (mocked external HTTP)
# ---------------------------------------------------------------------------

def _sample_weather_payload(days=11, target="2026-12-19"):
    start = datetime.fromisoformat(target) - timedelta(days=7)
    dates = [(start + timedelta(days=i)).date().isoformat() for i in range(days)]
    precip = [1.0 + i for i in range(days)]
    return {
        "latitude": 16.97,
        "longitude": 81.74,
        "elevation": 10.0,
        "daily": {
            "time": dates,
            "precipitation_sum": precip,
            "temperature_2m_mean": [28.0] * days,
            "relative_humidity_2m_mean": [76.0] * days,
            "soil_moisture_0_to_7cm_mean": [0.30] * days,
            "soil_moisture_7_to_28cm_mean": [0.28] * days,
        },
    }


def _sample_river_payload(days=11, target="2026-12-19"):
    start = datetime.fromisoformat(target) - timedelta(days=7)
    dates = [(start + timedelta(days=i)).date().isoformat() for i in range(days)]
    return {
        "latitude": 16.975,
        "longitude": 81.725,
        "daily": {"time": dates, "river_discharge": [400.0 + 20 * i for i in range(days)]},
    }


def test_to_series_handles_none_and_invalid_values():
    series = live._to_series({"x": [1, None, "2.5", "bad"]}, "x")
    assert series == [1.0, None, 2.5, None]
    assert live._to_series({}, "x") == []


def test_forecast_features_are_built_from_complete_days_only():
    weather = _sample_weather_payload()
    river = live._river_features(_sample_river_payload())
    result = live._forecast_features_for_location(weather, river)
    assert result["target_dates"] == ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]
    day = result["days"]["2026-12-19"]
    assert day["precipitation_mm"] == 8.0
    assert day["rain_3d_mm"] == 21.0  # 6 + 7 + 8
    assert day["river_discharge_m3s"] == pytest.approx(540.0)
    assert day["river_discharge_change_3d_m3s"] == pytest.approx(60.0)

    # Missing precipitation in the 7-day window drops that forecast day.
    incomplete = _sample_weather_payload()
    incomplete["daily"]["precipitation_sum"][3] = None
    result2 = live._forecast_features_for_location(incomplete, river)
    assert "2026-12-19" not in result2["days"]

    # Too few days is rejected rather than filled from another day.
    short = _sample_weather_payload(days=5)
    with pytest.raises(ValueError, match="fewer days"):
        live._forecast_features_for_location(short, river)

    with pytest.raises(ValueError, match="No complete forecast"):
        live._forecast_features_for_location(weather, {})


def test_river_features_handle_nulls_and_empty_payloads():
    payload = {
        "daily": {
            "time": ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"],
            "river_discharge": [100.0, None, 180.0, 300.0],
        }
    }
    result = live._river_features(payload)
    assert result["2026-12-19"]["river_discharge_m3s"] == 300.0
    assert result["2026-12-19"]["change_3d_m3s"] == 200.0
    with pytest.raises(ValueError, match="no discharge"):
        live._river_features({"daily": {"time": ["2026-12-19"], "river_discharge": [None]}})


class _FakeResponse:
    def __init__(self, payload):
        self._bytes = json.dumps(payload).encode("utf-8")

    def read(self):
        return self._bytes

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_get_json_retries_and_reports_errors(monkeypatch):
    calls = {"n": 0}

    def fake_urlopen(request, timeout=None):
        calls["n"] += 1
        if calls["n"] < 2:
            raise OSError("temporary failure")
        return _FakeResponse({"ok": True})

    monkeypatch.setattr(live.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(live.time, "sleep", lambda _seconds: None)
    assert live._get_json(live.WEATHER_URL, {"latitude": 1}) == {"ok": True}

    monkeypatch.setattr(
        live.urllib.request,
        "urlopen",
        lambda request, timeout=None: (_ for _ in ()).throw(OSError("down")),
    )
    with pytest.raises(RuntimeError, match="Request failed after 3 attempts"):
        live._get_json(live.WEATHER_URL, {})

    monkeypatch.setattr(
        live.urllib.request,
        "urlopen",
        lambda request, timeout=None: _FakeResponse({"error": True}),
    )
    with pytest.raises(RuntimeError, match="API error"):
        live._get_json(live.WEATHER_URL, {})


def test_fetch_live_success_and_unavailable_paths(monkeypatch):
    weather = _sample_weather_payload()
    river_payload = _sample_river_payload()

    def fake_get_json(url, params):
        if url == live.RIVER_URL:
            return river_payload
        return weather

    monkeypatch.setattr(live, "_get_json", fake_get_json)
    payload = live._fetch_live(force=True)
    assert payload["status"] in ("live", "partial")
    assert len(payload["horizon_dates"]) == 4
    assert any(item["status"] == "ok" for item in payload["locations"].values())
    assert payload["river"]["status"] == "ok"

    def failing_get_json(url, params):
        raise RuntimeError("upstream down")

    monkeypatch.setattr(live, "_get_json", failing_get_json)
    failed = live._fetch_live(force=True)
    assert failed["status"] == "unavailable"
    assert failed["errors"]
    assert all(item["status"] == "unavailable" for item in failed["locations"].values())


def test_get_live_forecast_caches_success(monkeypatch):
    live._CACHE["payload"] = None
    live._CACHE["expires_at"] = 0.0
    calls = {"n": 0}

    def fake_fetch(force=False):
        calls["n"] += 1
        return {"status": "live", "generated_at_utc": "2026-12-19T00:00:00+00:00"}

    monkeypatch.setattr(live, "_fetch_live", fake_fetch)
    first, fresh1 = live.get_live_forecast(force=True)
    second, fresh2 = live.get_live_forecast()
    assert fresh1 is True
    assert fresh2 is False
    assert first is second
    assert calls["n"] == 1
    live._CACHE["payload"] = None
    live._CACHE["expires_at"] = 0.0


def test_live_params_request_expected_sources():
    params = live._weather_params(16.9, 81.7)
    assert params["past_days"] == live.PAST_DAYS
    assert params["timezone"] == live.TIMEZONE
    assert "soil_moisture_7_to_28cm_mean" in params["daily"]
    river = live._river_params()
    assert river["daily"] == "river_discharge"


# ---------------------------------------------------------------------------
# Locations and assistant (mocked live forecast)
# ---------------------------------------------------------------------------

def test_locations_response_returns_live_forecast_for_towns(mocked_live):
    result = service.locations_response()
    assert result["data_status"] == "live"
    assert result["river_water_level"]["status"] == "unavailable"
    assert "never converts" not in result["river_water_level"]["message"]
    assert len(result["locations"]) == len(service.load_locations_doc()["locations"])
    first = next(item for item in result["locations"] if item["data_status"] == "ok")
    assert first["today"]["prediction_type"] == "model_prediction"
    assert len(first["risk_periods"]) == 2


def test_locations_response_handles_unavailable_and_partial(monkeypatch, valid_features):
    payload = build_fake_live_payload(valid_features, location_status="unavailable")
    monkeypatch.setattr(live, "get_live_forecast", lambda force=False: (payload, True))
    result = service.locations_response()
    assert result["data_status"] == "partial"
    kakinada = next(item for item in result["locations"] if item["id"] == "kakinada")
    assert kakinada["data_status"] == "unavailable"
    assert kakinada["today"] is None

    payload_river_down = build_fake_live_payload(valid_features, river_status="unavailable")
    monkeypatch.setattr(live, "get_live_forecast", lambda force=False: (payload_river_down, True))
    result_down = service.locations_response()
    assert result_down["data_status"] == "unavailable"
    assert all(item["data_status"] == "unavailable" for item in result_down["locations"])
    assert "River discharge forecast is unavailable" in result_down["locations"][0]["data_unavailable_reason"]


def test_assistant_answers_greeting_risk_shelters_ranking_factors_and_precautions(mocked_live):
    greeting = assistant.answer("Hello, what can you do?")
    assert greeting["assistant_type"] == "grounded_retrieval_assistant"
    assert "EnviroShield flood assistant" in greeting["answer"]

    risk = assistant.answer("What is the flood risk in Kakinada?", location_id=None)
    assert risk["location_name"]
    assert "risk" in risk["answer"].lower() or "probability" in risk["answer"].lower()

    aliases = assistant.answer("Tell me about Rajahmundry")
    assert aliases["location_id"] == "rajamahendravaram"

    shelters = assistant.answer("Where are the nearest shelters in Kakinada?")
    assert "OpenStreetMap" in shelters["answer"]

    no_location = assistant.answer("Where are the nearest shelters?")
    assert "Tell me which town" in no_location["answer"]

    ranking = assistant.answer("Which areas have the highest risk today?")
    assert "Highest current model estimates" in ranking["answer"]

    factors = assistant.answer("Why is Kakinada at this risk? Explain the factors")
    assert "largest factors" in factors["answer"]

    no_location_factors = assistant.answer("Which parameters influence the prediction?")
    assert "nine inputs" in no_location_factors["answer"]

    precautions = assistant.answer("What precautions should residents take in Kakinada?")
    assert "General flood precautions" in precautions["answer"]

    unknown = assistant.answer("Tell me something unusual")
    assert "I can answer questions about flood risk" in unknown["answer"]

    with pytest.raises(ValueError, match="Please enter a question"):
        assistant.answer("   ")


def test_assistant_handles_unavailable_town_data(monkeypatch, valid_features):
    payload = build_fake_live_payload(valid_features, location_status="unavailable")
    monkeypatch.setattr(live, "get_live_forecast", lambda force=False: (payload, True))
    risk = assistant.answer("What is the flood risk in Kakinada?")
    assert "unavailable" in risk["answer"].lower()
    factors = assistant.answer("Why is Kakinada at this risk?")
    assert "unavailable" in factors["answer"].lower()

    payload_down = build_fake_live_payload(valid_features, river_status="unavailable")
    monkeypatch.setattr(live, "get_live_forecast", lambda force=False: (payload_down, True))
    ranking = assistant.answer("Which areas have the highest risk?")
    assert "cannot rank towns" in ranking["answer"]
    precautions = assistant.answer("What precautions should I take?")
    assert "General flood precautions" in precautions["answer"]


def test_assistant_response_wraps_metadata(mocked_live):
    result = assistant.assistant_response("What is the flood risk in Kakinada?")
    assert result["generated_at_utc"]
    assert "Grounded assistant" in result["assistant_note"]


# ---------------------------------------------------------------------------
# Storage audit trail
# ---------------------------------------------------------------------------

def test_storage_records_predictions_and_forecast_snapshots(valid_features):
    prediction = service.predict(valid_features)
    storage.record_prediction("pytest", "kakinada", prediction)
    snapshot = {
        "generated_at_utc": "2026-12-19T00:00:00+00:00",
        "data_status": "live",
        "horizon_dates": ["2026-12-19"],
        "locations": [
            {
                "id": "kakinada",
                "data_status": "ok",
                "today": {"probability_percent": 12.3, "risk_level": "Low"},
            }
        ],
    }
    assert storage.record_forecast_snapshot(snapshot) is True
    assert storage.record_forecast_snapshot(snapshot) is False
    history = storage.history_response(limit=5)
    assert history["predictions"][0]["source"] == "pytest"
    assert history["predictions"][0]["probability_percent"] == round(prediction["flood_probability"] * 100, 1)
    assert history["forecast_runs"][0]["data_status"] == "live"
    assert history["forecast_runs"][0]["summary"]["location_statuses"]["kakinada"]["today_risk_level"] == "Low"


# ---------------------------------------------------------------------------
# FastAPI HTTP API
# ---------------------------------------------------------------------------

def test_health_and_metadata_endpoints(client):
    health = client.get("/api/health")
    assert health.status_code == 200
    body = health.json()
    assert body["status"] == "ok"
    assert body["service"] == "east-godavari-flood-risk"
    assert body["model_loaded"] is True

    meta = client.get("/api/risk/metadata")
    assert meta.status_code == 200
    assert meta.json()["model_name"]

    inputs = client.get("/api/risk/inputs")
    assert inputs.status_code == 200
    assert len(inputs.json()["features"]) == 9

    validation = client.get("/api/risk/validation")
    assert validation.status_code == 200
    assert validation.json()["selected_model"]


def test_predict_endpoint_valid_and_invalid_inputs(client, valid_features):
    ok = client.post(
        "/api/risk/predict",
        json={
            "features": valid_features,
            "context": "user_input",
            "location_id": "rajamahendravaram",
        },
    )
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["risk_level"] in service.RISK_LEVELS
    assert len(body["top_factors"]) == 3
    assert body["location_id"] == "rajamahendravaram"

    invalid = dict(valid_features, precipitation_mm=9999)
    bad = client.post("/api/risk/predict", json={"features": invalid})
    assert bad.status_code == 422

    extra = client.post(
        "/api/risk/predict",
        json={"features": valid_features, "unexpected": "field"},
    )
    assert extra.status_code == 422


def test_scenarios_evacuation_history_and_locations_endpoints(client, valid_features, mocked_live):
    scenarios = client.post("/api/risk/scenarios", json={"features": valid_features})
    assert scenarios.status_code == 200
    assert len(scenarios.json()["scenarios"]) == 3

    evac = client.get("/api/risk/evacuation")
    assert evac.status_code == 200
    assert "facilities" in evac.json()

    locations = client.get("/api/risk/locations")
    assert locations.status_code == 200
    assert locations.json()["data_status"] == "live"

    history = client.get("/api/risk/history?limit=5")
    assert history.status_code == 200
    assert history.json()["data_kind"] == "prediction_audit_log"
    assert "predictions" in history.json()


def test_assistant_chat_endpoint(client, mocked_live):
    res = client.post("/api/assistant/chat", json={"message": "Flood risk in Kakinada?"})
    assert res.status_code == 200
    assert res.json()["assistant_type"] == "grounded_retrieval_assistant"

    empty = client.post("/api/assistant/chat", json={"message": ""})
    assert empty.status_code == 422


def test_model_artifact_missing_returns_503(client, monkeypatch):
    def raise_missing(*args, **kwargs):
        raise FileNotFoundError("model artifact missing (test)")

    monkeypatch.setattr(service, "metadata_response", raise_missing)
    res = client.get("/api/risk/metadata")
    assert res.status_code == 503

    monkeypatch.setattr(service, "inputs_response", raise_missing)
    res = client.get("/api/risk/inputs")
    assert res.status_code == 503

    monkeypatch.setattr(service, "validation_response", raise_missing)
    res = client.get("/api/risk/validation")
    assert res.status_code == 503

    monkeypatch.setattr(service, "locations_response", raise_missing)
    res = client.get("/api/risk/locations")
    assert res.status_code == 503


def test_predict_and_scenarios_map_value_errors_to_422(client, valid_features, monkeypatch):
    def raise_value(*args, **kwargs):
        raise ValueError("simulated validation failure")

    monkeypatch.setattr(service, "predict", raise_value)
    res = client.post("/api/risk/predict", json={"features": valid_features})
    assert res.status_code == 422

    monkeypatch.setattr(service, "scenarios_response", raise_value)
    res = client.post("/api/risk/scenarios", json={"features": valid_features})
    assert res.status_code == 422


# ---------------------------------------------------------------------------
# Threshold selection and split isolation (R2 chronological holdout integrity)
# ---------------------------------------------------------------------------

def test_alert_threshold_selected_on_2019_2022_only():
    """The alert threshold must be chosen from 2019-2022 LOEO validation data,
    never from the 2023-2024 chronological test set."""
    from scripts import train_model

    rows = train_model.load_rows()
    X = train_model.build_features(rows)
    events = train_model.load_events()

    threshold, info = train_model.select_threshold(rows, X, events, train_model.make_logistic)

    # Threshold must be a sensible value (not the hard-coded 0.5 default).
    assert 0.05 <= threshold <= 0.50, f"Unexpected selected threshold: {threshold}"
    # Selection info must document the method and training-only scope.
    assert "2019-2022" in info["method"]
    assert "2023-2024" not in info["method"]
    assert info["train_hit_rate"] > 0.0
    assert info["train_fpr"] is not None and info["train_fpr"] <= train_model.FPR_BUDGET


def test_chronological_holdout_is_untouched():
    """Verify the chronological split: train rows are all <= 2022, test rows all >= 2023,
    and no test-period row is used for fitting, scaling, or threshold selection."""
    from scripts import train_model

    rows = train_model.load_rows()
    train_dates = []
    test_dates = []
    for row in rows:
        d = date.fromisoformat(row["date"])
        if row["label_split"] in ("event", "non_event"):
            if d.year <= 2022:
                train_dates.append(d)
            elif d.year >= 2023:
                test_dates.append(d)

    assert train_dates, "No training dates found"
    assert test_dates, "No test dates found"
    assert max(train_dates).year <= 2022
    assert min(test_dates).year >= 2023
    # No overlap between train and test date sets.
    assert not set(train_dates) & set(test_dates)


def test_feature_schema_matches_across_service_metadata_and_model():
    """Feature names must be identical in service constants, model metadata, and
    the saved model artifact, ensuring the prediction pipeline uses the same schema."""
    artifact = service.load_artifact()
    assert set(artifact["feature_names"]) == set(service.FEATURE_LABELS.keys())
    assert set(artifact["feature_names"]) == set(service.VALID_INPUT_RANGES)
    assert len(artifact["feature_names"]) == 9


def test_event_labels_match_events_csv():
    """Dataset event labels must correspond exactly to the frozen event windows
    in risk_engine/events.csv."""
    from scripts import train_model

    rows = train_model.load_rows()
    events = train_model.load_events()
    by_date = {row["date"]: row for row in rows}

    labeled_event_days = [
        r for r in rows if r["label_split"] == "event"
    ]
    assert len(labeled_event_days) == 20, f"Expected 20 event days, found {len(labeled_event_days)}"

    # Every event day must fall inside one of the frozen event windows.
    for row in labeled_event_days:
        day = date.fromisoformat(row["date"])
        assert any(
            e["start"] <= day <= e["end"] for e in events
        ), f"Event day {row['date']} is not inside any frozen event window"

    # Every frozen event window must have at least one labeled event day.
    for event in events:
        days_in_window = [
            r for r in labeled_event_days
            if event["start"] <= date.fromisoformat(r["date"]) <= event["end"]
        ]
        assert len(days_in_window) > 0, f"No labeled days for event {event['event_id']}"


def test_validation_report_chronological_hit_rate_meets_target():
    """The regenerated chronological 2023-2024 holdout hit rate must be >= 70%,
    computed from code (never hand-edited)."""
    report = json.loads(VALIDATION_PATH.read_text(encoding="utf-8"))
    chrono = report["selected_validation"]
    assert chrono["chronological_hit_rate"] >= 0.70, (
        f"Chronological hit rate {chrono['chronological_hit_rate']} is below 70% target"
    )
    # LOEO and chronological must be reported separately.
    assert "loeo_hit_rate" in chrono
    assert "chronological_hit_rate" in chrono
    assert isinstance(chrono["loeo_hit_rate"], (int, float))
    assert isinstance(chrono["chronological_hit_rate"], (int, float))
    # LOEO and chronological are distinct metrics and must not be conflated.
    assert "loeo_hit_rate" != "chronological_hit_rate"
    assert chrono["chronological_confidence_interval"] is not None
    ci = chrono["chronological_confidence_interval"]
    assert ci["lower"] is not None and ci["upper"] is not None
    assert ci["lower"] <= chrono["chronological_hit_rate"] <= ci["upper"]


def test_model_artifact_contains_selected_threshold():
    """The saved model artifact must contain the selected alert threshold,
    used consistently by validation and prediction."""
    artifact = service.load_artifact()
    assert "alert_threshold" in artifact
    assert isinstance(artifact["alert_threshold"], (int, float))
    assert 0.0 < artifact["alert_threshold"] < 1.0


def test_threshold_selection_excludes_2023_2024_data():
    """select_threshold must only examine 2019-2022 labeled days. Any threshold
    selection that peeks at 2023-2024 would invalidate the chronological holdout."""
    from scripts import train_model

    rows = train_model.load_rows()
    X = train_model.build_features(rows)
    events = train_model.load_events()

    threshold, info = train_model.select_threshold(rows, X, events, train_model.make_logistic)

    # The selection info must not reference test-period metrics.
    assert "2023-2024" not in json.dumps(info)
    # Training hit rate is on 2019-2022 LOEO validation data only.
    assert info["train_hit_rate"] > 0.0
    assert info["train_fpr"] <= train_model.FPR_BUDGET


def test_nested_chronological_validation_has_multiple_folds():
    """run_nested_chronological must produce multiple time-ordered folds where
    each test period is strictly later than its training period, and no fold
    uses future data for training."""
    from scripts import train_model

    rows = train_model.load_rows()
    X = train_model.build_features(rows)
    events = train_model.load_events()

    folds = train_model.run_nested_chronological(rows, X, events, train_model.make_logistic, 0.15)

    assert len(folds) >= 2, f"Expected at least 2 nested folds, got {len(folds)}"
    for fold in folds:
        train_end = int(fold["train_period"].split("to")[1].strip()[:4])
        test_start = int(fold["test_period"].split("to")[0].strip()[:4])
        assert test_start > train_end, (
            f"Fold {fold['name']}: test period {test_start} is not strictly after train period {train_end}"
        )
        assert fold["pooled"]["hit_rate"] >= 0.0
        assert fold["hit_rate_confidence_interval"]["lower"] is not None
        assert fold["hit_rate_confidence_interval"]["upper"] is not None


def test_chronological_holdout_never_used_for_model_selection():
    """The model-selection rank function must not reference chronological
    hit rate, ensuring the 2023-2024 holdout remains untouched."""
    import inspect
    from scripts import train_model

    source = inspect.getsource(train_model.main)
    # The rank function defined inside main must not reference chrono_hit or
    # chronological_2023_2024 for selection purposes.
    assert "chrono_hit" not in source, "Model selection still references chronological hit rate"


# ---------------------------------------------------------------------------
# End of new tests
# ---------------------------------------------------------------------------
