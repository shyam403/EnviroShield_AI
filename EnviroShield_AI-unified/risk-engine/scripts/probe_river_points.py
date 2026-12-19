"""Probe GloFAS points near Rajahmundry to check that the selected point is the Godavari.

Read-only diagnostic. Uses only the Python standard library.
"""
from __future__ import annotations

import json
import urllib.parse
import urllib.request
from datetime import date, timedelta

POINTS = [
    (16.97, 81.74, "Rajahmundry (selected)"),
    (16.95, 81.72, "Godavari west of city"),
    (17.00, 81.70, "Godavari upstream NW"),
    (17.02, 81.71, "Godavari upstream N"),
    (16.94, 81.78, "city centre/delta"),
    (16.95, 81.82, "Dowleswaram barrage"),
    (16.99, 81.75, "city east/delta"),
    (16.98, 81.86, "downstream east"),
]
EVENTS = [
    ("2019-08-06", "2019-08-11"),
    ("2020-08-16", "2020-08-21"),
    ("2022-07-16", "2022-07-19"),
    ("2024-09-11", "2024-09-14"),
]


def fetch(points):
    params = {
        "latitude": ",".join(str(p[0]) for p in points),
        "longitude": ",".join(str(p[1]) for p in points),
        "daily": "river_discharge",
        "start_date": "2019-01-01",
        "end_date": "2024-12-31",
        "timezone": "Asia/Kolkata",
    }
    url = "https://flood-api.open-meteo.com/v1/flood?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=90) as response:
        payload = json.load(response)
    return payload if isinstance(payload, list) else [payload]


def window_peak(dates, values, start, end):
    start_d, end_d = date.fromisoformat(start), date.fromisoformat(end)
    pairs = [
        (float(v), d)
        for d, v in zip(dates, values)
        if v is not None and start_d - timedelta(days=2) <= date.fromisoformat(d) <= end_d + timedelta(days=3)
    ]
    return max(pairs) if pairs else (None, None)


def main():
    payloads = fetch(POINTS)
    for point, payload in zip(POINTS, payloads):
        lat, lon, label = point
        daily = payload["daily"]
        dates, values = daily["time"], daily["river_discharge"]
        peaks = [window_peak(dates, values, s, e) for s, e in EVENTS]
        print(f"{label:28s} request=({lat},{lon}) grid=({payload['latitude']},{payload['longitude']})")
        for (start, end), (peak, day) in zip(EVENTS, peaks):
            print(f"    {start}..{end}: peak {peak} m3/s on {day}")
        top = sorted(
            ((float(v), d) for d, v in zip(dates, values) if v is not None),
            reverse=True,
        )[:8]
        print("    all-time top:", ", ".join(f"{d}={v:.0f}" for v, d in top))


if __name__ == "__main__":
    main()
