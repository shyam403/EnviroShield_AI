"""Prediction service for the East Godavari flood-risk platform.

This module loads the trained district artifact and has no training code. It
validates inputs, returns a four-level risk assessment, the three largest
contributing factors (occlusion against the training median), frozen historical
snapshots and simulated rainfall scenarios. It also applies the same model to
town-specific live forecast inputs and reads the bundled evacuation geodata.
"""
from __future__ import annotations

import csv
import json
import time
from functools import lru_cache
from pathlib import Path
from typing import Any

import joblib
import numpy as np

from . import live, storage

ROOT = Path(__file__).resolve().parents[1]
MODEL_PATH = ROOT / "model" / "flood_risk_model.joblib"
METADATA_PATH = ROOT / "model" / "model_metadata.json"
VALIDATION_PATH = ROOT / "model" / "validation_report.json"
DATASET_PATH = ROOT / "data" / "east_godavari_daily_2019_2024.csv"
DATASET_SUMMARY_PATH = ROOT / "data" / "verification_summary.json"
LOCATIONS_PATH = ROOT / "risk_engine" / "locations.json"
IMPACTS_PATH = ROOT / "risk_engine" / "official_impacts.json"
EVACUATION_PATH = ROOT / "data" / "geodata" / "east_godavari_evacuation.json"
LOCATION_REPLAY_PATH = ROOT / "data" / "geodata" / "location_event_replay.json"

FEATURE_LABELS = {
    "precipitation_mm": "Rainfall today",
    "rain_3d_mm": "Rainfall, last 3 days",
    "rain_7d_mm": "Rainfall, last 7 days",
    "temperature_mean_c": "Mean temperature",
    "relative_humidity_mean_pct": "Mean humidity",
    "soil_moisture_0_7": "Soil moisture, 0-7 cm",
    "soil_moisture_7_28": "Soil moisture, 7-28 cm",
    "river_discharge_m3s": "Godavari river discharge",
    "river_discharge_change_3d_m3s": "River discharge change, 3 days",
}

FEATURE_UNITS = {
    "precipitation_mm": "mm",
    "rain_3d_mm": "mm",
    "rain_7d_mm": "mm",
    "temperature_mean_c": "C",
    "relative_humidity_mean_pct": "%",
    "soil_moisture_0_7": "m3/m3",
    "soil_moisture_7_28": "m3/m3",
    "river_discharge_m3s": "m3/s",
    "river_discharge_change_3d_m3s": "m3/s",
}

FEATURE_GROUPS = {
    "precipitation_mm": "Rainfall and weather",
    "rain_3d_mm": "Rainfall and weather",
    "rain_7d_mm": "Rainfall and weather",
    "temperature_mean_c": "Rainfall and weather",
    "relative_humidity_mean_pct": "Rainfall and weather",
    "soil_moisture_0_7": "Soil moisture",
    "soil_moisture_7_28": "Soil moisture",
    "river_discharge_m3s": "River flow",
    "river_discharge_change_3d_m3s": "River flow",
}

VALID_INPUT_RANGES = {
    "precipitation_mm": (0.0, 600.0),
    "rain_3d_mm": (0.0, 1200.0),
    "rain_7d_mm": (0.0, 2000.0),
    "temperature_mean_c": (5.0, 50.0),
    "relative_humidity_mean_pct": (0.0, 100.0),
    "soil_moisture_0_7": (0.0, 1.0),
    "soil_moisture_7_28": (0.0, 1.0),
    "river_discharge_m3s": (0.0, 200000.0),
    "river_discharge_change_3d_m3s": (-100000.0, 100000.0),
}

RISK_LEVELS = ["Low", "Moderate", "High", "Critical"]

LIMITATIONS = [
    "The model is trained on four documented district-wide East Godavari flood events (20 event days). Town-level flood labels were not available.",
    "Town estimates apply one district-trained model to town-specific weather and soil forecasts. River discharge is the shared GloFAS forecast near Dowlaiswaram.",
    "The model was trained on 2019-2024 ERA5 reanalysis and GloFAS data. Forecast data adds a model uncertainty that the validation metrics do not measure.",
    "Probabilities use balanced class weights. They are triage scores, not calibrated long-run flood frequencies.",
    "Live forecasts and OpenStreetMap facilities depend on external services. If a service fails, the app shows data unavailable instead of filling the gap.",
    "This is a research estimate, not an official flood warning. Follow APSDMA, CWC and district administration advisories.",
]


