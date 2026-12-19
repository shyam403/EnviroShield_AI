/**
 * Flood prediction service.
 *
 * Honesty rules:
 *  - A probability is returned ONLY when a real trained model artifact exists
 *    and its metadata says model_status = "trained" and validation was not a
 *    synthetic smoke test.
 *  - When no historical dataset/model exists, every horizon returns
 *    flood_probability_pct = null with warning_status = "UNAVAILABLE".
 *    No random number or threshold formula is ever labelled as AI.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const HORIZONS = [6, 12, 24, 48];
const MODEL_DIR = process.env.FLOOD_MODEL_DIR
  ? path.resolve(process.env.FLOOD_MODEL_DIR)
  : path.resolve(__dirname, '..', 'ai', 'model');
const METADATA_PATH = path.join(MODEL_DIR, 'model_metadata.json');
const PREDICT_SCRIPT = path.resolve(__dirname, '..', 'ai', 'predict.py');
const PYTHON_BIN = process.env.PYTHON_BIN || 'python';

function readMetadata() {
  try {
    if (!fs.existsSync(METADATA_PATH)) return null;
    return JSON.parse(fs.readFileSync(METADATA_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function modelInfo() {
  const metadata = readMetadata();
  const trained =
    Boolean(metadata) &&
    metadata.model_status === 'trained' &&
    metadata.validation?.synthetic_smoke_only !== true;
  return {
    metadata,
    trained,
    info: {
      name: trained ? metadata.selected_model || 'flood-model' : 'none',
      version: trained ? metadata.model_version || null : null,
      status: trained ? 'trained' : 'not_trained',
      trained,
      region: 'Kakinada District / Godavari Basin',
      historical_period: '2016-2025',
      calibrated: trained ? Boolean(metadata.calibration?.calibrated) : false,
      calibration_method: trained ? metadata.calibration?.method || null : null,
      validation: trained ? metadata.validation || null : null,
      reason: trained
        ? null
        : (metadata && metadata.reason) ||
          'No trained model artifact found. The training pipeline needs a historical dataset.',
    },
  };
}

function unavailablePredictions(stationId, referenceTime, info) {
  return HORIZONS.map((horizon) => ({
    station_id: stationId,
    horizon_hours: horizon,
    flood_probability_pct: null,
    risk_category: null,
    warning_status: 'UNAVAILABLE',
    contributing_parameters: [],
    model_confidence: null,
    calibrated: false,
    predicted_for: referenceTime
      ? new Date(Date.parse(referenceTime) + horizon * 3600 * 1000).toISOString()
      : null,
  }));
}

function notTrainedResponse(stationId, referenceTime = new Date().toISOString()) {
  const status = modelInfo();
  return {
    station_id: stationId,
    generated_at: new Date().toISOString(),
    reference_time: referenceTime,
    model: status.info,
    message:
      'AI flood prediction is unavailable: the model is not trained. No historical dataset (2016-2025) was supplied, so no probability is shown.',
    predictions: unavailablePredictions(stationId, referenceTime, status.info),
  };
}

function riskCategoryFromProbability(pct) {
  if (pct == null || !Number.isFinite(pct)) return null;
  if (pct >= 80) return 'CRITICAL';
  if (pct >= 60) return 'HIGH';
  if (pct >= 35) return 'MODERATE';
  if (pct >= 15) return 'LOW';
  return 'NORMAL';
}

function warningStatusFromRisk(risk) {
  switch (risk) {
    case 'CRITICAL':
      return 'CRITICAL';
    case 'HIGH':
      return 'WARNING';
    case 'MODERATE':
      return 'WATCH';
    case 'LOW':
    case 'NORMAL':
      return 'NONE';
    default:
      return 'UNAVAILABLE';
  }
}

/**
 * Run the trained model through ai/predict.py. Returns null when unavailable
 * or when inference fails, so the caller can store/return the honest
 * not_trained response instead of a fabricated probability.
 */
function runTrainedPrediction(reading) {
  const status = modelInfo();
  if (!status.trained) return null;
  if (!fs.existsSync(PREDICT_SCRIPT)) return null;

  try {
    const payload = JSON.stringify({ reading, model_dir: MODEL_DIR });
    const output = execFileSync(PYTHON_BIN, [PREDICT_SCRIPT], {
      input: payload,
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    });
    const parsed = JSON.parse(output);
    if (!parsed || !Array.isArray(parsed.predictions)) return null;

    const predictions = HORIZONS.map((horizon) => {
      const item = parsed.predictions.find((p) => Number(p.horizon_hours) === horizon);
      if (!item || typeof item.flood_probability_pct !== 'number') {
        return {
          station_id: reading.station_id,
          horizon_hours: horizon,
          flood_probability_pct: null,
          risk_category: null,
          warning_status: 'UNAVAILABLE',
          contributing_parameters: [],
          model_confidence: null,
          calibrated: status.info.calibrated,
          predicted_for: null,
        };
      }
      const pct = Math.max(0, Math.min(100, item.flood_probability_pct));
      const risk = riskCategoryFromProbability(pct);
      return {
        station_id: reading.station_id,
        horizon_hours: horizon,
        flood_probability_pct: Math.round(pct * 100) / 100,
        risk_category: risk,
        warning_status: warningStatusFromRisk(risk),
        contributing_parameters: Array.isArray(item.contributing_parameters)
          ? item.contributing_parameters.slice(0, 8)
          : [],
        model_confidence:
          typeof item.model_confidence === 'number'
            ? Math.max(0, Math.min(1, item.model_confidence))
            : typeof item.confidence === 'number'
              ? Math.max(0, Math.min(1, item.confidence))
              : null,
        calibrated: status.info.calibrated,
        predicted_for: new Date(
          Date.parse(reading.sensor_timestamp || Date.now()) + horizon * 3600 * 1000,
        ).toISOString(),
      };
    });

    return {
      station_id: reading.station_id,
      generated_at: new Date().toISOString(),
      reference_time: reading.sensor_timestamp || new Date().toISOString(),
      model: status.info,
      message: 'Prediction from a trained and evaluated model.',
      predictions,
    };
  } catch (error) {
    console.error('[PREDICTION] Inference failed:', (error && error.message) || String(error));
    return null;
  }
}

module.exports = {
  HORIZONS,
  modelInfo,
  notTrainedResponse,
  runTrainedPrediction,
  riskCategoryFromProbability,
  warningStatusFromRisk,
};
