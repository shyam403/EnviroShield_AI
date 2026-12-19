#!/usr/bin/env python3
"""Validate and prepare a historical flood dataset for the training pipeline.

Usage:
    python ai/ingest_historical_data.py ai/data/flood_history.csv

The script validates schema, units/ranges and timestamps, checks that the
4 horizon labels are binary and 0/1, removes duplicate (station, timestamp)
rows, sorts chronologically and writes `<input>.processed.csv`. It never
invents rows or fills labels.
"""
import argparse
import csv
import sys
from datetime import datetime, timezone
from pathlib import Path

FEATURE_COLUMNS = [
    "rainfall_intensity_mm_h",
    "rainfall_24h_mm",
    "rainfall_72h_mm",
    "river_water_level_m",
    "water_level_rise_rate_m_h",
    "river_discharge_m3_s",
    "soil_moisture_pct",
    "reservoir_level_m",
    "reservoir_inflow_m3_s",
    "reservoir_outflow_m3_s",
]
LABEL_COLUMNS = ["flood_next_6h", "flood_next_12h", "flood_next_24h", "flood_next_48h"]
REQUIRED = ["timestamp", "station_id", *FEATURE_COLUMNS, *LABEL_COLUMNS]
RANGES = {
    "rainfall_intensity_mm_h": (0, 500),
    "rainfall_24h_mm": (0, 2000),
    "rainfall_72h_mm": (0, 4000),
    "river_water_level_m": (0, 30),
    "water_level_rise_rate_m_h": (-5, 10),
    "river_discharge_m3_s": (0, 10000),
    "soil_moisture_pct": (0, 100),
    "reservoir_level_m": (0, 50),
    "reservoir_inflow_m3_s": (0, 5000),
    "reservoir_outflow_m3_s": (0, 5000),
}


def parse_timestamp(value: str) -> datetime:
    text = value.strip().replace("Z", "+00:00")
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("input", help="CSV file with historical flood observations")
    parser.add_argument("--output", help="Processed CSV path (default: <input>.processed.csv)")
    args = parser.parse_args()

    source = Path(args.input)
    if not source.exists():
        print(f"ERROR: dataset not found: {source}", file=sys.stderr)
        return 2

    output = Path(args.output) if args.output else source.with_suffix(".processed.csv")
    seen = set()
    rows = []
    errors = []

    with source.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        missing = [column for column in REQUIRED if column not in (reader.fieldnames or [])]
        if missing:
            print(f"ERROR: missing columns: {', '.join(missing)}", file=sys.stderr)
            return 2

        for line_no, row in enumerate(reader, start=2):
            try:
                timestamp = parse_timestamp(row["timestamp"])
            except ValueError:
                errors.append(f"line {line_no}: invalid timestamp")
                continue
            station = (row.get("station_id") or "").strip()
            if not station:
                errors.append(f"line {line_no}: empty station_id")
                continue
            key = (station, timestamp)
            if key in seen:
                continue
            seen.add(key)

            cleaned = {"timestamp": timestamp.isoformat(), "station_id": station}
            bad = False
            for column in FEATURE_COLUMNS:
                try:
                    value = float(row[column])
                except (TypeError, ValueError):
                    errors.append(f"line {line_no}: {column} is not numeric")
                    bad = True
                    break
                low, high = RANGES[column]
                if not (low <= value <= high):
                    errors.append(f"line {line_no}: {column}={value} outside {low}-{high}")
                    bad = True
                    break
                cleaned[column] = value
            if bad:
                continue
            for column in LABEL_COLUMNS:
                raw = str(row[column]).strip().lower()
                if raw not in ("0", "1", "true", "false"):
                    errors.append(f"line {line_no}: {column} must be 0 or 1")
                    bad = True
                    break
                cleaned[column] = 1 if raw in ("1", "true") else 0
            if bad:
                continue
            rows.append(cleaned)

    if errors:
        for error in errors[:50]:
            print(f"ERROR: {error}", file=sys.stderr)
        print(f"ERROR: {len(errors)} validation error(s); dataset not written", file=sys.stderr)
        return 1
    if len(rows) < 100:
        print(f"ERROR: only {len(rows)} valid rows; at least 100 are needed for a split", file=sys.stderr)
        return 1

    rows.sort(key=lambda item: (item["timestamp"], item["station_id"]))
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["timestamp", "station_id", *FEATURE_COLUMNS, *LABEL_COLUMNS])
        writer.writeheader()
        writer.writerows(rows)

    print(f"OK: wrote {len(rows)} rows to {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
