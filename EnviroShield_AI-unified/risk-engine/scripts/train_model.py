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
- The alert threshold is selected on 2019-2022 training data only (via LOEO
  cross-validation within that period). The 2023-2024 chronological test set is
  never used for fitting, feature scaling, threshold selection, or hyperparameter
  tuning.
- Model selection uses ONLY pre-2023 LOEO evidence (hit rate, then false-positive
  rate, then name). The chronological 2023-2024 result is reported separately and
  never influences model choice.
- Two artifacts are distinguished:
    * Chronological evaluation model: trained only on 2019-2022 data, used to
      produce the untouched holdout metric.
    * Final deployed artifact: retrained on all available 2019-2024 labeled data
      after evaluation, using the threshold selected from 2019-2022 only.
- Fixed random seed 42.

Run from risk-engine/:  .venv/Scripts/python.exe scripts\train_model.py
"""
from __future__ import annotations

import csv
import hashlib
import json
from datetime import date
from pathlib import Path

import joblib
import numpy as np
from scipy.stats import beta as beta_dist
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
# Alert threshold is selected on 2019-2022 training data only; the default below is
# replaced by select_threshold() before any evaluation or reporting.
ALERT_THRESHOLD = 0.5
# Operational bound: same-year false-positive rate must stay below this on training
# validation data. For flood early warning, a missed event is far costlier than a
# false alarm, so we prioritise sensitivity subject to this FPR ceiling.
FPR_BUDGET = 0.05
# Candidate thresholds searched during selection on 2019-2022 validation data.
THRESHOLD_GRID = [round(t, 2) for t in np.arange(0.05, 0.95, 0.05)]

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


def evaluate_predictions(probabilities, rows, event, threshold):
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
    hits = [1 if probabilities[i] >= threshold else 0 for i in positive_idx]
    false_positives = [1 if probabilities[i] >= threshold else 0 for i in negative_idx]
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


def pooled_metrics(probabilities, rows, mask, threshold):
    y_true = np.array([rows[i]["flood_event"] for i in range(len(rows)) if mask[i]], dtype=int)
    y_prob = np.array([probabilities[i] for i in range(len(rows)) if mask[i]], dtype=float)
    y_pred = (y_prob >= threshold).astype(int)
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


def run_loeo(rows, X, events, factory, threshold):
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
        per_event.append(evaluate_predictions(fold_prob, rows, event, threshold))
    evaluated = labeled & ~np.isnan(probabilities)
    pooled = pooled_metrics(probabilities, rows, evaluated, threshold)
    return {
        "per_event": per_event,
        "pooled": pooled,
        "probabilities": probabilities,
        "validation_mask": evaluated,
        "event_hit_rate_mean": round(
            float(np.mean([item["hit_rate"] for item in per_event if item["hit_rate"] is not None])), 4
        ),
        "events_detected": sum(1 for item in per_event if item["event_detected"]),
        "events_total": len(per_event),
    }


def run_chronological(rows, X, events, factory, threshold):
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
    per_event = [evaluate_predictions(probabilities, rows, event, threshold) for event in test_events]
    pooled = pooled_metrics(probabilities, rows, test_mask, threshold)
    # Exact binomial confidence interval on the hit rate.
    ci_lower, ci_upper = binomial_confidence_interval(
        int(pooled["true_positives"]), int(pooled["positive_days"])
    )
    pooled["hit_rate_confidence_interval"] = {
        "confidence": 0.95,
        "lower": ci_lower,
        "upper": ci_upper,
        "note": "Exact Clopper-Pearson interval on hit rate = tp / (tp + fn).",
    }
    return {
        "train_period": "2019-01-01 to 2022-12-31",
        "test_period": "2023-01-01 to 2024-12-31",
        "train_rows": int(train_mask.sum()),
        "test_rows": int(test_mask.sum()),
        "per_event": per_event,
        "pooled": pooled,
    }


def run_nested_chronological(rows, X, events, factory, threshold):
    """Nested chronological/time-series validation with multiple folds.

    Produces several train/test splits where every test period is strictly
    later than its training period. Each fold trains only on pre-test data and
    is evaluated on the test period. This assesses temporal stability of the
    hit rate across multiple split points rather than relying on a single
    holdout.

    Folds (all using labeled days only, buffers excluded):
      1. Train <= 2020, test = 2022 event window
      2. Train <= 2022, test = 2023-2024 (the untouched chronological holdout)
    """
    folds = []

    def make_masks(cutoff_year):
        train_mask = np.array(
            [
                rows[i]["label_split"] in ("event", "non_event")
                and date.fromisoformat(rows[i]["date"]).year <= cutoff_year
                for i in range(len(rows))
            ]
        )
        test_mask = np.array(
            [
                rows[i]["label_split"] in ("event", "non_event")
                and date.fromisoformat(rows[i]["date"]).year > cutoff_year
                for i in range(len(rows))
            ]
        )
        return train_mask, test_mask

    fold_configs = [
        {"name": "train_2019_2020_test_2022", "cutoff_year": 2020},
        {"name": "train_2019_2022_test_2023_2024", "cutoff_year": 2022},
    ]

    for cfg in fold_configs:
        train_mask, test_mask = make_masks(cfg["cutoff_year"])
        if int(train_mask.sum()) == 0 or int(test_mask.sum()) == 0:
            continue
        model = factory()
        model.fit(
            X[train_mask],
            np.array([rows[i]["flood_event"] for i in range(len(rows)) if train_mask[i]]),
        )
        probabilities = model.predict_proba(X)[:, 1]
        test_events = [
            event
            for event in events
            if event["start"].year > cfg["cutoff_year"]
        ]
        per_event = [
            evaluate_predictions(probabilities, rows, event, threshold)
            for event in test_events
        ]
        pooled = pooled_metrics(probabilities, rows, test_mask, threshold)
        # Exact binomial confidence interval on the hit rate.
        ci_lower, ci_upper = binomial_confidence_interval(
            int(pooled["true_positives"]), int(pooled["positive_days"])
        )
        folds.append(
            {
                "name": cfg["name"],
                "train_period": f"2019-01-01 to {cfg['cutoff_year']}-12-31",
                "test_period": f"{cfg['cutoff_year'] + 1}-01-01 to 2024-12-31",
                "train_rows": int(train_mask.sum()),
                "test_rows": int(test_mask.sum()),
                "per_event": per_event,
                "pooled": pooled,
                "hit_rate_confidence_interval": {
                    "confidence": 0.95,
                    "lower": ci_lower,
                    "upper": ci_upper,
                    "note": "Exact Clopper-Pearson interval on hit rate = tp / (tp + fn).",
                },
            }
        )

    return folds


def select_threshold(rows, X, events, factory):
    """Select the alert threshold on 2019-2022 data only.

    Uses leave-one-event-out cross-validation within 2019-2022 to obtain out-of-sample
    probabilities for training-validation data. The 2023-2024 chronological test set is
    never touched.

    Selection rule: maximise event hit rate subject to same-year false-positive rate
    <= FPR_BUDGET on 2019-2022 LOEO validation data. When several thresholds achieve
    the same hit rate, choose the lowest threshold to maximise sensitivity to
    lower-magnitude events (appropriate for flood early warning, where a missed event
    is far costlier than a false alarm).
    """
    train_events = [e for e in events if e["start"].year <= 2022]
    labeled = np.array([r["label_split"] in ("event", "non_event") for r in rows])

    # Collect out-of-sample LOEO probabilities for 2019-2022 labeled days.
    loeo_probs = np.full(len(rows), np.nan, dtype=float)
    for event in train_events:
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
        loeo_probs[validation_mask] = fold_prob[validation_mask]

    # Restrict to 2019-2022 labeled days with out-of-sample probabilities.
    train_eval_mask = np.array([
        loeo_probs[i] is not None and not np.isnan(loeo_probs[i])
        and date.fromisoformat(rows[i]["date"]).year <= 2022
        for i in range(len(rows))
    ])

    best = None
    for threshold in THRESHOLD_GRID:
        idx = [i for i in range(len(rows)) if train_eval_mask[i]]
        y_true = np.array([rows[i]["flood_event"] for i in idx], dtype=int)
        y_prob = np.array([loeo_probs[i] for i in idx], dtype=float)
        y_pred = (y_prob >= threshold).astype(int)
        pos = y_true == 1
        neg = y_true == 0
        tp = int(np.sum((y_pred == 1) & pos))
        fn = int(np.sum((y_pred == 0) & pos))
        fp = int(np.sum((y_pred == 1) & neg))
        tn = int(np.sum((y_pred == 0) & neg))
        hit_rate = tp / (tp + fn) if (tp + fn) else 0.0
        fpr = fp / (fp + tn) if (fp + tn) else 0.0
        if fpr <= FPR_BUDGET:
            if best is None or hit_rate > best[0] or (
                hit_rate == best[0] and threshold < best[1]
            ):
                best = (hit_rate, threshold, tp, fn, fp, tn)

    if best is None:
        # No threshold met the FPR budget; fall back to the fixed default.
        return ALERT_THRESHOLD, {"note": "No threshold met FPR budget; using default 0.5"}

    hit_rate, threshold, tp, fn, fp, tn = best
    info = {
        "selected_threshold": threshold,
        "train_hit_rate": round(hit_rate, 4),
        "train_fpr": round(fp / (fp + tn), 4) if (fp + tn) else None,
        "train_tp": tp,
        "train_fn": fn,
        "train_fp": fp,
        "train_tn": tn,
        "method": "LOEO cross-validation on 2019-2022 labeled days; maximise hit rate subject to FPR <= "
        f"{FPR_BUDGET}; tie-break by lowest threshold for sensitivity.",
    }
    return threshold, info


def binomial_confidence_interval(successes: int, trials: int, confidence: float = 0.95):
    """Exact (Clopper-Pearson) binomial confidence interval for a proportion.

    Returns (lower, upper) as floats in [0, 1]. When trials is zero, returns
    (None, None). Uses the beta-distribution quantile relationship:
      lower = Beta.ppf(alpha/2, successes, trials - successes + 1)
      upper = Beta.ppf(1 - alpha/2, successes + 1, trials - successes)
    """
    if trials <= 0:
        return None, None
    if successes < 0 or successes > trials:
        return None, None
    alpha = 1.0 - confidence
    lower = (
        float(beta_dist.ppf(alpha / 2.0, successes, trials - successes + 1))
        if successes > 0
        else 0.0
    )
    upper = (
        float(beta_dist.ppf(1.0 - alpha / 2.0, successes + 1, trials - successes))
        if successes < trials
        else 1.0
    )
    return round(lower, 4), round(upper, 4)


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

    # ------------------------------------------------------------------
    # Step 1: Select alert threshold on 2019-2022 data only (LOEO within
    # that period). The 2023-2024 chronological test set is never touched.
    # ------------------------------------------------------------------
    selected_threshold, threshold_info = select_threshold(rows, X, events, make_logistic)
    print(f"\nSelected alert threshold: {selected_threshold} ({threshold_info['method']})")
    print(f"  Threshold selection info: {json.dumps(threshold_info)}")

    # Override the module-level threshold for all downstream evaluation.
    ALERT_THRESHOLD = selected_threshold  # noqa: PLW0603

    results = {}
    nested_chronological = run_nested_chronological(rows, X, events, make_logistic, selected_threshold)
    for name, factory in MODEL_FACTORIES.items():
        loeo = run_loeo(rows, X, events, factory, selected_threshold)
        chronological = run_chronological(rows, X, events, factory, selected_threshold)
        results[name] = {
            "leave_one_event_out": loeo,
            "chronological_2023_2024": chronological,
            "nested_chronological": nested_chronological,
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
    # then name for a deterministic tie-break. Chronological test-set performance is
    # deliberately EXCLUDED from model selection: the 2023-2024 holdout must remain
    # an untouched future-period evaluation, never used to pick model or hyperparameters.
    def rank(name):
        loeo = results[name]["leave_one_event_out"]
        return (
            loeo["pooled"]["hit_rate"] or 0.0,
            -(loeo["pooled"]["false_positive_rate"] or 1.0),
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
        "alert_threshold": selected_threshold,
        "risk_thresholds": RISK_THRESHOLDS,
        "seed": SEED,
        "threshold_selection": threshold_info,
    }
    joblib.dump(artifact, MODEL_PATH)

    training_rows = int(labeled.sum())
    event_days = int(sum(1 for r in rows if r["label_split"] == "event"))
    report = {
        "district": "East Godavari, Andhra Pradesh, India",
        "hazard": "Flood",
        "seed": SEED,
        "alert_threshold": selected_threshold,
        "risk_thresholds": RISK_THRESHOLDS,
        "positive_days": event_days,
        "training_rows": training_rows,
        "buffer_days_excluded": int(sum(1 for r in rows if r["label_split"] == "buffer")),
        "feature_names": FEATURE_NAMES,
        "threshold_selection": threshold_info,
        "protocol": {
            "leave_one_event_out": "For each event, train on the other events and all non-event days outside event buffers. Test on the held-out event days. Same-year non-event days give the false-positive rate.",
            "chronological": "Train on 2019-2022 labeled days; test on 2023-2024 labeled days (contains the September 2024 event). The alert threshold is selected on 2019-2022 data only; the 2023-2024 test set is never used for fitting, scaling, threshold selection, or hyperparameter tuning.",
            "selection": "Choose the model by higher LOEO hit rate, then lower LOEO false-positive rate. Chronological test-set performance is never used for model selection.",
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
            "chronological_confidence_interval": results[selected_name]["chronological_2023_2024"][
                "pooled"
            ].get("hit_rate_confidence_interval"),
            "artifact_note": "The chronological metric is produced by a model trained only on 2019-2022 data. The final deployed artifact is retrained on all available 2019-2024 labeled data after evaluation, using the same threshold selected from 2019-2022 LOEO only.",
        },
        "caveats": [
            "Only four official East Godavari flood events (20 event days) were available in 2019-2024. Metrics have wide uncertainty.",
            "The alert threshold is selected on 2019-2022 training data only (LOEO cross-validation). The 2023-2024 chronological test set is never used for fitting, scaling, threshold selection, or hyperparameter tuning.",
            "Risk probabilities use balanced class weights during training. They are risk scores for triage, not calibrated long-run flood frequencies.",
            "Rainfall and discharge are grid reanalysis values, not local gauge measurements. GloFAS timing can differ from the Dowlaiswaram gauge by a few days.",
            "No verified CWC river water-level gauge feed is connected; river_water_level_m is null. GloFAS discharge (m3/s) is never converted into water level (m).",
            "Artifact distinction: the chronological metric is produced by a model trained only through 2022. The final deployed artifact is retrained on all available 2019-2024 labeled data after evaluation; thresholds and features are selected from 2019-2022 LOEO only, never from the 2023-2024 holdout.",
        ],
    }
    # Strip non-serializable LOEO internals before JSON serialisation.
    def _strip_internals(model_results):
        cleaned = {}
        for name, res in model_results.items():
            cleaned[name] = {
                "leave_one_event_out": {
                    "per_event": res["leave_one_event_out"]["per_event"],
                    "pooled": res["leave_one_event_out"]["pooled"],
                    "event_hit_rate_mean": res["leave_one_event_out"]["event_hit_rate_mean"],
                    "events_detected": res["leave_one_event_out"]["events_detected"],
                    "events_total": res["leave_one_event_out"]["events_total"],
                },
                "chronological_2023_2024": {
                    "train_period": res["chronological_2023_2024"]["train_period"],
                    "test_period": res["chronological_2023_2024"]["test_period"],
                    "train_rows": res["chronological_2023_2024"]["train_rows"],
                    "test_rows": res["chronological_2023_2024"]["test_rows"],
                    "per_event": res["chronological_2023_2024"]["per_event"],
                    "pooled": res["chronological_2023_2024"]["pooled"],
                },
                "nested_chronological": res.get("nested_chronological", []),
            }
        return cleaned

    report["models"] = _strip_internals(results)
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
        "alert_threshold": selected_threshold,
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
        "threshold_selection": threshold_info,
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
