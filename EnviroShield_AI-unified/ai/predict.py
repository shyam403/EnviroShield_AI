#!/usr/bin/env python3
"""Run the trained flood model and output JSON predictions for 6/12/24/48 h.

Called by backend/flood-prediction.js only when model_metadata.json says
model_status = "trained" and validation.synthetic_smoke_only is not true.
Input on stdin: {"reading": {...}, "model_dir": "..."}
Output on stdout: {"predictions": [{horizon_hours, flood_probability_pct, ...}]}
"""
import json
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
    "month",
    "season",
]
SEASON_MAP = {12: 0, 1: 0, 2: 0, 3: 1, 4: 1, 5: 1, 6: 2, 7: 2, 8: 2, 9: 2, 10: 3, 11: 3}


def season_of(month: int) -> int:
    return SEASON_MAP.get(month, 0)


def main() -> int:
    payload = json.load(sys.stdin)
    reading = payload.get("reading") or {}
    model_dir = Path(payload.get("model_dir") or (Path(__file__).resolve().parent / "model"))
    metadata = json.loads((model_dir / "model_metadata.json").read_text(encoding="utf-8"))

    if (
        metadata.get("model_status") != "trained"
        or metadata.get("validation", {}).get("synthetic_smoke_only") is True
    ):
        print(json.dumps({"predictions": [], "reason": "model is not trained"}))
        return 0

    import joblib
    import numpy as np  # noqa: F401

    timestamp = reading.get("sensor_timestamp") or reading.get("created_at")
    try:
        parsed = datetime.fromisoformat(str(timestamp).replace("Z", "+00:00"))
    except ValueError:
        parsed = datetime.now(timezone.utc)
    month = parsed.month
    row = {
        "rainfall_intensity_mm_h": reading.get("rainfall_intensity_mm_h"),
        "rainfall_24h_mm": reading.get("rainfall_24h_mm"),
        "rainfall_72h_mm": reading.get("rainfall_72h_mm"),
        "river_water_level_m": reading.get("river_water_level_m"),
        "water_level_rise_rate_m_h": reading.get("water_level_rise_rate_m_h"),
        "river_discharge_m3_s": reading.get("river_discharge_m3_s"),
        "soil_moisture_pct": reading.get("soil_moisture_pct"),
        "reservoir_level_m": reading.get("reservoir_level_m"),
        "reservoir_inflow_m3_s": reading.get("reservoir_inflow_m3_s"),
        "reservoir_outflow_m3_s": reading.get("reservoir_outflow_m3_s"),
        "month": month,
        "season": season_of(month),
    }

    predictions = []
    for horizon in metadata.get("horizons_hours", [6, 12, 24, 48]):
        artifact = metadata.get("artifacts", {}).get(str(horizon))
        if not artifact:
            continue
        bundle = joblib.load(model_dir / artifact)
        features = bundle.get("features") or FEATURE_COLUMNS
        matrix = np.array([[row.get(name) if row.get(name) is not None else np.nan for name in features]], dtype=float)
        matrix_imp = bundle["imputer"].transform(matrix)
        probability = float(bundle["model"].predict_proba(matrix_imp)[0][1])
        pct = round(max(0.0, min(1.0, probability)) * 100.0, 2)

        importances = []
        model = bundle["model"]
        inner = getattr(model, "calibrated_classifiers_", None)
        if inner:
            base = inner[0].estimator
            values = getattr(base, "feature_importances_", None)
            if values is not None:
                importances = list(zip(features, values))
        else:
            values = getattr(model, "feature_importances_", None)
            if values is not None:
                importances = list(zip(features, values))
        importances.sort(key=lambda item: float(item[1]), reverse=True)
        contributing = [
            {"parameter": name, "importance": round(float(value), 5)}
            for name, value in importances[:5]
        ]

        predictions.append(
            {
                "horizon_hours": horizon,
                "flood_probability_pct": pct,
                "model_confidence": round(max(probability, 1.0 - probability), 4),
                "contributing_parameters": contributing,
            }
        )

    print(json.dumps({"predictions": predictions}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
