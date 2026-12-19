"""Download the daily weather and river-discharge inputs for East Godavari, 2019-2024.

Sources:
- Open-Meteo Historical Weather API, ERA5 model (daily precipitation, mean
  temperature, mean relative humidity, soil moisture at 0-7 cm and 7-28 cm).
- Open-Meteo Global Flood API, GloFAS v4 reanalysis (daily river discharge).

The weather point is Rajahmundry (16.97 N, 81.74 E). The GloFAS grid point
nearest to it that carries the Godavari main-channel flow is 16.975 N, 81.725 E.
The script saves raw JSON unchanged and records the request URLs, response grid
coordinates, retrieval time and SHA-256 hashes. It does not train a model.
Run from risk-engine/:  .venv/Scripts/python.exe scripts/fetch_daily_data.py
"""
from __future__ import annotations

import hashlib
import json
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"

START_DATE = "2019-01-01"
END_DATE = "2024-12-31"
TIMEZONE = "Asia/Kolkata"
LATITUDE = 16.97
LONGITUDE = 81.74

WEATHER_URL = "https://archive-api.open-meteo.com/v1/archive"
WEATHER_PARAMS = {
    "latitude": LATITUDE,
    "longitude": LONGITUDE,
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
RIVER_URL = "https://flood-api.open-meteo.com/v1/flood"
RIVER_PARAMS = {
    "latitude": LATITUDE,
    "longitude": LONGITUDE,
    "start_date": START_DATE,
    "end_date": END_DATE,
    "daily": "river_discharge",
    "timezone": TIMEZONE,
}


def fetch_json(base_url: str, params: dict) -> tuple[str, dict, bytes]:
    url = base_url + "?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers={"User-Agent": "EnviroShield-risk-data/1.0"})
    with urllib.request.urlopen(request, timeout=180) as response:
        body = response.read()
    payload = json.loads(body.decode("utf-8"))
    if payload.get("error"):
        raise RuntimeError(f"API error for {url}: {payload}")
    return url, payload, body


def sha256_bytes(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


def main() -> None:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    retrieved_at = datetime.now(timezone.utc).isoformat()
    metadata = {
        "district": "East Godavari, Andhra Pradesh, India",
        "retrieved_at_utc": retrieved_at,
        "requested_latitude": LATITUDE,
        "requested_longitude": LONGITUDE,
        "start_date": START_DATE,
        "end_date": END_DATE,
        "timezone": TIMEZONE,
        "expected_days": (datetime.fromisoformat(END_DATE) - datetime.fromisoformat(START_DATE)).days + 1,
        "files": {},
    }

    downloads = [
        ("weather_era5_2019_2024.json", "weather", WEATHER_URL, WEATHER_PARAMS, "era5"),
        ("river_glofas_2019_2024.json", "river", RIVER_URL, RIVER_PARAMS, "glofas_v4_reanalysis"),
    ]
    for filename, key, base_url, params, model in downloads:
        url, payload, body = fetch_json(base_url, params)
        path = RAW_DIR / filename
        path.write_bytes(body)
        metadata["files"][key] = {
            "file": f"data/raw/{filename}",
            "request_url": url,
            "api_model": model,
            "retrieved_at_utc": retrieved_at,
            "sha256": sha256_bytes(body),
            "response_latitude": payload.get("latitude"),
            "response_longitude": payload.get("longitude"),
            "elevation_m": payload.get("elevation"),
            "utc_offset_seconds": payload.get("utc_offset_seconds"),
            "timezone": payload.get("timezone"),
            "daily_units": payload.get("daily_units"),
            "days_returned": len(payload["daily"]["time"]),
            "expected_days": metadata["expected_days"],
        }
        print(
            f"{key}: {path.name}, {len(payload['daily']['time'])} days, "
            f"grid ({payload.get('latitude')}, {payload.get('longitude')}), "
            f"elevation {payload.get('elevation')} m"
        )

    (RAW_DIR / "fetch_metadata.json").write_text(
        json.dumps(metadata, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
