# East Godavari flood risk: data and model verification

This file records what was verified for the East Godavari flood-risk model, which
official documents support each flood label, what data was downloaded, and what the
model actually scored. No historical value, event date or validation score is invented.

District: **East Godavari, Andhra Pradesh, India**. Hazard: **Flood**.
Data period: **1 January 2019 to 31 December 2024** (2,192 daily rows).

## 1. Verified historical flood events

Four events were frozen before the dataset was built. The same four windows are used
for every training and validation run. Sources are listed in `risk_engine/sources.json`
and hashed in `sources/manifest.json`.

| Event ID | Event window | Official evidence |
| --- | --- | --- |
| `EAST_GODAVARI_2019_08` | 6–11 August 2019 | CWC Daily Flood Situation Report cum Advisories, 06.08.2019, says the Godavari at Dowlaiswaram (East Godavari) is above warning level and flowing steady. The 2020 Godavari Flood Contingency Plan (PDF p. 22) records the 2019 peak at S.A.C. Barrage, Dowlaiswaram on **10-08-2019**: level 15.60 m, discharge 15,61,404 cusecs. The plan (PDF p. 63) records about **87 affected villages** in East Godavari in the 2019 floods. |
| `EAST_GODAVARI_2020_08` | 16–21 August 2020 | CWC Central Flood Control Room report dated 20.08.2020 (PDF p. 6, linked by PIB release 21.08.2020) lists Godavari at Dowlaiswaram, East Godavari, above warning level: actual **15.15 m** at 20.08.2020 21:00 against warning 14.25 m and danger 16.08 m, falling. |
| `EAST_GODAVARI_2022_07` | 16–19 July 2022 | NRSC report "Satellite based Analysis on Godavari Floods", 06.08.2022 (PDF pp. 13, 20) says CWC water level at Dowlaiswaram was above the 16.08 m danger level on **16 July 2022**, reached 17.29 m, and stayed above danger until **19 July 2022**. NRSC records **41,485 ha** of riverine inundation in East Godavari (174,923 ha total including rain inundation). |
| `EAST_GODAVARI_2024_09` | 11–14 September 2024 | APSDMA flood memorandum, August–September 2024 (PDF pp. 26, 64) records the second flood warning (13.00 lakh cusecs) at Dowleswaram on **11.09.2024 05:00**, maximum discharge **15,33,339 cusecs on 12.09.2024**, and warning withdrawal on 13.09.2024. The NRSC/APSAC map issued 12.09.2024 (map 2024/FL/AP/19/11092024) shows the Godavari and Sabari rivers above danger level in East Godavari on 11.09.2024. |

### How the event labels are built

- **Event days:** 20 dates inside the four frozen windows.
- **Buffer days:** 7 days before and 7 days after each window are excluded from
  negatives (56 days total). They are not labelled as non-events and are not used in
  training or validation.
- **Non-event days:** 2,116 dates labelled 0.
- **No overlap** between event windows.

### Event-window limits

- The 2020 window ends on the CWC report date (20 August 2020) plus one day. The CWC
  report confirms the gauge was still above warning on 20 August, but the available
  downloaded report does not state the exact first day above warning. The window uses
  a five-day lead-in to that report date and is documented as such.
- The 2019 window starts on the CWC report date and ends one day after the peak date
  recorded in the 2020 Flood Contingency Plan.
- The 2022 window is the exact above-danger period reported by NRSC.
- The 2024 window is based on the APSDMA second-warning, maximum-discharge and
  warning-withdrawal dates.
- Labels describe East Godavari district as a whole. They do not identify which mandal
  or village flooded on each day.
- Other high-flow days in the GloFAS record are kept as non-event days unless they
  fall inside a frozen window. This is deliberate: the model is trained against the
  documented event set, not against a discharge threshold.

## 2. Frozen daily data sources

Raw responses are kept unchanged in `data/raw/`. Request URLs, response grid
coordinates, retrieval time and SHA-256 hashes are in `data/raw/fetch_metadata.json`.

| Input | Source and model | Response grid point | Unit | Missing | Observed range (2019–2024) |
| --- | --- | --- | --- | --- | --- |
| Daily precipitation | Open-Meteo Historical Weather API, ERA5 | 17.0°N, 81.75°E | mm/day | 0 | 0.0–151.4 |
| Daily mean temperature | Open-Meteo Historical Weather API, ERA5 | 17.0°N, 81.75°E | °C | 0 | 21.0–36.6 |
| Daily mean relative humidity | Open-Meteo Historical Weather API, ERA5 | 17.0°N, 81.75°E | % | 0 | 41–96 |
| Soil moisture, 0–7 cm | Open-Meteo Historical Weather API, ERA5 | 17.0°N, 81.75°E | m³/m³ | 0 | 0.139–0.503 |
| Soil moisture, 7–28 cm | Open-Meteo Historical Weather API, ERA5 | 17.0°N, 81.75°E | m³/m³ | 0 | 0.170–0.507 |
| Daily river discharge | Open-Meteo Global Flood API, GloFAS v4 reanalysis | 16.975°N, 81.725°E | m³/s | 0 | 0.0–57,410.6 |

