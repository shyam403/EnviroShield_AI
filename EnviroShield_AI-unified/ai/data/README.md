# Flood historical dataset (Kakinada District / Godavari Basin, 2016–2025)

No historical dataset is bundled with this repository. The AI model is therefore
**NOT TRAINED** and the application shows `UNAVAILABLE` instead of a probability.

Place an authorised, leakage-free historical dataset at `ai/data/flood_history.csv`.
Do not commit restricted government data to Git.

## Required CSV columns

| Column | Unit | Notes |
| --- | --- | --- |
| `timestamp` | ISO-8601 UTC | One observation per row |
| `station_id` | text | Station identifier |
| `rainfall_intensity_mm_h` | mm/h | Feature |
| `rainfall_24h_mm` | mm | Feature |
| `rainfall_72h_mm` | mm | Feature |
| `river_water_level_m` | m | Feature |
| `water_level_rise_rate_m_h` | m/h | Feature |
| `river_discharge_m3_s` | m3/s | Feature |
| `soil_moisture_pct` | % | Feature |
| `reservoir_level_m` | m | Feature |
| `reservoir_inflow_m3_s` | m3/s | Feature |
| `reservoir_outflow_m3_s` | m3/s | Feature |
| `flood_next_6h` | 0/1 | Flood occurred in the next 6 hours |
| `flood_next_12h` | 0/1 | Flood occurred in the next 12 hours |
| `flood_next_24h` | 0/1 | Flood occurred in the next 24 hours |
| `flood_next_48h` | 0/1 | Flood occurred in the next 48 hours |

Labels must be built from verified flood observations using only information
available **after** the observation time. Features must never include values from
the future. Season and month are derived from `timestamp` inside the pipeline.

## Steps

```bash
python ai/ingest_historical_data.py ai/data/flood_history.csv
python ai/train_flood_model.py --input ai/data/flood_history.processed.csv
```

If the dataset or Python packages are missing, the trainer writes a metadata file
with `model_status: "not_trained"` and the backend keeps returning `UNAVAILABLE`.
Never rename a synthetic smoke-test model as a real validated model.