@lru_cache(maxsize=1)
def load_artifact() -> dict[str, Any]:
    return joblib.load(MODEL_PATH)


@lru_cache(maxsize=1)
def load_metadata() -> dict[str, Any]:
    return json.loads(METADATA_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def load_validation() -> dict[str, Any]:
    return json.loads(VALIDATION_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def load_dataset_summary() -> dict[str, Any]:
    return json.loads(DATASET_SUMMARY_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def load_locations_doc() -> dict[str, Any]:
    return json.loads(LOCATIONS_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def load_impacts() -> dict[str, Any]:
    return json.loads(IMPACTS_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def load_evacuation_geodata() -> dict[str, Any]:
    return json.loads(EVACUATION_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def load_location_replay() -> dict[str, Any]:
    if not LOCATION_REPLAY_PATH.exists():
        return {}
    return json.loads(LOCATION_REPLAY_PATH.read_text(encoding="utf-8"))


def _read_dataset_rows() -> list[dict[str, str]]:
    with DATASET_PATH.open(newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


@lru_cache(maxsize=1)
def load_dataset_features() -> list[dict[str, Any]]:
    """Build the same feature rows used by training, for the frozen snapshot."""
    rows = _read_dataset_rows()
    precip = np.array([float(r["precipitation_mm"]) for r in rows], dtype=float)
    discharge = np.array([float(r["river_discharge_m3s"]) for r in rows], dtype=float)
    result = []
    for i, row in enumerate(rows):
        features = {
            "precipitation_mm": float(row["precipitation_mm"]),
            "rain_3d_mm": float(np.sum(precip[max(0, i - 2) : i + 1])),
            "rain_7d_mm": float(np.sum(precip[max(0, i - 6) : i + 1])),
            "temperature_mean_c": float(row["temperature_mean_c"]),
            "relative_humidity_mean_pct": float(row["relative_humidity_mean_pct"]),
            "soil_moisture_0_7": float(row["soil_moisture_0_7m3m3"]),
            "soil_moisture_7_28": float(row["soil_moisture_7_28m3m3"]),
            "river_discharge_m3s": float(row["river_discharge_m3s"]),
            "river_discharge_change_3d_m3s": (
                float(discharge[i] - discharge[max(0, i - 3)]) if i >= 3 else 0.0
            ),
        }
        result.append(
            {
                "date": row["date"],
                "label_split": row["label_split"],
                "event_ids": row["event_ids"],
                "features": features,
            }
        )
    return result


def validate_features(features: dict[str, float]) -> dict[str, float]:
    artifact = load_artifact()
    names = artifact["feature_names"]
    missing = [name for name in names if name not in features]
    if missing:
        raise ValueError(f"Missing input values: {', '.join(missing)}")
    clean: dict[str, float] = {}
    for name in names:
        value = features[name]
        if value is None:
            raise ValueError(f"Input {name} is required")
        numeric = float(value)
        if not np.isfinite(numeric):
            raise ValueError(f"Input {name} must be a finite number")
        low, high = VALID_INPUT_RANGES[name]
        if not (low <= numeric <= high):
            raise ValueError(f"Input {name} must be between {low} and {high}")
        clean[name] = numeric
    return clean


def risk_level(probability: float) -> str:
    thresholds = load_artifact()["risk_thresholds"]
    low_below = float(thresholds.get("low_below", 0.5))
    high_from = float(thresholds.get("high_from", 0.65))
    critical_from = float(thresholds.get("critical_from", 0.85))
    if probability < low_below:
        return "Low"
    if probability < high_from:
        return "Moderate"
    if probability < critical_from:
        return "High"
    return "Critical"


def _predict_probability(features: dict[str, float]) -> float:
    artifact = load_artifact()
    vector = np.array([[features[name] for name in artifact["feature_names"]]], dtype=float)
    return float(artifact["model"].predict_proba(vector)[0, 1])


def _predict_core(clean: dict[str, float]) -> dict[str, Any]:
    probability = _predict_probability(clean)
    return {
        "risk_level": risk_level(probability),
        "flood_probability": round(probability, 4),
        "probability_percent": round(probability * 100, 1),
        "confidence_percent": round(max(probability, 1 - probability) * 100, 1),
    }


def predict(
    features: dict[str, float],
    context: str = "user_input",
    location_id: str | None = None,
) -> dict[str, Any]:
    clean = validate_features(features)
    artifact = load_artifact()
    metadata = load_metadata()
    names = artifact["feature_names"]
    probability = _predict_probability(clean)
    level = risk_level(probability)

    # Occlusion explanation: replace each feature with the training median and
    # measure the change in flood probability. This works for any model type.
    medians = artifact["training_medians"]
    contributions = []
    for index, name in enumerate(names):
        occluded = dict(clean)
        occluded[name] = float(medians[index])
        delta = probability - _predict_probability(occluded)
        contributions.append(
            {
                "feature": name,
                "label": FEATURE_LABELS[name],
                "value": round(clean[name], 4),
                "unit": FEATURE_UNITS[name],
                "contribution": round(delta, 4),
                "direction": "raises" if delta >= 0 else "lowers",
                "description": metadata["feature_descriptions"][name],
            }
        )
    contributions.sort(key=lambda item: abs(item["contribution"]), reverse=True)
    top_factors = contributions[:3]

    result = {
        "prediction_type": "model_prediction",
        "district": metadata["district"],
        "hazard": metadata["hazard"],
        "context": context,
        "risk_level": level,
        "flood_probability": round(probability, 4),
        "probability_percent": round(probability * 100, 1),
        "confidence_percent": round(max(probability, 1 - probability) * 100, 1),
        "confidence_definition": "Probability of the predicted risk class (flood vs no flood at the 0.5 threshold).",
        "alert_threshold": artifact["alert_threshold"],
        "risk_thresholds": artifact["risk_thresholds"],
        "top_factors": top_factors,
        "all_contributions": contributions,
        "inputs": {name: round(clean[name], 4) for name in names},
        "model_name": metadata["model_display_name"],
        "disclaimer": metadata["disclaimer"],
    }
    if location_id:
        locations = load_locations_doc()["locations"]
        match = next((loc for loc in locations if loc["id"] == location_id), None)
        if match:
            result["location_id"] = match["id"]
            result["location_name"] = match["name"]
            result["prediction_scope"] = "district_model_applied_to_local_inputs"
            result["scope_note"] = load_locations_doc()["model_scope_note"]
    return result


def metadata_response() -> dict[str, Any]:
    metadata = load_metadata()
    validation = load_validation()
    summary = load_dataset_summary()
    locations_doc = load_locations_doc()
    return {
        "district": metadata["district"],
        "study_area": locations_doc["study_area"],
        "study_area_note": locations_doc["study_area_note"],
        "model_scope_note": locations_doc["model_scope_note"],
        "hazard": metadata["hazard"],
        "model_name": metadata["model_name"],
        "model_display_name": metadata["model_display_name"],
        "training_period": metadata["training_period"],
        "training_rows": metadata["training_rows"],
        "positive_days": metadata["positive_days"],
        "buffer_days_excluded": metadata["buffer_days_excluded"],
        "event_count": len(summary["events"]),
        "location_count": len(locations_doc["locations"]),
        "alert_threshold": metadata["alert_threshold"],
        "risk_thresholds": metadata["risk_thresholds"],
        "risk_levels": RISK_LEVELS,
        "feature_names": metadata["feature_names"],
        "feature_labels": FEATURE_LABELS,
        "feature_units": FEATURE_UNITS,
        "feature_groups": FEATURE_GROUPS,
        "feature_descriptions": metadata["feature_descriptions"],
        "feature_ranges": metadata["feature_ranges"],
        "weather_point": metadata["weather_point"],
        "river_point": metadata["river_point"],
        "data_period": metadata["data_period"],
        "dataset_sha256": metadata["dataset_sha256"],
        "validation": metadata["validation"],
        "selected_model": validation["selected_model"],
        "disclaimer": metadata["disclaimer"],
        "target_note": "The project target is a 70% hit rate. The measured results are shown as they are; the target is a goal, not a guarantee.",
        "live_forecast_sources": {
            "weather": live.WEATHER_URL,
            "river": live.RIVER_URL,
            "forecast_horizon_days": live.HORIZON_DAYS,
            "cache_minutes": live.CACHE_SECONDS // 60,
            "note": "Open-Meteo forecast API and GloFAS river forecast. No API key is used.",
        },
    }


def inputs_response() -> dict[str, Any]:
    metadata = load_metadata()
    rows = load_dataset_features()
    latest = rows[-1]
    example = next((row for row in reversed(rows) if row["event_ids"] == "EAST_GODAVARI_2024_09"), None)
    return {
        "snapshot_type": "frozen_recent_condition",
        "note": "Frozen values from the last day of the verified 2019-2024 dataset. These are reanalysis inputs, not a live forecast.",
        "latest_date": latest["date"],
        "features": latest["features"],
        "example_flood_date": example["date"] if example else None,
        "example_flood_features": example["features"] if example else None,
        "feature_ranges": metadata["feature_ranges"],
        "feature_labels": FEATURE_LABELS,
        "feature_units": FEATURE_UNITS,
        "feature_groups": FEATURE_GROUPS,
        "feature_descriptions": metadata["feature_descriptions"],
        "alert_threshold": metadata["alert_threshold"],
        "risk_thresholds": metadata["risk_thresholds"],
        "risk_levels": RISK_LEVELS,
    }


def validation_response() -> dict[str, Any]:
    metadata = load_metadata()
    report = load_validation()
    summary = load_dataset_summary()
    return {
        "district": report["district"],
        "hazard": report["hazard"],
        "protocol": report["protocol"],
        "selected_model": report["selected_model"],
        "selected_validation": report["selected_validation"],
        "models": report["models"],
        "target_hit_rate": 0.7,
        "target_note": "The 70% hit rate is a project goal, not a guarantee. Both the leave-one-event-out result and the chronological test are reported.",
        "events": summary["events"],
        "events_total": len(summary["events"]),
        "event_days": report["positive_days"],
        "training_rows": report["training_rows"],
        "buffer_days_excluded": report["buffer_days_excluded"],
        "alert_threshold": report["alert_threshold"],
        "risk_thresholds": report["risk_thresholds"],
        "risk_levels": RISK_LEVELS,
        "caveats": report["caveats"],
        "dataset_checks": summary["checks"],
        "variable_checks": summary["variable_checks"],
        "weather_point": summary["weather_point"],
        "river_point": summary["river_point"],
        "data_period": summary["data_period"],
        "sources": metadata["sources"],
    }


def locations_response(force_refresh: bool = False) -> dict[str, Any]:
    locations_doc = load_locations_doc()
    impacts = load_impacts()
    live_payload, _fresh = live.get_live_forecast(force=force_refresh)
    replay_doc = load_location_replay()
    horizon_dates: list[str] = list(live_payload.get("horizon_dates") or [])
    river_status = (live_payload.get("river") or {}).get("status", "unavailable")
    author_payload: list[dict[str, Any]] = []
    status_counts = {level: 0 for level in RISK_LEVELS}

    for location in locations_doc["locations"]:
        base = {
            "id": location["id"],
            "name": location["name"],
            "current_district": location["current_district"],
            "lat": location["lat"],
            "lng": location["lng"],
            "osm_display_name": location["osm_display_name"],
            "local_context": location["context"],
            "historical_evidence": location.get("historical_evidence", []),
            "historical_event_replay": (replay_doc.get("locations") or {}).get(location["id"], {}).get("event_results", []),
            "historical_replay_peak": (replay_doc.get("locations") or {}).get(location["id"], {}).get("highest_replay"),
        }
        live_location = (live_payload.get("locations") or {}).get(location["id"]) or {}
        if live_location.get("status") != "ok" or river_status != "ok":
            reason = live_location.get("reason")
            if not reason and river_status != "ok":
                reason = "River discharge forecast is unavailable, so complete model inputs cannot be built."
            author_payload.append(
                {
                    **base,
                    "data_status": "unavailable",
                    "data_unavailable_reason": reason or "Live forecast data is unavailable for this town.",
                    "today": None,
                    "risk_periods": [],
                    "peak": None,
                }
            )
            continue

        days = live_location.get("days") or {}
        ordered_days = [day for day in horizon_dates if day in days]
        if not ordered_days:
            author_payload.append(
                {
                    **base,
                    "data_status": "unavailable",
                    "data_unavailable_reason": "The forecast response did not include complete values for this town.",
                    "today": None,
                    "risk_periods": [],
                    "peak": None,
                }
            )
            continue

        risk_periods = []
        clean_map: dict[str, dict[str, float]] = {}
        for day in ordered_days:
            try:
                clean = validate_features(days[day])
            except ValueError as exc:
                clean = None
                del exc
            if clean is None:
                continue
            clean_map[day] = clean
            core = _predict_core(clean)
            risk_periods.append({"date": day, **core})
        if not clean_map:
            author_payload.append(
                {
                    **base,
                    "data_status": "unavailable",
                    "data_unavailable_reason": "Forecast values fell outside the model's accepted input ranges.",
                    "today": None,
                    "risk_periods": [],
                    "peak": None,
                }
            )
            continue

        first_day = next(day for day in ordered_days if day in clean_map)
        today_full = predict(clean_map[first_day], context="forecast_input", location_id=location["id"])
        today_full["forecast_date"] = first_day
        peak = max(risk_periods, key=lambda item: item["flood_probability"])
        status_counts[today_full["risk_level"]] += 1
        author_payload.append(
            {
                **base,
                "data_status": "ok",
                "data_kind": "live_forecast_model_prediction",
                "forecast_source": live_location.get("source"),
                "forecast_grid": {
                    "latitude": live_location.get("response_latitude"),
                    "longitude": live_location.get("response_longitude"),
                    "elevation_m": live_location.get("elevation_m"),
                },
                "data_unavailable_reason": None,
                "today": today_full,
                "risk_periods": risk_periods,
                "peak": peak,
                "scope_note": locations_doc["model_scope_note"],
            }
        )

    ok_locations = [item for item in author_payload if item["data_status"] == "ok"]
    if len(ok_locations) == len(author_payload) and author_payload:
        data_status = "live"
    elif ok_locations:
        data_status = "partial"
    else:
        data_status = "unavailable"

    generated_at = live_payload.get("generated_at_utc")
    age_seconds = None
    if generated_at:
        try:
            from datetime import datetime, timezone

            age_seconds = max(
                0,
                int(time.time() - datetime.fromisoformat(generated_at.replace("Z", "+00:00")).timestamp()),
            )
        except ValueError:
            age_seconds = None

    result = {
        "data_kind": "live_forecast_model_predictions",
        "data_status": data_status,
        "generated_at_utc": generated_at,
        "age_seconds": age_seconds,
        "refresh_after_seconds": live.CACHE_SECONDS,
        "horizon_dates": horizon_dates,
        "forecast_source": {
            "weather": {
                "name": "Open-Meteo Forecast API (best-match model)",
                "url": live.WEATHER_URL,
                "note": live_payload.get("weather_note"),
            },
            "river": {
                "name": "Open-Meteo Flood API (GloFAS)",
                "url": live.RIVER_URL,
                "status": river_status,
                "requested_latitude": live.RIVER_LAT,
                "requested_longitude": live.RIVER_LNG,
                "response_latitude": (live_payload.get("river") or {}).get("response_latitude"),
                "response_longitude": (live_payload.get("river") or {}).get("response_longitude"),
                "note": "Daily river discharge near Dowlaiswaram. The feed does not provide gauge water level.",
            },
            "forecast_horizon_note": live_payload.get("forecast_horizon_note"),
        },
        "errors": live_payload.get("errors", []),
        "study_area": locations_doc["study_area"],
        "study_area_note": locations_doc["study_area_note"],
        "model_scope_note": locations_doc["model_scope_note"],
        "risk_levels": RISK_LEVELS,
        "risk_level_counts": status_counts,
        "highest_today": (
            max(ok_locations, key=lambda item: item["today"]["flood_probability"])["id"] if ok_locations else None
        ),
        "locations": author_payload,
        "river_water_level": {
            "status": "unavailable",
            "message": "The connected GloFAS feed provides river discharge, not a CWC water-level gauge reading. For live gauge levels, check CWC and APSDMA advisories.",
            "verified_historical_readings": [
                {
                    "event_id": "EAST_GODAVARI_2019_08",
                    "reading": "S.A.C. Barrage, Dowlaiswaram peak on 10 August 2019: 15.60 m over the sill (+15.42 m), discharge 15,61,404 cusecs.",
                    "source_id": "GODAVARI_PLAN_2020",
                },
                {
                    "event_id": "EAST_GODAVARI_2020_08",
                    "reading": "Dowlaiswaram on 20 August 2020 at 21:00: 15.15 m, above the 14.25 m warning level and below the 16.08 m danger level, falling.",
                    "source_id": "CWC_CFCR_2020_08_20",
                },
                {
                    "event_id": "EAST_GODAVARI_2022_07",
                    "reading": "Dowlaiswaram: above the 16.08 m danger level from 16 July 2022, peaking at 17.29 m and staying above danger until 19 July 2022.",
                    "source_id": "NRSC_AP_2022",
                },
            ],
        },
        "historical_replay_meta": {
            "data_kind": replay_doc.get("data_kind", "historical_event_replay"),
            "method": replay_doc.get("method"),
            "labels_note": replay_doc.get("labels_note"),
            "sources": replay_doc.get("sources"),
            "events": replay_doc.get("events", []),
        },
        "official_impacts": impacts,
        "limitations": LIMITATIONS,
        "emergency_contacts": [
            {"label": "Emergency", "number": "112"},
            {"label": "District emergency operations centre", "number": "1077"},
            {"label": "Ambulance", "number": "108"},
        ],
    }
    storage.record_forecast_snapshot(result)
    return result


def evacuation_response() -> dict[str, Any]:
    geodata = load_evacuation_geodata()
    return {
        **geodata,
        "data_kind": "openstreetmap_osrm_evacuation_network",
        "emergency_contacts": [
            {"label": "Emergency", "number": "112"},
            {"label": "District emergency operations centre", "number": "1077"},
            {"label": "Ambulance", "number": "108"},
        ],
        "safety_disclaimer": "Routes are risk-weighted guidance built from OpenStreetMap and OSRM data. They are not official evacuation orders. Verified live road closures and shelter availability are not connected. Follow local authority instructions.",
    }


def scenarios_response(base_features: dict[str, float]) -> dict[str, Any]:
    clean = validate_features(base_features)
    metadata = load_metadata()
    ranges = metadata["feature_ranges"]
    rain7 = ranges["rain_7d_mm"]
    definitions = [
        {
            "id": "moderate_rain",
            "name": "Moderate rainfall",
            "percentile": 50,
            "rain_7d_mm": rain7["p50"],
            "description": "Simulated 7-day rainfall at the training 50th percentile. Other inputs stay at the supplied baseline.",
        },
        {
            "id": "heavy_rain",
            "name": "Heavy rainfall",
            "percentile": 90,
            "rain_7d_mm": rain7["p90"],
            "description": "Simulated 7-day rainfall at the training 90th percentile. Other inputs stay at the supplied baseline.",
        },
        {
            "id": "extreme_rain",
            "name": "Extreme rainfall",
            "percentile": 99,
            "rain_7d_mm": rain7["p99"],
            "description": "Simulated 7-day rainfall at the training 99th percentile. Other inputs stay at the supplied baseline.",
        },
    ]
    scenarios = []
    for definition in definitions:
        target_7d = float(definition["rain_7d_mm"])
        scenario_features = dict(clean)
        scenario_features["precipitation_mm"] = round(target_7d / 7.0, 4)
        scenario_features["rain_3d_mm"] = round(target_7d * 3.0 / 7.0, 4)
        scenario_features["rain_7d_mm"] = target_7d
        result = predict(scenario_features, context="simulated_scenario")
        scenarios.append(
            {
                **definition,
                "risk_level": result["risk_level"],
                "flood_probability": result["flood_probability"],
                "probability_percent": result["probability_percent"],
                "confidence_percent": result["confidence_percent"],
                "top_factors": result["top_factors"],
                "inputs": result["inputs"],
            }
        )
    baseline = predict(clean, context="scenario_baseline")
    return {
        "scenario_type": "simulated_scenario",
        "warning": "These are simulated scenarios, not historical events or forecasts. Only rainfall is changed relative to the supplied baseline.",
        "baseline": {
            "risk_level": baseline["risk_level"],
            "flood_probability": baseline["flood_probability"],
            "probability_percent": baseline["probability_percent"],
            "inputs": baseline["inputs"],
        },
        "rainfall_source": "Training-set 7-day rainfall percentiles (2019-2024 labeled days).",
        "rainfall_percentiles_mm": {
            "p50": rain7["p50"],
            "p90": rain7["p90"],
            "p99": rain7["p99"],
        },
        "scenarios": scenarios,
    }
