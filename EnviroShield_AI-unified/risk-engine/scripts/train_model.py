"""Train and validate the East Godavari flood-risk model.

Design:
- Features use only information available on the prediction day: same-day weather,
  trailing rainfall sums (3 and 7 days), soil moisture, current GloFAS discharge and
  the 3-day discharge change. No future data is used.
- Labels come from risk_engine/events.csv. Buffer days (+/- 7 days around each event)
  are excluded from training and validation.
- Two models are compared: regularised logistic regression and random forest.
- Validation: leave-one-event-out cross-validation and a chronological 2019-2022
  train / 2023-2024 test split. The hit rate is measured, never assumed.
- The model with the better leave-one-event-out hit rate (then lower false-positive
  rate) is saved. Fixed random seed 42.

Run from risk-engine/:  .venv/Scripts/python.exe scripts/train_model.py
"""
from __future__ import annotations

import csv
import hashlib
import json
from datetime import date
from pathlib import Path

import joblib
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parents[1]
DATASET = ROOT / "data" / "east_godavari_daily_2019_2024.csv"
SUMMARY = ROOT / "data" / "verification_summary.json"
EVENTS_PATH = ROOT / "risk_engine" / "events.csv"
MODEL_DIR = ROOT / "model"
MODEL_PATH = MODEL_DIR / "flood_risk_model.joblib"
VALIDATION_PATH = MODEL_DIR / "validation_report.json"
METADATA_PATH = MODEL_DIR / "model_metadata.json"

SEED = 42
ALERT_THRESHOLD = 0.5
RISK_THRESHOLDS = {
    "low_below": 0.5,
    "moderate_from": 0.5,
    "high_from": 0.65,
    "critical_from": 0.85,
}

FEATURE_NAMES = [
    "precipitation_mm",
    "rain_3d_mm",
    "rain_7d_mm",
    "temperature_mean_c",
    "relative_humidity_mean_pct",
    "soil_moisture_0_7",
    "soil_moisture_7_28",
    "river_discharge_m3s",
    "river_discharge_change_3d_m3s",
]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_rows():
    rows = []
    with DATASET.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            parsed = {"date": row["date"], "label_split": row["label_split"]}
            parsed["flood_event"] = (
                1 if row["flood_event"] == "1" else 0 if row["flood_event"] == "0" else None
            )
            for key in (
                "precipitation_mm",
                "temperature_mean_c",
                "relative_humidity_mean_pct",
                "soil_moisture_0_7m3m3",
                "soil_moisture_7_28m3m3",
                "river_discharge_m3s",
            ):
                parsed[key] = float(row[key]) if row[key] != "" else None
            rows.append(parsed)
    rows.sort(key=lambda item: item["date"])
    return rows


def build_features(rows):
    precip = np.array([r["precipitation_mm"] for r in rows], dtype=float)
    discharge = np.array([r["river_discharge_m3s"] for r in rows], dtype=float)
    features = []
    for i, row in enumerate(rows):
        rain_3d = float(np.nansum(precip[max(0, i - 2) : i + 1]))
        rain_7d = float(np.nansum(precip[max(0, i - 6) : i + 1]))
        change_3d = (
            float(discharge[i] - discharge[max(0, i - 3)])
            if i >= 3
            else 0.0
        )
        features.append(
            [
                row["precipitation_mm"],
                rain_3d,
                rain_7d,
                row["temperature_mean_c"],
                row["relative_humidity_mean_pct"],
                row["soil_moisture_0_7m3m3"],
                row["soil_moisture_7_28m3m3"],
                row["river_discharge_m3s"],
                change_3d,
            ]
        )
    return np.asarray(features, dtype=float)


def make_logistic():
    return Pipeline(
        [
            ("imputer", SimpleImputer(strategy="median")),
            ("scaler", StandardScaler()),
            (
                "classifier",
                LogisticRegression(
                    alpha=1.0,
                    class_weight="balanced",
                    max_iter=5000,
                    random_state=SEED,
                ),
            ),
        ]
    )


def make_random_forest():
    return Pipeline(
        [
            ("imputer", SimpleImputer(strategy="median")),
            (
                "classifier",
                RandomForestClassifier(
                    n_estimators=500,
                    max_depth=8,
                    min_samples_leaf=2,
                    class_weight="balanced_subsample",
                    random_state=SEED,
                    n_jobs=-1,
                ),
            ),
        ]
    )


MODEL_FACTORIES = {
    "logistic_regression": make_logistic,
    "random_forest": make_random_forest,
}


def load_events():
    events = []
    with EVENTS_PATH.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            row["start"] = date.fromisoformat(row["start_date"])
            row["end"] = date.fromisoformat(row["end_date"])
            events.append(row)
    return events


