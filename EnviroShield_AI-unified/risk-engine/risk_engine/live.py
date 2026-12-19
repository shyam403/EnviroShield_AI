"""Live weather and river-discharge forecast fetch for East Godavari towns.

Source: Open-Meteo public APIs (no API key).
- Weather: https://api.open-meteo.com/v1/forecast (best-match forecast model)
- River: https://flood-api.open-meteo.com/v1/flood (GloFAS forecast/reanalysis)

The API returns past 7 days and 4 forecast days in Asia/Kolkata. If any request
fails or returns incomplete values, the affected location is marked unavailable.
The code never fills a missing forecast value from another day or from the frozen
2019-2024 dataset.
"""
from __future__ import annotations

import json
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
LOCATIONS_PATH = ROOT / "risk_engine" / "locations.json"

WEATHER_URL = "https://api.open-meteo.com/v1/forecast"
RIVER_URL = "https://flood-api.open-meteo.com/v1/flood"
RIVER_LAT = 16.975
RIVER_LNG = 81.725
PAST_DAYS = 7
FORECAST_DAYS = 4
HORIZON_DAYS = 4
TIMEZONE = "Asia/Kolkata"
CACHE_SECONDS = 900
REQUEST_TIMEOUT = 18
USER_AGENT = "EnviroShieldAI/2.0 (East Godavari flood forecast)"

_CACHE_LOCK = threading.Lock()
_CACHE: dict[str, Any] = {"expires_at": 0.0, "payload": None}