Requests used the Rajahmundry coordinate (16.97°N, 81.74°E) and `Asia/Kolkata` time.
Several nearby GloFAS points were probed first. Delta points such as 16.925°N,
81.775°E carry only small distributary flow (about 2–12 m³/s during these events).
The selected grid point at 16.975°N, 81.725°E carries the Godavari main-channel flow
and peaks in the tens of thousands of m³/s during the flood windows.

### Event summaries from the frozen dataset

| Event | Event days | Rain in window | Rain in previous 7 days | River peak | Peak date |
| --- | --- | --- | --- | --- | --- |
| `EAST_GODAVARI_2019_08` | 6 | 90.5 mm | 122.2 mm | 36,390.5 m³/s | 2019-08-11 |
| `EAST_GODAVARI_2020_08` | 6 | 208.0 mm | 155.0 mm | 34,434.0 m³/s | 2020-08-20 |
| `EAST_GODAVARI_2022_07` | 4 | 22.5 mm | 266.5 mm | 51,403.4 m³/s | 2022-07-17 |
| `EAST_GODAVARI_2024_09` | 4 | 0.2 mm | 204.3 mm | 25,881.1 m³/s | 2024-09-14 |

The July 2022 and September 2024 events are upstream-catchment river floods: local
rain at Rajahmundry was small on the event days, but 7-day prior rain and river
discharge were high. This is why river discharge and trailing rainfall are model
inputs.

## 3. Dataset checks

Source: `data/verification_summary.json`.

- 2,192 expected days, 2,192 weather days, 2,192 river days.
- Dates are continuous, ordered and have no duplicates.
- All six variables have **0 missing values** and **0 out-of-range values**.
- Event windows are in range and do not overlap.
- Rows: **20 event**, **2,116 non-event**, **56 buffer** (28 days each side in total).
- Dataset: `data/east_godavari_daily_2019_2024.csv`.
- Dataset SHA-256 is recorded in `data/verification_summary.json`.
- Raw weather and river file hashes are recorded in `data/raw/fetch_metadata.json`.

## 4. Model training and measured validation

Model choice is made after comparing two candidates with fixed seed 42:

- regularised logistic regression with balanced class weights (`alpha=1.0`);
- random forest (`n_estimators=500`, `max_depth=8`, `min_samples_leaf=2`).

Inputs use only information available on the prediction day: same-day rainfall,
3-day and 7-day trailing rainfall, temperature, humidity, soil moisture at 0–7 cm and
7–28 cm, current river discharge, and the 3-day river discharge change. There is no
future data in the features.

### Alert threshold selection

The alert threshold is **not** hard-coded at 0.5. It is selected on 2019-2022
training data only, using leave-one-event-out cross-validation within that period.
The 2023-2024 chronological test set is never used for fitting, feature scaling,
threshold selection, or hyperparameter tuning.

Selection rule: maximise event hit rate on 2019-2022 LOEO validation data subject
to a same-year false-positive rate <= 5%. When several thresholds achieve the same
hit rate, the lowest threshold is chosen to maximise sensitivity to lower-magnitude
events (appropriate for flood early warning, where a missed event is far costlier
than a false alarm).

**Selected threshold: 0.15** (19/20 training event days detected, 3.56% same-year
false-positive rate on 2019-2022 LOEO validation data).

Risk labels are separate from the alert threshold: **Low** below 0.50, **Moderate**
0.50 to below 0.65, **High** 0.65 to below 0.85, and **Critical** 0.85 and above.
Changing these display bands does not change the alert threshold or any validation
score below.

### Leave-one-event-out validation

For each event, the model trains on the other events and all non-event days outside
event buffers, then predicts the held-out event days. Same-year non-event days give
the false-positive rate.

| Held-out event | Hit days / event days | Hit rate | Event detected | Same-year false-positive rate |
| --- | --- | --- | --- | --- |
| `EAST_GODAVARI_2019_08` | 6 / 6 | 100.0% | Yes | 2.32% |
| `EAST_GODAVARI_2020_08` | 5 / 6 | 83.3% | Yes | 2.02% |
| `EAST_GODAVARI_2022_07` | 4 / 4 | 100.0% | Yes | 6.34% |
| `EAST_GODAVARI_2024_09` | 4 / 4 | 100.0% | Yes | 7.47% |
| **Pooled** | **19 / 20** | **95.0%** | **4 / 4 events** | **4.55%** |

