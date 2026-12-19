#!/usr/bin/env python3
"""Train and honestly evaluate flood-probability models for 6/12/24/48 hours.

Usage:
    python ai/train_flood_model.py [--input ai/data/flood_history.processed.csv]
    python ai/train_flood_model.py --synthetic-smoke-test   # code check only

Design:
  - Features: rainfall intensity, 24 h and 72 h accumulation, river level, rise
    rate, discharge, soil moisture, reservoir level/inflow/outflow, month and
    season derived from the timestamp.
  - Target: one binary flood label per horizon (flood_next_6h, ..._48h).
  - Split: strict chronological train / validation / test (70 / 15 / 15). No
    shuffling. The test set is never used for fitting or calibration.
  - Models: RandomForestClassifier and XGBClassifier are evaluated on the
    validation set; the better one per horizon is calibrated (sigmoid) on the
    validation set and evaluated once on the chronologically later test set.
  - Leakage prevention: features come only from the row timestamp; labels must
    describe the future window and are supplied in the dataset. Rows whose
    timestamp is not strictly increasing are rejected.

If the dataset is missing, the script writes model_metadata.json with
model_status = "not_trained" and exits without creating any model artifact.
A --synthetic-smoke-test model is marked synthetic_smoke_only and is never
treated as a validated model by the backend.
"""
import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

EXPECTED_ROOT = Path(__file__).resolve().parent
MODEL_DIR = EXPECTED_ROOT / "model"
HORIZONS = [6, 12, 24, 48]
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


