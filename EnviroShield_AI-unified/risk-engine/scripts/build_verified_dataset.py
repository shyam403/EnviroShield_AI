"""Build and verify the East Godavari daily dataset from frozen raw inputs and events.

Outputs:
- data/east_godavari_daily_2019_2024.csv: merged daily data with event labels.
- data/verification_summary.json: checks, event summaries and data quality facts.
- sources/manifest.json: SHA-256 hashes of the official source files.

Label rules:
- flood_event = 1 on dates inside an event window in risk_engine/events.csv.
- flood_event = 0 on eligible non-event dates outside all buffers.
- flood_event is blank on buffer dates (BUFFER_DAYS before and after each event);
  buffer dates are excluded from training and validation negatives.

Run from risk-engine/:  .venv/Scripts/python.exe scripts/build_verified_dataset.py
"""
from __future__ import annotations

import csv
import hashlib
import json
import statistics
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"
DATA_DIR = ROOT / "data"
SOURCES_DIR = ROOT / "sources"
EVENTS_PATH = ROOT / "risk_engine" / "events.csv"
SOURCES_PATH = ROOT / "risk_engine" / "sources.json"
OUTPUT_CSV = DATA_DIR / "east_godavari_daily_2019_2024.csv"
OUTPUT_SUMMARY = DATA_DIR / "verification_summary.json"

START_DATE = date(2019, 1, 1)
END_DATE = date(2024, 12, 31)
BUFFER_DAYS = 7
EXPECTED_EVENTS = 4

WEATHER_VARIABLES = [
    "precipitation_mm",
    "temperature_mean_c",
    "relative_humidity_mean_pct",
    "soil_moisture_0_7m3m3",
    "soil_moisture_7_28m3m3",
]
RIVER_VARIABLE = "river_discharge_m3s"