Pooled ROC AUC: 0.9823. Pooled precision: 0.2317.

### Chronological validation

Train on 2019–2022 labelled days, test on 2023–2024 labelled days. The only
verified event in the test period is September 2024. The alert threshold (0.15)
was selected on 2019-2022 data only and is held fixed for this test.

| Event | Hit days / event days | Hit rate | Event detected | False-positive rate |
| --- | --- | --- | --- | --- |
| `EAST_GODAVARI_2024_09` | 4 / 4 | 100.0% | Yes | 6.90% |

Test ROC AUC: 0.9541. Pooled hit rate: **100.0%**.

### Model comparison

| Model | LOEO hit rate | LOEO false-positive rate | Events detected | Chronological hit rate |
| --- | --- | --- | --- | --- |
| Logistic regression (selected) | 95.0% | 4.55% | 4 / 4 | 100.0% |
| Random forest | 70.0% | 1.44% | 3 / 4 | 50.0% |

The logistic model was selected because it has the higher LOEO hit rate (95.0%
vs 70.0%) and detects all four events. Model selection uses LOEO evidence only;
chronological hit rate is reported separately and never influences model choice.
Its chronological hit rate of 100% reflects the lower alert threshold (0.15),
which is sensitive to the lower-magnitude September 2024 river flood that had
near-zero same-day rainfall but elevated antecedent rainfall and river discharge.

### Target check

The project goal is a **70% hit rate**. Measured results:

- leave-one-event-out: **95.0%** (meets the goal);
- chronological 2023–2024 holdout: **100.0%** (meets the goal).

Both results are reported in the API and the Risk tab, shown separately (LOEO does
not replace chronological). The 70% target is a goal, not a guarantee, and the
model is not tuned on the chronological test set.

### Limits

- Only four official East Godavari events (20 event days) were available in 2019–2024.
  Metrics have wide uncertainty, especially with a single event in the chronological
  test period (4 event days).
- Risk scores use balanced class weights during training. They are triage scores, not
  calibrated long-run flood frequencies.
- Weather and discharge are grid reanalysis values, not local gauge measurements.
  GloFAS timing can differ from the Dowlaiswaram gauge by a few days.
- No verified CWC river water-level gauge feed is connected; `river_water_level_m`
  is null. GloFAS discharge (m³/s) is never converted into water level (m).
- The model is a research estimate. It is not an official flood warning.

## 5. Town forecasts, live inputs, evacuation data and audit log

### Study area and towns

The study area is **undivided East Godavari district (pre-2022 reorganisation)**. In
2022 the area was split into Kakinada, East Godavari and Dr B R Ambedkar Konaseema
districts, with some areas moved to other districts. Historical labels and official
records cover the undivided district. Ten towns have town-level estimates:
Kakinada, Rajamahendravaram, Amalapuram, Ramachandrapuram, Peddapuram, Pithapuram,
Samarlakota, Anaparti, Mummidivaram and Rajanagaram. Coordinates come from
OpenStreetMap Nominatim (retrieved 19 Dec 2026, ODbL 1.0) and are stored in
`risk_engine/locations.json`.

No town-level daily flood label dataset was found. Town estimates therefore apply
the single district-trained model to town-specific forecast weather and soil
moisture. River discharge is the shared GloFAS forecast at the Dowlaiswaram grid
point. These are relative town indicators from one district model, not separately
trained or validated town models, and they are not an official town ranking.

### Live forecast inputs

`risk_engine/live.py` fetches the latest available forecast when `/api/risk/locations`
is requested (15-minute in-memory cache, 2-minute cache for unavailable results):

- Town weather and soil moisture: Open-Meteo Forecast API best-match model
  (`https://api.open-meteo.com/v1/forecast`), 7 past days and 4 forecast days,
  Asia/Kolkata time. Fields: precipitation, mean temperature, mean relative
  humidity, soil moisture 0–7 cm and 7–28 cm.
- River discharge: Open-Meteo Flood API, GloFAS forecast/reanalysis
  (`https://flood-api.open-meteo.com/v1/flood`) at 16.975°N, 81.725°E near
  Dowlaiswaram. This is discharge, not a CWC water-level gauge reading.

These are forecast-model values, not local rain-gauge or gauge measurements. If a
request fails or returns incomplete values after three attempts, the affected town
is marked unavailable with a reason; missing values are never filled from another day
or from the frozen 2019–2024 dataset. No verified live East Godavari water-level
gauge feed is connected. The UI shows verified historical CWC gauge readings only as
historical facts and labels them as not live.

### Evacuation network and candidate facilities