def in_event(day: date, event) -> bool:
    return event["start"] <= day <= event["end"]


def evaluate_predictions(probabilities, rows, event):
    positive_idx = [
        i
        for i, row in enumerate(rows)
        if row["label_split"] == "event" and in_event(date.fromisoformat(row["date"]), event)
    ]
    year = event["start"].year
    negative_idx = [
        i
        for i, row in enumerate(rows)
        if row["label_split"] == "non_event" and date.fromisoformat(row["date"]).year == year
    ]
    hits = [1 if probabilities[i] >= ALERT_THRESHOLD else 0 for i in positive_idx]
    false_positives = [1 if probabilities[i] >= ALERT_THRESHOLD else 0 for i in negative_idx]
    return {
        "event_id": event["event_id"],
        "event_start": event["start_date"],
        "event_end": event["end_date"],
        "positive_days": len(positive_idx),
        "hit_days": int(sum(hits)),
        "hit_rate": round(sum(hits) / len(hits), 4) if hits else None,
        "event_detected": bool(sum(hits) > 0),
        "same_year_negative_days": len(negative_idx),
        "same_year_false_positives": int(sum(false_positives)),
        "same_year_false_positive_rate": round(sum(false_positives) / len(false_positives), 4)
        if false_positives
        else None,
        "mean_positive_probability": round(float(np.mean([probabilities[i] for i in positive_idx])), 4)
        if positive_idx
        else None,
        "mean_negative_probability": round(float(np.mean([probabilities[i] for i in negative_idx])), 4)
        if negative_idx
        else None,
    }


def pooled_metrics(probabilities, rows, mask):
    y_true = np.array([rows[i]["flood_event"] for i in range(len(rows)) if mask[i]], dtype=int)
    y_prob = np.array([probabilities[i] for i in range(len(rows)) if mask[i]], dtype=float)
    y_pred = (y_prob >= ALERT_THRESHOLD).astype(int)
    pos = y_true == 1
    neg = y_true == 0
    tp = int(np.sum((y_pred == 1) & pos))
    fp = int(np.sum((y_pred == 1) & neg))
    tn = int(np.sum((y_pred == 0) & neg))
    fn = int(np.sum((y_pred == 0) & pos))
    return {
        "rows": int(len(y_true)),
        "positive_days": int(pos.sum()),
        "negative_days": int(neg.sum()),
        "true_positives": tp,
        "false_negatives": fn,
        "false_positives": fp,
        "true_negatives": tn,
        "hit_rate": round(tp / (tp + fn), 4) if (tp + fn) else None,
        "false_positive_rate": round(fp / (fp + tn), 4) if (fp + tn) else None,
        "precision": round(tp / (tp + fp), 4) if (tp + fp) else None,
        "recall": round(tp / (tp + fn), 4) if (tp + fn) else None,
        "f1": round(2 * tp / (2 * tp + fp + fn), 4) if (2 * tp + fp + fn) else None,
        "roc_auc": round(float(roc_auc_score(y_true, y_prob)), 4)
        if pos.any() and neg.any()
        else None,
    }


def run_loeo(rows, X, events, factory):
    probabilities = np.full(len(rows), np.nan, dtype=float)
    per_event = []
    labeled = np.array([r["label_split"] in ("event", "non_event") for r in rows])
    for event in events:
        validation_mask = np.array(
            [
                labeled[i]
                and (
                    (rows[i]["label_split"] == "event"
                     and date.fromisoformat(rows[i]["date"]) >= event["start"]
                     and date.fromisoformat(rows[i]["date"]) <= event["end"])
                    or date.fromisoformat(rows[i]["date"]).year == event["start"].year
                    and rows[i]["label_split"] == "non_event"
                )
                for i in range(len(rows))
            ]
        )
        train_mask = labeled & ~validation_mask
        model = factory()
        model.fit(X[train_mask], np.array([rows[i]["flood_event"] for i in range(len(rows)) if train_mask[i]]))
        fold_prob = model.predict_proba(X)[:, 1]
        probabilities[validation_mask] = fold_prob[validation_mask]
        per_event.append(evaluate_predictions(fold_prob, rows, event))
    evaluated = labeled & ~np.isnan(probabilities)
    pooled = pooled_metrics(probabilities, rows, evaluated)
    return {
        "per_event": per_event,
        "pooled": pooled,
        "event_hit_rate_mean": round(
            float(np.mean([item["hit_rate"] for item in per_event if item["hit_rate"] is not None])), 4
        ),
        "events_detected": sum(1 for item in per_event if item["event_detected"]),
        "events_total": len(per_event),
    }


