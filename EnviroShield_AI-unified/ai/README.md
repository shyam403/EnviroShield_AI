# EnviroShield AI flood prediction pipeline

Region: **Kakinada District and Godavari Basin**. Historical period target: **2016–2025**.
Horizons: **6, 12, 24 and 48 hours**.

## Current status: NOT TRAINED

No historical dataset is present in the repository, so `ai/model/model_metadata.json`
has `model_status: "not_trained"`. The backend returns
`warning_status: "UNAVAILABLE"` and `flood_probability_pct: null` for all four
horizons. The frontend shows "AI model not trained" instead of a percentage.
No random number and no threshold formula is labelled as AI.

## Files

- `ingest_historical_data.py` — validates the CSV schema, units, timestamps and labels.
- `train_flood_model.py` — evaluates Random Forest and XGBoost per horizon with a
  chronological 70/15/15 train/validation/test split, calibrates the better model
  on the validation split (sigmoid), then evaluates once on the later test split.
- `predict.py` — called by the backend only when a real trained model exists.
- `model/model_metadata.json` — model status, calibration and validation metrics.
- `data/README.md` — required CSV columns and label rules.

## Install and train

```bash
pip install -r ai/requirements.txt
python ai/ingest_historical_data.py ai/data/flood_history.csv
python ai/train_flood_model.py --input ai/data/flood_history.processed.csv
```

`--synthetic-smoke-test` checks the pipeline with synthetic data. It writes
`model_status: "synthetic_test"` and the backend deliberately treats it as
not trained. Do not report synthetic metrics as real flood accuracy.

## Honesty rules

- Never invent a dataset or fill missing readings.
- Features use only values available at the observation time.
- Labels must come from verified flood observations in the future window.
- The test split is never used to fit or calibrate the model.
- Report validation metrics only when training used real authorised data.
