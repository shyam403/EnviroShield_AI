"""Replay the four verified East Godavari flood events at each town.

For each town, this script downloads ERA5 daily weather (Open-Meteo Historical
Weather API) for 2019-2024 and combines it with the shared GloFAS discharge at
Dowlaiswaram. It then applies the existing district-trained model to those inputs
for each event day. Event windows remain district-wide verified labels; this is a
historical replay of local conditions, not a town-specific accuracy score.

Run from risk-engine/:
  .venv/Scripts/python.exe scripts/build_location_history.py
"""
from __future__ import annotations

import csv
import hashlib
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
LOCATIONS_PATH = ROOT / "risk_engine" / "locations.json"
EVENTS_PATH = ROOT / "risk_engine" / "events.csv"
RIVER_PATH = ROOT / "data" / "raw" / "river_glofas_2019_2024.json"
RAW_DIR = ROOT / "data" / "raw" / "location_weather_era5"
META_PATH = ROOT / "data" / "raw" / "location_weather_fetch_metadata.json"
MODEL_PATH = ROOT / "model" / "flood_risk_model.joblib"
OUT_PATH = ROOT / "data" / "geodata" / "location_event_replay.json"

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
START_DATE = "2019-01-01"
END_DATE = "2024-12-31"
TIMEZONE = "Asia/Kolkata"
USER_AGENT = "EnviroShieldAI/2.0 (East Godavari town event replay)"


def fetch_json(params: dict) -> tuple[str, dict, bytes]:
    url = ARCHIVE_URL + "?" + urllib.parse.urlencode(params)
    last_error: Exception | None = None
    for attempt in range(5):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=120) as response:
                body = response.read()
            payload = json.loads(body.decode("utf-8"))
            if payload.get("error"):
                raise RuntimeError(f"API error for {url}: {payload}")
            return url, payload, body
        except urllib.error.HTTPError as exc:
            last_error = exc
            if exc.code == 429:
                time.sleep(20 * (attempt + 1))
                continue
            raise
        except Exception as exc:  # noqa: BLE001 - retry transient failures
            last_error = exc
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"API request failed after 5 attempts: {last_error}")


def daily_series(payload: dict, key: str) -> list[float]:
    values = (payload.get("daily") or {}).get(key) or []
    if any(value is None for value in values):
        raise ValueError(f"Missing value in ERA5 series {key}")
    return [float(value) for value in values]


def risk_level(probability: float, thresholds: dict) -> str:
    if probability < float(thresholds.get("low_below", 0.5)):
        return "Low"
    if probability < float(thresholds.get("high_from", 0.65)):
        return "Moderate"
    if probability < float(thresholds.get("critical_from", 0.85)):
        return "High"
    return "Critical"