def _get_json(url: str, params: dict[str, Any]) -> dict[str, Any]:
    full_url = f"{url}?{urllib.parse.urlencode(params)}"
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            request = urllib.request.Request(full_url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
                payload = json.loads(response.read().decode("utf-8"))
            if payload.get("error"):
                raise RuntimeError(f"API error: {payload}")
            return payload
        except Exception as exc:  # noqa: BLE001 - retry transient forecast/API failures
            last_error = exc
            time.sleep(0.8 * (attempt + 1))
    raise RuntimeError(f"Request failed after 3 attempts: {last_error}")


def _weather_params(lat: float, lng: float) -> dict[str, Any]:
    return {
        "latitude": lat,
        "longitude": lng,
        "past_days": PAST_DAYS,
        "forecast_days": FORECAST_DAYS,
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
    }


def _river_params() -> dict[str, Any]:
    return {
        "latitude": RIVER_LAT,
        "longitude": RIVER_LNG,
        "past_days": PAST_DAYS,
        "forecast_days": FORECAST_DAYS,
        "daily": "river_discharge",
        "timezone": TIMEZONE,
    }


def _to_series(daily: dict[str, Any], key: str) -> list[float | None]:
    values = daily.get(key) or []
    result: list[float | None] = []
    for value in values:
        try:
            result.append(None if value is None else float(value))
        except (TypeError, ValueError):
            result.append(None)
    return result


def _forecast_features_for_location(payload: dict[str, Any], river_days: dict[str, dict[str, float]]) -> dict[str, Any]:
    daily = payload.get("daily") or {}
    dates = daily.get("time") or []
    precip = _to_series(daily, "precipitation_sum")
    temp = _to_series(daily, "temperature_2m_mean")
    humidity = _to_series(daily, "relative_humidity_2m_mean")
    soil_top = _to_series(daily, "soil_moisture_0_to_7cm_mean")
    soil_root = _to_series(daily, "soil_moisture_7_to_28cm_mean")
    if len(dates) < PAST_DAYS + 1:
        raise ValueError("Weather response has fewer days than requested")

    target_dates = dates[PAST_DAYS : PAST_DAYS + HORIZON_DAYS]
    days: dict[str, dict[str, float]] = {}
    for day_index in range(PAST_DAYS, min(len(dates), PAST_DAYS + HORIZON_DAYS)):
        day = dates[day_index]
        river = river_days.get(day)
        if river is None:
            continue
        window_3 = range(max(0, day_index - 2), day_index + 1)
        window_7 = range(max(0, day_index - 6), day_index + 1)
        required_indices = set(window_7) | {day_index}
        if any(
            precip[i] is None for i in required_indices
        ) or any(
            series[day_index] is None for series in (temp, humidity, soil_top, soil_root)
        ):
            continue
        features = {
            "precipitation_mm": round(float(precip[day_index] or 0.0), 4),
            "rain_3d_mm": round(sum(float(precip[i] or 0.0) for i in window_3), 4),
            "rain_7d_mm": round(sum(float(precip[i] or 0.0) for i in window_7), 4),
            "temperature_mean_c": round(float(temp[day_index] or 0.0), 4),
            "relative_humidity_mean_pct": round(float(humidity[day_index] or 0.0), 4),
            "soil_moisture_0_7": round(float(soil_top[day_index] or 0.0), 4),
            "soil_moisture_7_28": round(float(soil_root[day_index] or 0.0), 4),
            "river_discharge_m3s": round(float(river["river_discharge_m3s"]), 4),
            "river_discharge_change_3d_m3s": round(float(river["change_3d_m3s"]), 4),
        }
        days[day] = features

    if not days:
        raise ValueError("No complete forecast feature rows could be built")
    return {
        "target_dates": [day for day in target_dates if day in days],
        "days": days,
        "response_latitude": payload.get("latitude"),
        "response_longitude": payload.get("longitude"),
        "elevation_m": payload.get("elevation"),
        "utc_offset_seconds": payload.get("utc_offset_seconds"),
    }


def _river_features(payload: dict[str, Any]) -> dict[str, dict[str, float]]:
    daily = payload.get("daily") or {}
    dates = daily.get("time") or []
    discharge = _to_series(daily, "river_discharge")
    result: dict[str, dict[str, float]] = {}
    for index, day in enumerate(dates):
        if discharge[index] is None:
            continue
        previous_index = index - 3
        change = 0.0
        if previous_index >= 0 and discharge[previous_index] is not None:
            change = float(discharge[index] or 0.0) - float(discharge[previous_index] or 0.0)
        result[day] = {
            "river_discharge_m3s": float(discharge[index] or 0.0),
            "change_3d_m3s": change,
        }
    if not result:
        raise ValueError("River forecast response has no discharge values")
    return result


def _fetch_live(force: bool = False) -> dict[str, Any]:
    generated_at = datetime.now(timezone.utc).isoformat()
    errors: list[str] = []
    locations = json.loads(LOCATIONS_PATH.read_text(encoding="utf-8"))["locations"]

    river_days: dict[str, dict[str, float]] = {}
    river_meta: dict[str, Any] = {
        "status": "unavailable",
        "requested_latitude": RIVER_LAT,
        "requested_longitude": RIVER_LNG,
        "source": "Open-Meteo Flood API (GloFAS)",
        "url": RIVER_URL,
    }
    try:
        river_payload = _get_json(RIVER_URL, _river_params())
        river_days = _river_features(river_payload)
        river_meta.update(
            {
                "status": "ok",
                "response_latitude": river_payload.get("latitude"),
                "response_longitude": river_payload.get("longitude"),
                "elevation_m": river_payload.get("elevation"),
                "days": river_days,
                "note": "Daily GloFAS river discharge near Dowlaiswaram. This feed does not provide gauge water level.",
            }
        )
    except Exception as exc:  # noqa: BLE001 - data-unavailable path
        errors.append(f"River forecast unavailable: {exc}")
        river_meta["error"] = str(exc)

    def fetch_one(location: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        try:
            payload = _get_json(WEATHER_URL, _weather_params(location["lat"], location["lng"]))
            if river_meta["status"] != "ok":
                raise ValueError("River forecast is unavailable, so complete model inputs cannot be built")
            result = _forecast_features_for_location(payload, river_days)
            return location["id"], {
                "status": "ok",
                "source": "Open-Meteo Forecast API (best-match model)",
                "url": WEATHER_URL,
                **result,
            }
        except Exception as exc:  # noqa: BLE001 - data-unavailable path
            return location["id"], {
                "status": "unavailable",
                "reason": str(exc),
                "source": "Open-Meteo Forecast API (best-match model)",
            }

    location_results: dict[str, Any] = {}
    with ThreadPoolExecutor(max_workers=3) as pool:
        for location_id, result in pool.map(fetch_one, locations):
            location_results[location_id] = result
            if result["status"] != "ok":
                errors.append(f"{location_id}: {result.get('reason', 'unavailable')}")

    ok_dates: set[str] = set()
    for result in location_results.values():
        if result["status"] == "ok":
            ok_dates.update(result["target_dates"])
    horizon_dates = sorted(ok_dates)
    # Keep only dates that have at least one complete town forecast.
    for result in location_results.values():
        if result["status"] == "ok":
            result["target_dates"] = [day for day in result["target_dates"] if day in horizon_dates]
            result["days"] = {day: features for day, features in result["days"].items() if day in horizon_dates}

    ok_count = sum(1 for result in location_results.values() if result["status"] == "ok")
    if ok_count == len(locations):
        status = "live"
    elif ok_count > 0:
        status = "partial"
    else:
        status = "unavailable"

    return {
        "status": status,
        "generated_at_utc": generated_at,
        "fetched_epoch": time.time(),
        "horizon_dates": horizon_dates,
        "locations": location_results,
        "river": river_meta,
        "errors": errors,
        "weather_note": "Town weather, soil moisture, temperature and humidity come from the Open-Meteo forecast API (best-match model) with 7 past days and 4 forecast days. They are model forecasts, not local rain-gauge readings.",
        "forecast_horizon_note": "The model was trained on 2019-2024 ERA5 reanalysis and GloFAS data. Applying it to forecast values adds a forecast-model uncertainty that the validation metrics do not measure.",
    }


def get_live_forecast(force: bool = False) -> tuple[dict[str, Any], bool]:
    """Return (payload, fresh_fetch). Cached for 15 minutes unless force=True."""
    with _CACHE_LOCK:
        now = time.time()
        if not force and _CACHE["payload"] is not None and now < _CACHE["expires_at"]:
            return _CACHE["payload"], False
    payload = _fetch_live(force=force)
    with _CACHE_LOCK:
        _CACHE["payload"] = payload
        _CACHE["expires_at"] = time.time() + (CACHE_SECONDS if payload["status"] != "unavailable" else 120)
    return payload, True