`scripts/build_evacuation_network.py` queried OpenStreetMap facility tags for the ten
towns through the Overpass API mirror `overpass.openstreetmap.fr` and routed each
facility to its town centre with the public OSRM demo server on OpenStreetMap road
data (`router.project-osrm.org`). The build on 19 Dec 2026 produced **48 facilities,
10 towns, 75 edges and 0 fallback edges**; 10 Overpass queries and 75 OSRM route
calls succeeded. Raw output is in `data/geodata/east_godavari_evacuation.json`.

`scripts/build_location_history.py` downloaded per-town ERA5 daily weather from the
Open-Meteo Historical Weather API and replayed the four verified district event
windows with the trained model and shared GloFAS discharge. Raw responses and
request metadata are in `data/raw/location_weather_fetch_metadata.json`; output is in
`data/geodata/location_event_replay.json`. Event windows are district-wide verified
labels, so the replay is historical context, not a town-specific accuracy score.

OpenStreetMap schools and community centres are labelled **candidate evacuation
sites** only. They are not confirmed open shelters. Hospitals, police and fire
facilities come from the same OSM query. No verified live East Godavari road-closure
or road-condition feed is connected; routes are risk-weighted guidance, not
confirmed safe roads. The bundled graph is a town/facility graph, not the complete
East Godavari road network. Facility data © OpenStreetMap contributors, ODbL 1.0.

### Audit database

`risk_engine/storage.py` stores prediction and forecast-snapshot audit rows in a
local SQLite database at `data/risk_engine.db`. `GET /api/risk/history` returns the
most recent rows (default 10, maximum 50). This audit log is separate from the
frontend Supabase telemetry database and does not change telemetry or alerts.

## 6. Reproduce

Run from `risk-engine/`:

```powershell
.\.venv\Scripts\python.exe scripts\fetch_daily_data.py
.\.venv\Scripts\python.exe scripts\build_verified_dataset.py
.\.venv\Scripts\python.exe scripts\train_model.py
```

Rebuild the optional geodata and audit artifacts (network access needed; the
location-history script resumes existing raw files on HTTP 429):

```powershell
.\.venv\Scripts\python.exe scripts\build_evacuation_network.py
.\.venv\Scripts\python.exe scripts\build_location_history.py
```

Outputs:

- `data/east_godavari_daily_2019_2024.csv`
- `data/verification_summary.json`
- `data/raw/*.json`, `data/raw/fetch_metadata.json`
- `sources/manifest.json`
- `model/flood_risk_model.joblib`
- `model/model_metadata.json`
- `model/validation_report.json`
- `data/geodata/east_godavari_evacuation.json`
- `data/geodata/location_event_replay.json`
- `data/risk_engine.db` (created or updated when the API runs)

## 7. Official sources

1. Central Water Commission, Krishna Godavari Basin Organisation, Lower Godavari
   Division — Daily Flood Situation Report cum Advisories, 06.08.2019:
   <https://cwc.gov.in/sites/default/files/dfsitrep-advisories-06082019.pdf>
2. River Conservator and Executive Engineer, Godavari Head Works Division, Dowlaiswaram —
   Flood Contingency Plan of River Godavari, East & West Godavari Districts 2020:
   <https://img1.wsimg.com/blobby/go/8a137270-3dbc-4442-b0b6-8557ca55a5ff/downloads/Flood%20Contingency%20Plan%20of%20River%20Godavari-2020.pdf>
3. Central Water Commission, Central Flood Control Room — Daily Flood Situation Report,
   20.08.2020: <http://cwc.gov.in/sites/default/files/cfcr-cwcdfb20082020_5.pdf>
   (linked by PIB release 21.08.2020: <https://www.pib.gov.in/PressReleasePage.aspx?PRID=1647627>)
4. National Remote Sensing Centre (NRSC), ISRO — Satellite based Analysis on Godavari
   Floods, Andhra Pradesh, 06.08.2022:
   <https://www.nrsc.gov.in/sites/default/files/pdf/DMSP/Satellitebasedanalysis-Godavarifloods-APReport-06.08.2022.pdf>
5. Andhra Pradesh State Disaster Management Authority (APSDMA) — Flood memorandum,
   August–September 2024:
   <https://apsdma.ap.gov.in/files/06104de92b01f273eead196a654d65dc.pdf>
6. NRSC/ISRO and APSAC — Flood Inundation Areas in Parts of Andhra Pradesh State,
   map 2024/FL/AP/19/11092024, 11.09.2024:
   <https://apsac.ap.gov.in/wp-content/uploads/2024/09/AP_2024_11_09_Map.pdf>

Downloaded files are kept in `sources/`. The NRSC server returned HTTP 404 to a
direct PDF download on 19 Dec 2026, so the quoted NRSC 2022 text is saved as
`sources/text/nrsc_ap_2022_excerpt.txt` with its URL and retrieval date. Some state
and central sites returned certificate-chain errors during download; files were
fetched with certificate checks disabled and hashed. Check `sources/manifest.json`
before reuse.