def run_chronological(rows, X, events, factory):
    train_mask = np.array(
        [
            rows[i]["label_split"] in ("event", "non_event")
            and date.fromisoformat(rows[i]["date"]).year <= 2022
            for i in range(len(rows))
        ]
    )
    test_mask = np.array(
        [
            rows[i]["label_split"] in ("event", "non_event")
            and date.fromisoformat(rows[i]["date"]).year >= 2023
            for i in range(len(rows))
        ]
    )
    model = factory()
    model.fit(X[train_mask], np.array([rows[i]["flood_event"] for i in range(len(rows)) if train_mask[i]]))
    probabilities = model.predict_proba(X)[:, 1]
    test_events = [event for event in events if event["start"].year >= 2023]
    per_event = [evaluate_predictions(probabilities, rows, event) for event in test_events]
    pooled = pooled_metrics(probabilities, rows, test_mask)
    return {
        "train_period": "2019-01-01 to 2022-12-31",
        "test_period": "2023-01-01 to 2024-12-31",
        "train_rows": int(train_mask.sum()),
        "test_rows": int(test_mask.sum()),
        "per_event": per_event,
        "pooled": pooled,
    }


def model_medians(rows, X):
    train_mask = np.array([r["label_split"] in ("event", "non_event") for r in rows])
    medians = np.nanmedian(X[train_mask], axis=0)
    return [float(value) for value in medians]