PHYSICAL_RANGES = {
    "precipitation_mm": (0.0, 600.0),
    "temperature_mean_c": (5.0, 50.0),
    "relative_humidity_mean_pct": (0.0, 100.0),
    "soil_moisture_0_7m3m3": (0.0, 1.0),
    "soil_moisture_7_28m3m3": (0.0, 1.0),
    "river_discharge_m3s": (0.0, 200000.0),
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def date_range(start: date, end: date):
    current = start
    while current <= end:
        yield current
        current += timedelta(days=1)


def load_events():
    events = []
    with EVENTS_PATH.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            start = date.fromisoformat(row["start_date"])
            end = date.fromisoformat(row["end_date"])
            if end < start:
                raise ValueError(f"Event {row['event_id']} ends before it starts")
            row["start"] = start
            row["end"] = end
            events.append(row)
    if len(events) < 3:
        raise ValueError("At least three verified events are required before training")
    if len(events) != EXPECTED_EVENTS:
        raise ValueError(f"Expected {EXPECTED_EVENTS} frozen events, found {len(events)}")
    return events


def label_for(day: date, events):
    event_ids = []
    for event in events:
        if event["start"] <= day <= event["end"]:
            event_ids.append(event["event_id"])
    if event_ids:
        return "1", "event", ";".join(event_ids)
    for event in events:
        buffer_start = event["start"] - timedelta(days=BUFFER_DAYS)
        buffer_end = event["end"] + timedelta(days=BUFFER_DAYS)
        if buffer_start <= day <= buffer_end:
            return "", "buffer", ""
    return "0", "non_event", ""


def summary_stats(values):
    return {
        "count": len(values),
        "min": round(min(values), 4),
        "max": round(max(values), 4),
        "mean": round(statistics.fmean(values), 4),
        "median": round(statistics.median(values), 4),
    }


def build_source_manifest() -> None:
    metadata = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    manifest = {"retrieved_on": metadata["retrieved_on"], "files": []}
    for source in metadata["sources"]:
        entry = {
            "id": source["id"],
            "publisher": source["publisher"],
            "title": source["title"],
            "url": source["url"],
            "file": source.get("file"),
            "used_for": source["used_for"],
        }
        if source.get("file"):
            path = ROOT / source["file"]
            if not path.exists():
                raise FileNotFoundError(f"Missing source file for {source['id']}: {path}")
            entry["sha256"] = sha256_file(path)
            entry["bytes"] = path.stat().st_size
            entry["file_type"] = path.suffix.lstrip(".")
        if source.get("text_excerpt"):
            text_path = ROOT / source["text_excerpt"]
            if not text_path.exists():
                raise FileNotFoundError(f"Missing excerpt for {source['id']}: {text_path}")
            entry["text_excerpt"] = source["text_excerpt"]
            entry["text_excerpt_sha256"] = sha256_file(text_path)
            entry["file_note"] = source.get("file_note")
        manifest["files"].append(entry)
    (SOURCES_DIR / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    SOURCES_DIR.mkdir(parents=True, exist_ok=True)
    weather = json.loads((RAW_DIR / "weather_era5_2019_2024.json").read_text(encoding="utf-8"))
    river = json.loads((RAW_DIR / "river_glofas_2019_2024.json").read_text(encoding="utf-8"))
    events = load_events()
    build_source_manifest()

    expected_dates = [day.isoformat() for day in date_range(START_DATE, END_DATE)]
    weather_dates = weather["daily"]["time"]
    river_dates = river["daily"]["time"]
    checks = {
        "expected_days": len(expected_dates),
        "weather_days": len(weather_dates),
        "river_days": len(river_dates),
        "weather_dates_complete_and_ordered": weather_dates == expected_dates,
        "river_dates_complete_and_ordered": river_dates == expected_dates,
        "weather_duplicate_dates": len(weather_dates) - len(set(weather_dates)),
        "river_duplicate_dates": len(river_dates) - len(set(river_dates)),
        "events_in_range": all(
            START_DATE <= event["start"] and event["end"] <= END_DATE for event in events
        ),
        "events_overlap": any(
            a["start"] <= b["end"] and b["start"] <= a["end"]
            for i, a in enumerate(events)
            for b in events[i + 1 :]
        ),
    }
    if not checks["weather_dates_complete_and_ordered"]:
        raise ValueError("Weather dates are not the expected continuous daily range")
    if not checks["river_dates_complete_and_ordered"]:
        raise ValueError("River dates are not the expected continuous daily range")
    if not checks["events_in_range"] or checks["events_overlap"]:
        raise ValueError("Event windows are out of range or overlap")

    weather_series = {
        "precipitation_mm": weather["daily"]["precipitation_sum"],
        "temperature_mean_c": weather["daily"]["temperature_2m_mean"],
        "relative_humidity_mean_pct": weather["daily"]["relative_humidity_2m_mean"],
        "soil_moisture_0_7m3m3": weather["daily"]["soil_moisture_0_to_7cm_mean"],
        "soil_moisture_7_28m3m3": weather["daily"]["soil_moisture_7_to_28cm_mean"],
    }
    river_series = {"river_discharge_m3s": river["daily"]["river_discharge"]}

    rows = []
    for index, day_iso in enumerate(expected_dates):
        day = date.fromisoformat(day_iso)
        row = {"date": day_iso}
        for name in WEATHER_VARIABLES:
            row[name] = weather_series[name][index]
        row[RIVER_VARIABLE] = river_series[RIVER_VARIABLE][index]
        label, split, event_ids = label_for(day, events)
        row["flood_event"] = label
        row["label_split"] = split
        row["event_ids"] = event_ids
        rows.append(row)

    # Data-quality checks on the merged daily records.
    variable_checks = {}
    for name in WEATHER_VARIABLES + [RIVER_VARIABLE]:
        values = [row[name] for row in rows]
        missing = sum(1 for value in values if value is None)
        low, high = PHYSICAL_RANGES[name]
        out_of_range = sum(
            1 for value in values if value is not None and not (low <= float(value) <= high)
        )
        present = [float(value) for value in values if value is not None]
        variable_checks[name] = {
            "missing": missing,
            "out_of_range": out_of_range,
            "allowed_range": [low, high],
            "observed": summary_stats(present) if present else None,
        }

    split_counts = Counter(row["label_split"] for row in rows)
    checks["row_count"] = len(rows)
    checks["split_counts"] = dict(sorted(split_counts.items()))
    checks["positive_days"] = split_counts.get("event", 0)
    checks["negative_days"] = split_counts.get("non_event", 0)
    checks["buffer_days"] = split_counts.get("buffer", 0)
    checks["buffer_days_each_side"] = BUFFER_DAYS
    checks["all_variables_complete"] = all(
        item["missing"] == 0 for item in variable_checks.values()
    )
    checks["all_values_in_physical_range"] = all(
        item["out_of_range"] == 0 for item in variable_checks.values()
    )
    if not checks["all_variables_complete"] or not checks["all_values_in_physical_range"]:
        raise ValueError("Data quality checks failed")

    by_date = {row["date"]: row for row in rows}
    event_summaries = []
    for event in events:
        days = list(date_range(event["start"], event["end"]))
        event_rows = [by_date[day.isoformat()] for day in days]
        rain = [float(r["precipitation_mm"]) for r in event_rows]
        discharge = [float(r[RIVER_VARIABLE]) for r in event_rows]
        peak_value = max(discharge)
        peak_date = event_rows[discharge.index(peak_value)]["date"]
        pre_start = event["start"] - timedelta(days=7)
        pre_rows = [
            by_date[day.isoformat()]
            for day in date_range(pre_start, event["start"] - timedelta(days=1))
        ]
        event_summaries.append(
            {
                "event_id": event["event_id"],
                "event_type": event["event_type"],
                "start_date": event["start_date"],
                "end_date": event["end_date"],
                "days": len(event_rows),
                "rain_total_mm": round(sum(rain), 2),
                "rain_max_day_mm": round(max(rain), 2),
                "rain_max_day_date": event_rows[rain.index(max(rain))]["date"],
                "rain_previous_7_days_mm": round(
                    sum(float(r["precipitation_mm"]) for r in pre_rows), 2
                ),
                "river_discharge_peak_m3s": round(peak_value, 2),
                "river_discharge_peak_date": peak_date,
                "river_discharge_mean_m3s": round(statistics.fmean(discharge), 2),
                "source_ids": event["source_ids"],
                "window_basis": event["window_basis"],
            }
        )

    with OUTPUT_CSV.open("w", newline="", encoding="utf-8") as handle:
        fieldnames = (
            ["date"]
            + WEATHER_VARIABLES
            + [RIVER_VARIABLE]
            + ["flood_event", "label_split", "event_ids"]
        )
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    fetch_metadata = json.loads((RAW_DIR / "fetch_metadata.json").read_text(encoding="utf-8"))
    summary = {
        "district": "East Godavari, Andhra Pradesh, India",
        "hazard": "Flood",
        "data_period": {"start_date": START_DATE.isoformat(), "end_date": END_DATE.isoformat()},
        "weather_point": {
            "requested_latitude": fetch_metadata["requested_latitude"],
            "requested_longitude": fetch_metadata["requested_longitude"],
            "response_latitude": fetch_metadata["files"]["weather"]["response_latitude"],
            "response_longitude": fetch_metadata["files"]["weather"]["response_longitude"],
        },
        "river_point": {
            "requested_latitude": fetch_metadata["requested_latitude"],
            "requested_longitude": fetch_metadata["requested_longitude"],
            "response_latitude": fetch_metadata["files"]["river"]["response_latitude"],
            "response_longitude": fetch_metadata["files"]["river"]["response_longitude"],
            "note": "GloFAS grid point nearest to Rajahmundry that carries the Godavari main-channel discharge. Nearby delta grid points (for example 16.925 N, 81.775 E) carry only small distributary flow and were rejected.",
        },
        "raw_source_files": {
            "weather": "data/raw/weather_era5_2019_2024.json",
            "river": "data/raw/river_glofas_2019_2024.json",
            "weather_sha256": sha256_file(RAW_DIR / "weather_era5_2019_2024.json"),
            "river_sha256": sha256_file(RAW_DIR / "river_glofas_2019_2024.json"),
        },
        "checks": checks,
        "variable_checks": variable_checks,
        "events": event_summaries,
        "output_dataset": "data/east_godavari_daily_2019_2024.csv",
        "output_dataset_sha256": sha256_file(OUTPUT_CSV),
    }
    OUTPUT_SUMMARY.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    print("Dataset checks:")
    for key in (
        "row_count",
        "expected_days",
        "split_counts",
        "events_in_range",
        "events_overlap",
        "all_variables_complete",
        "all_values_in_physical_range",
    ):
        print(f"  {key}: {checks[key]}")
    print("\nVariable checks:")
    for name, item in variable_checks.items():
        print(
            f"  {name}: missing={item['missing']}, out_of_range={item['out_of_range']}, "
            f"min={item['observed']['min']}, max={item['observed']['max']}"
        )
    print("\nEvent summaries:")
    for item in event_summaries:
        print(
            f"  {item['event_id']} {item['start_date']}..{item['end_date']}: "
            f"rain={item['rain_total_mm']} mm, pre7={item['rain_previous_7_days_mm']} mm, "
            f"river_peak={item['river_discharge_peak_m3s']} m3/s on {item['river_discharge_peak_date']}"
        )
    print(f"\nWrote {OUTPUT_CSV.relative_to(ROOT)} and {OUTPUT_SUMMARY.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