def main() -> None:
    locations = json.loads(LOCATIONS_PATH.read_text(encoding="utf-8"))["locations"]
    events = list(csv.DictReader(EVENTS_PATH.open(newline="", encoding="utf-8")))
    river_payload = json.loads(RIVER_PATH.read_text(encoding="utf-8"))
    river_dates = river_payload["daily"]["time"]
    river_values = [float(value) if value is not None else None for value in river_payload["daily"]["river_discharge"]]
    river_by_date = {day: value for day, value in zip(river_dates, river_values)}

    artifact = joblib.load(MODEL_PATH)
    feature_names = artifact["feature_names"]
    thresholds = artifact["risk_thresholds"]
    model = artifact["model"]

    RAW_DIR.mkdir(parents=True, exist_ok=True)
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    meta = {
        "source": "Open-Meteo Historical Weather API, ERA5 model",
        "url": ARCHIVE_URL,
        "retrieved_at_utc": datetime.now(timezone.utc).isoformat(),
        "start_date": START_DATE,
        "end_date": END_DATE,
        "timezone": TIMEZONE,
        "files": {},
    }
    output_locations: dict[str, dict] = {}

    for location in locations:
        params = {
            "latitude": location["lat"],
            "longitude": location["lng"],
            "start_date": START_DATE,
            "end_date": END_DATE,
            "daily": ",".join(
                [
                    "precipitation_sum",
                    "temperature_2m_mean",
                    "relative_humidity_2m_mean",
                    "soil_moisture_0_to_7cm_mean",
                    "soil_moisture_7_to_28cm_mean",
                ]
            ),
            "timezone": TIMEZONE,
            "models": "era5",
        }
        raw_path = RAW_DIR / f"{location['id']}.json"
        expected_url = ARCHIVE_URL + "?" + urllib.parse.urlencode(params)
        if raw_path.exists():
            # Resume support after a rate limit: keep the existing raw response.
            body = raw_path.read_bytes()
            payload = json.loads(body.decode("utf-8"))
            url = expected_url
        else:
            url, payload, body = fetch_json(params)
            raw_path.write_bytes(body)
        meta["files"][location["id"]] = {
            "file": f"data/raw/location_weather_era5/{location['id']}.json",
            "request_url": url,
            "response_latitude": payload.get("latitude"),
            "response_longitude": payload.get("longitude"),
            "elevation_m": payload.get("elevation"),
            "sha256": hashlib.sha256(body).hexdigest(),
            "days": len((payload.get("daily") or {}).get("time") or []),
        }
        daily = payload["daily"]
        dates = daily["time"]
        precip = daily_series(payload, "precipitation_sum")
        temperature = daily_series(payload, "temperature_2m_mean")
        humidity = daily_series(payload, "relative_humidity_2m_mean")
        soil_top = daily_series(payload, "soil_moisture_0_to_7cm_mean")
        soil_root = daily_series(payload, "soil_moisture_7_to_28cm_mean")

        rows: dict[str, dict] = {}
        for index, day in enumerate(dates):
            discharge = river_by_date.get(day)
            if discharge is None:
                continue
            features = {
                "precipitation_mm": precip[index],
                "rain_3d_mm": float(sum(precip[max(0, index - 2) : index + 1])),
                "rain_7d_mm": float(sum(precip[max(0, index - 6) : index + 1])),
                "temperature_mean_c": temperature[index],
                "relative_humidity_mean_pct": humidity[index],
                "soil_moisture_0_7": soil_top[index],
                "soil_moisture_7_28": soil_root[index],
                "river_discharge_m3s": float(discharge),
                "river_discharge_change_3d_m3s": (
                    float(discharge) - float(river_by_date[dates[index - 3]])
                    if index >= 3 and river_by_date.get(dates[index - 3]) is not None
                    else 0.0
                ),
            }
            rows[day] = {"date": day, "features": features}

        matrix_dates = sorted(rows)
        matrix = np.array([[rows[day]["features"][name] for name in feature_names] for day in matrix_dates], dtype=float)
        probabilities = model.predict_proba(matrix)[:, 1]
        probability_by_date = {day: float(prob) for day, prob in zip(matrix_dates, probabilities)}

        event_results = []
        for event in events:
            event_days = [
                day
                for day in matrix_dates
                if event["start_date"] <= day <= event["end_date"] and day in probability_by_date
            ]
            if not event_days:
                continue
            per_day = [(day, probability_by_date[day]) for day in event_days]
            peak_day, peak_probability = max(per_day, key=lambda item: item[1])
            mean_probability = float(np.mean([prob for _, prob in per_day]))
            event_results.append(
                {
                    "event_id": event["event_id"],
                    "start_date": event["start_date"],
                    "end_date": event["end_date"],
                    "days_evaluated": len(event_days),
                    "peak_date": peak_day,
                    "peak_probability": round(peak_probability, 4),
                    "peak_probability_percent": round(peak_probability * 100, 1),
                    "peak_risk_level": risk_level(peak_probability, thresholds),
                    "mean_probability": round(mean_probability, 4),
                    "mean_probability_percent": round(mean_probability * 100, 1),
                    "mean_risk_level": risk_level(mean_probability, thresholds),
                    "peak_day_rain_mm": round(rows[peak_day]["features"]["precipitation_mm"], 1),
                    "peak_day_rain_7d_mm": round(rows[peak_day]["features"]["rain_7d_mm"], 1),
                    "river_discharge_on_peak_day_m3s": round(rows[peak_day]["features"]["river_discharge_m3s"], 1),
                }
            )
        highest = max(event_results, key=lambda item: item["peak_probability"]) if event_results else None
        output_locations[location["id"]] = {
            "event_results": event_results,
            "highest_replay": highest,
        }
        print(
            f"{location['name']}: "
            + ", ".join(
                f"{item['event_id'][-7:]} {item['peak_risk_level']} {item['peak_probability_percent']}%"
                for item in event_results
            )
        )
        time.sleep(2.5)

    META_PATH.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    output = {
        "schema_version": 1,
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "data_kind": "historical_event_replay",
        "method": "District-trained model applied to town-specific ERA5 weather and shared GloFAS Dowlaiswaram discharge for each verified district event day.",
        "labels_note": "The four event windows are verified district-wide flood labels. This replay shows how the model scores each town's historical local conditions. It is not a town-specific accuracy score and it is not a current forecast.",
        "sources": {
            "weather": "Open-Meteo Historical Weather API, ERA5 model",
            "weather_url": ARCHIVE_URL,
            "river": "GloFAS v4 reanalysis via Open-Meteo Flood API at Dowlaiswaram grid point (16.975 N, 81.725 E)",
            "events": "risk_engine/events.csv (verified district event windows)",
        },
        "thresholds": thresholds,
        "events": [
            {
                "event_id": event["event_id"],
                "start_date": event["start_date"],
                "end_date": event["end_date"],
                "source_ids": event["source_ids"],
            }
            for event in events
        ],
        "locations": output_locations,
    }
    OUT_PATH.write_text(json.dumps(output, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {OUT_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