def main() -> None:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    summary = json.loads(SUMMARY.read_text(encoding="utf-8"))
    rows = load_rows()
    X = build_features(rows)
    events = load_events()
    labeled = np.array([r["label_split"] in ("event", "non_event") for r in rows])
    y = np.array([rows[i]["flood_event"] for i in range(len(rows)) if labeled[i]], dtype=int)

    results = {}
    for name, factory in MODEL_FACTORIES.items():
        loeo = run_loeo(rows, X, events, factory)
        chronological = run_chronological(rows, X, events, factory)
        results[name] = {
            "leave_one_event_out": loeo,
            "chronological_2023_2024": chronological,
        }
        print(f"\n=== {name} ===")
        print("LOEO per-event hit rates:")
        for item in loeo["per_event"]:
            print(
                f"  {item['event_id']}: {item['hit_days']}/{item['positive_days']} "
                f"({item['hit_rate']}), detected={item['event_detected']}, "
                f"same-year FPR={item['same_year_false_positive_rate']}"
            )
        print("LOEO pooled:", loeo["pooled"])
        print("Chronological pooled:", chronological["pooled"])
        for item in chronological["per_event"]:
            print(
                f"  {item['event_id']}: {item['hit_days']}/{item['positive_days']} "
                f"({item['hit_rate']}), detected={item['event_detected']}, "
                f"same-year FPR={item['same_year_false_positive_rate']}"
            )

    # Choose the model by leave-one-event-out hit rate, then lower false-positive rate,
    # then chronological hit rate, then name for a deterministic tie-break.
    def rank(name):
        loeo = results[name]["leave_one_event_out"]
        chrono = results[name]["chronological_2023_2024"]
        chrono_hit = (
            float(np.mean([e["hit_rate"] for e in chrono["per_event"] if e["hit_rate"] is not None]))
            if chrono["per_event"]
            else 0.0
        )
        return (
            loeo["pooled"]["hit_rate"] or 0.0,
            -(loeo["pooled"]["false_positive_rate"] or 1.0),
            chrono_hit,
            name,
        )

    selected_name = max(MODEL_FACTORIES, key=rank)
    selected_factory = MODEL_FACTORIES[selected_name]
    final_model = selected_factory()
    final_model.fit(X[labeled], y)

    medians = model_medians(rows, X)
    artifact = {
        "model": final_model,
        "model_name": selected_name,
        "feature_names": FEATURE_NAMES,
        "training_medians": medians,
        "alert_threshold": ALERT_THRESHOLD,
        "risk_thresholds": RISK_THRESHOLDS,
        "seed": SEED,
    }
    joblib.dump(artifact, MODEL_PATH)

    training_rows = int(labeled.sum())
    event_days = int(sum(1 for r in rows if r["label_split"] == "event"))
    report = {
        "district": "East Godavari, Andhra Pradesh, India",
        "hazard": "Flood",
        "seed": SEED,
        "alert_threshold": ALERT_THRESHOLD,
        "risk_thresholds": RISK_THRESHOLDS,
        "positive_days": event_days,
        "training_rows": training_rows,
        "buffer_days_excluded": int(sum(1 for r in rows if r["label_split"] == "buffer")),
        "feature_names": FEATURE_NAMES,
        "protocol": {
            "leave_one_event_out": "For each event, train on the other events and all non-event days outside event buffers. Test on the held-out event days. Same-year non-event days give the false-positive rate.",
            "chronological": "Train on 2019-2022 labeled days; test on 2023-2024 labeled days (contains the September 2024 event).",
            "selection": "Choose the model by higher LOEO hit rate, then lower LOEO false-positive rate, then higher chronological hit rate.",
        },
        "models": results,
        "selected_model": selected_name,
        "selected_validation": {
            "loeo_hit_rate": results[selected_name]["leave_one_event_out"]["pooled"]["hit_rate"],
            "loeo_false_positive_rate": results[selected_name]["leave_one_event_out"]["pooled"][
                "false_positive_rate"
            ],
            "loeo_events_detected": f"{results[selected_name]['leave_one_event_out']['events_detected']}/{results[selected_name]['leave_one_event_out']['events_total']}",
            "chronological_hit_rate": results[selected_name]["chronological_2023_2024"]["pooled"][
                "hit_rate"
            ],
            "chronological_false_positive_rate": results[selected_name]["chronological_2023_2024"][
                "pooled"
            ]["false_positive_rate"],
            "chronological_roc_auc": results[selected_name]["chronological_2023_2024"]["pooled"][
                "roc_auc"
            ],
        },
        "caveats": [
            "Only four official East Godavari flood events (20 event days) were available in 2019-2024. Metrics have wide uncertainty.",
            "The 0.5 alert threshold is fixed before validation and is not tuned on test events.",
            "Risk probabilities use balanced class weights during training. They are risk scores for triage, not calibrated long-run flood frequencies.",
            "Rainfall and discharge are grid reanalysis values, not local gauge measurements. GloFAS timing can differ from the Dowlaiswaram gauge by a few days.",
        ],
    }
    VALIDATION_PATH.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    feature_stats = {}
    for index, name in enumerate(FEATURE_NAMES):
        values = X[labeled, index]
        feature_stats[name] = {
            "min": round(float(np.min(values)), 4),
            "p50": round(float(np.percentile(values, 50)), 4),
            "p75": round(float(np.percentile(values, 75)), 4),
            "p90": round(float(np.percentile(values, 90)), 4),
            "p95": round(float(np.percentile(values, 95)), 4),
            "p99": round(float(np.percentile(values, 99)), 4),
            "max": round(float(np.max(values)), 4),
            "mean": round(float(np.mean(values)), 4),
        }

    metadata = {
        "district": "East Godavari, Andhra Pradesh, India",
        "hazard": "Flood",
        "model_name": selected_name,
        "model_display_name": "Regularised logistic regression"
        if selected_name == "logistic_regression"
        else "Random forest",
        "seed": SEED,
        "training_period": "2019-01-01 to 2024-12-31",
        "training_rows": training_rows,
        "positive_days": event_days,
        "buffer_days_excluded": report["buffer_days_excluded"],
        "alert_threshold": ALERT_THRESHOLD,
        "risk_thresholds": RISK_THRESHOLDS,
        "feature_names": FEATURE_NAMES,
        "feature_descriptions": {
            "precipitation_mm": "Rainfall on the prediction day (ERA5 grid, mm)",
            "rain_3d_mm": "Rainfall total over the prediction day and previous 2 days (mm)",
            "rain_7d_mm": "Rainfall total over the prediction day and previous 6 days (mm)",
            "temperature_mean_c": "Mean air temperature on the prediction day (C)",
            "relative_humidity_mean_pct": "Mean relative humidity on the prediction day (%)",
            "soil_moisture_0_7": "Mean soil moisture, 0-7 cm layer (m3/m3)",
            "soil_moisture_7_28": "Mean soil moisture, 7-28 cm layer (m3/m3)",
            "river_discharge_m3s": "Daily GloFAS river discharge at Rajahmundry (m3/s)",
            "river_discharge_change_3d_m3s": "Change in river discharge over the previous 3 days (m3/s)",
        },
        "feature_ranges": feature_stats,
        "training_medians": medians,
        "dataset_file": "data/east_godavari_daily_2019_2024.csv",
        "dataset_sha256": summary["output_dataset_sha256"],
        "weather_point": summary["weather_point"],
        "river_point": summary["river_point"],
        "data_period": summary["data_period"],
        "validation": report["selected_validation"],
        "sources": [
            {
                "id": source["id"],
                "publisher": source["publisher"],
                "title": source["title"],
                "url": source["url"],
            }
            for source in json.loads(
                (ROOT / "risk_engine" / "sources.json").read_text(encoding="utf-8")
            )["sources"]
        ],
        "disclaimer": "Model output is a flood-risk estimate from reanalysis inputs and four documented historical events. It is not an official flood warning.",
    }
    METADATA_PATH.write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")

    print(f"\nSelected model: {selected_name}")
    print("Selected validation:", json.dumps(report["selected_validation"], indent=2))
    print(f"Wrote {MODEL_PATH.relative_to(ROOT)}, {VALIDATION_PATH.relative_to(ROOT)}, {METADATA_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