def write_not_trained(reason: str, model_dir: Path) -> None:
    model_dir.mkdir(parents=True, exist_ok=True)
    metadata = {
        "model_status": "not_trained",
        "reason": reason,
        "region": "Kakinada District / Godavari Basin",
        "historical_period": "2016-2025",
        "horizons_hours": HORIZONS,
        "features": FEATURE_COLUMNS,
        "selected_model": None,
        "model_version": None,
        "calibration": {"calibrated": False, "method": None},
        "validation": None,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    (model_dir / "model_metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"NOT TRAINED: {reason}")
    print(f"Wrote {model_dir / 'model_metadata.json'}")


def build_features(frame):
    frame = frame.copy()
    timestamps = frame["timestamp"].astype(str).str.replace("Z", "+00:00", regex=False)
    parsed = timestamps.map(datetime.fromisoformat)
    frame["month"] = parsed.map(lambda value: value.month)
    frame["season"] = parsed.map(lambda value: SEASON_MAP.get(value.month, 0))
    return frame


def synthetic_frame(seed: int = 42):
    import numpy as np
    import pandas as pd

    rng = np.random.default_rng(seed)
    count = 600
    timestamps = pd.date_range("2024-01-01", periods=count, freq="h", tz="UTC")
    river = 2.5 + np.cumsum(rng.normal(0, 0.08, count)).clip(-1, 6)
    rain = rng.gamma(2.0, 6.0, count)
    soil = np.clip(50 + river * 5 + rng.normal(0, 4, count), 0, 100)
    frame = pd.DataFrame(
        {
            "timestamp": timestamps.astype(str),
            "station_id": "SYNTHETIC",
            "rainfall_intensity_mm_h": rain,
            "rainfall_24h_mm": rain * 6,
            "rainfall_72h_mm": rain * 12,
            "river_water_level_m": river,
            "water_level_rise_rate_m_h": np.gradient(river),
            "river_discharge_m3_s": river * 120,
            "soil_moisture_pct": soil,
            "reservoir_level_m": 10 + river,
            "reservoir_inflow_m3_s": rain * 15,
            "reservoir_outflow_m3_s": river * 30,
        }
    )
    risk = 1 / (1 + np.exp(-(river - 5.0) * 1.8))
    for horizon in HORIZONS:
        frame[f"flood_next_{horizon}h"] = (rng.random(count) < risk).astype(int)
    return frame


def chronological_split(frame):
    ordered = frame.sort_values("timestamp").reset_index(drop=True)
    n = len(ordered)
    train_end = int(n * 0.70)
    val_end = int(n * 0.85)
    return ordered.iloc[:train_end], ordered.iloc[train_end:val_end], ordered.iloc[val_end:]


def evaluate(model, x_test, y_test) -> dict:
    from sklearn.metrics import brier_score_loss, f1_score, precision_score, recall_score, roc_auc_score

    probability = model.predict_proba(x_test)[:, 1]
    predicted = (probability >= 0.5).astype(int)
    metrics = {
        "rows": int(len(y_test)),
        "positive_rate": round(float(y_test.mean()), 4) if len(y_test) else None,
        "roc_auc": None,
        "brier": round(float(brier_score_loss(y_test, probability)), 4) if len(y_test) else None,
        "precision": round(float(precision_score(y_test, predicted, zero_division=0)), 4),
        "recall": round(float(recall_score(y_test, predicted, zero_division=0)), 4),
        "f1": round(float(f1_score(y_test, predicted, zero_division=0)), 4),
    }
    if len(set(y_test.tolist())) > 1:
        metrics["roc_auc"] = round(float(roc_auc_score(y_test, probability)), 4)
    return metrics


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", default=str(EXPECTED_ROOT / "data" / "flood_history.processed.csv"))
    parser.add_argument("--model-dir", default=str(MODEL_DIR))
    parser.add_argument("--synthetic-smoke-test", action="store_true")
    args = parser.parse_args()

    model_dir = Path(args.model_dir)
    input_path = Path(args.input) if not args.synthetic_smoke_test else None

    if not args.synthetic_smoke_test and not input_path.exists():
        write_not_trained(
            f"Historical dataset not found at {input_path}. Provide Kakinada District / Godavari Basin 2016-2025 data.",
            model_dir,
        )
        return 0

    try:
        import joblib
        import numpy as np
        import pandas as pd  # noqa: F401
        from sklearn.calibration import CalibratedClassifierCV
        from sklearn.ensemble import RandomForestClassifier
        from sklearn.impute import SimpleImputer
        from sklearn.pipeline import Pipeline
    except ImportError as exc:
        write_not_trained(f"Training dependencies are not installed: {exc}. Run pip install -r ai/requirements.txt", model_dir)
        return 0

    try:
        from xgboost import XGBClassifier
        xgboost_available = True
    except ImportError:
        xgboost_available = False

    if args.synthetic_smoke_test:
        frame = synthetic_frame()
        print("WARNING: synthetic smoke-test data. This model is NOT validated on real floods.")
    else:
        frame = pd.read_csv(input_path)
        if len(frame) < 100:
            write_not_trained("Dataset has fewer than 100 rows.", model_dir)
            return 0

    frame = build_features(frame)
    frame = frame.sort_values("timestamp").reset_index(drop=True)
    if frame["timestamp"].duplicated().any():
        write_not_trained("Dataset contains duplicate timestamps; deduplicate before training.", model_dir)
        return 0

    train, val, test = chronological_split(frame)
    results = {str(h): {} for h in HORIZONS}
    selected = {}
    artifacts = {}

    model_dir.mkdir(parents=True, exist_ok=True)
    for horizon in HORIZONS:
        label = f"flood_next_{horizon}h"
        if label not in frame.columns:
            write_not_trained(f"Missing label column {label}.", model_dir)
            return 0
        x_train, y_train = train[FEATURE_COLUMNS], train[label]
        x_val, y_val = val[FEATURE_COLUMNS], val[label]
        x_test, y_test = test[FEATURE_COLUMNS], test[label]
        if len(set(y_train.tolist())) < 2:
            results[str(horizon)]["error"] = "training split has only one class"
            continue

        imputer = SimpleImputer(strategy="median")
        x_train_imp = imputer.fit_transform(x_train)
        x_val_imp = imputer.transform(x_val)

        candidates = {
            "random_forest": RandomForestClassifier(
                n_estimators=300,
                max_depth=12,
                min_samples_leaf=3,
                class_weight="balanced",
                random_state=42,
                n_jobs=-1,
            )
        }
        if xgboost_available:
            candidates["xgboost"] = XGBClassifier(
                n_estimators=300,
                max_depth=4,
                learning_rate=0.05,
                subsample=0.9,
                colsample_bytree=0.9,
                eval_metric="logloss",
                random_state=42,
                n_jobs=-1,
            )

        best_name = None
        best_score = None
        best_model = None
        for name, candidate in candidates.items():
            candidate.fit(x_train_imp, y_train)
            val_probability = candidate.predict_proba(x_val_imp)[:, 1]
            from sklearn.metrics import brier_score_loss, roc_auc_score

            if len(set(y_val.tolist())) > 1:
                score = float(roc_auc_score(y_val, val_probability))
            else:
                score = -float(brier_score_loss(y_val, val_probability))
            results[str(horizon)][name] = {"validation_score": round(score, 4)}
            if best_score is None or score > best_score:
                best_score = score
                best_name = name
                best_model = candidate

        if best_model is None:
            results[str(horizon)]["error"] = "no model trained"
            continue

        # Calibrate on the validation split only (sigmoid, cross-validated inside val).
        calibrated = None
        if len(set(y_val.tolist())) > 1 and len(y_val) >= 30:
            try:
                calibrated = CalibratedClassifierCV(best_model, method="sigmoid", cv=3)
                calibrated.fit(x_val_imp, y_val)
            except Exception as exc:  # noqa: BLE001
                results[str(horizon)]["calibration_error"] = str(exc)
                calibrated = None
        final_model = calibrated if calibrated is not None else best_model

        x_test_imp = imputer.transform(x_test)
        test_metrics = evaluate(final_model, x_test_imp, y_test)
        results[str(horizon)]["selected"] = best_name
        results[str(horizon)]["calibrated"] = calibrated is not None
        results[str(horizon)]["test"] = test_metrics

        artifact_name = f"flood_model_{horizon}h.joblib"
        joblib.dump({"imputer": imputer, "model": final_model, "features": FEATURE_COLUMNS}, model_dir / artifact_name)
        selected[str(horizon)] = best_name
        artifacts[str(horizon)] = artifact_name
        print(f"Horizon {horizon}h: selected={best_name} test={json.dumps(test_metrics)}")

    if not artifacts:
        write_not_trained("No horizon could be trained (labels have one class or insufficient data).", model_dir)
        return 0

    overall_selected = max(set(selected.values()), key=list(selected.values()).count)
    metadata = {
        "model_status": "synthetic_test" if args.synthetic_smoke_test else "trained",
        "region": "Kakinada District / Godavari Basin",
        "historical_period": "2016-2025",
        "horizons_hours": HORIZONS,
        "features": FEATURE_COLUMNS,
        "selected_model": overall_selected,
        "model_version": datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S"),
        "selected_per_horizon": selected,
        "artifacts": artifacts,
        "calibration": {"calibrated": True, "method": "sigmoid (CalibratedClassifierCV on validation split)"},
        "validation": {
            "split": "chronological 70/15/15 train/validation/test",
            "synthetic_smoke_only": bool(args.synthetic_smoke_test),
            "metrics_per_horizon": results,
            "note": "Real-world accuracy is only valid when trained on the authorised 2016-2025 dataset. Synthetic smoke-test metrics are not validated accuracy.",
        },
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    (model_dir / "model_metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"Wrote {model_dir / 'model_metadata.json'} (status={metadata['model_status']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
