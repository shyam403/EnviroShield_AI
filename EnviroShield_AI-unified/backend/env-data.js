/**
 * EnviroShield AI — Regional Environmental Data Fusion (R1.1)
 *
 * Combines three distinct, isolated data sources for the East Godavari /
 * Kakinada / Godavari Basin region:
 *   1. Weather (Open-Meteo Forecast API — live forecast model)
 *   2. River discharge (Open-Meteo Flood API / GloFAS v4) + simulated Renode
 *      station water-level telemetry (explicitly labelled SIMULATED)
 *   3. Earthquakes (USGS Earthquake API — strictly separate from flood_telemetry)
 *
 * Fault isolation: if any single upstream source fails or times out, the other
 * sources continue working and the failed source returns STALE (if cached) or
 * UNAVAILABLE with a clear reason. Nothing here fabricates observations.
 */
'use strict';

const REGION = Object.freeze({
  id: 'east-godavari',
  name: 'East Godavari / Kakinada & Godavari Basin, Andhra Pradesh',
  weatherLat: 16.97,
  weatherLng: 81.74,
  stationLat: 16.9891,
  stationLng: 82.2475,
  riverLat: 16.975,
  riverLng: 81.725,
  earthquakeRadiusKm: 350,
  timezone: 'Asia/Kolkata',
});

const CACHE_TTL_MS = 15 * 60 * 1000;
const STALE_AFTER_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RETRIES = 2;

// Optional upstream base URL overrides for deterministic local tests and
// reproducible performance runs. Defaults are the real public APIs.
const WEATHER_API_BASE = (process.env.ENVIROSHIELD_WEATHER_URL || 'https://api.open-meteo.com/v1/forecast').replace(/\/+$/, '');
const RIVER_API_BASE = (process.env.ENVIROSHIELD_RIVER_URL || 'https://flood-api.open-meteo.com/v1/flood').replace(/\/+$/, '');
const USGS_API_BASE = (process.env.ENVIROSHIELD_USGS_URL || 'https://earthquake.usgs.gov/fdsnws/event/1/query').replace(/\/+$/, '');

const WMO_LABELS = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail',
};

function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function earthquakeSeverity(mag) {
  if (mag >= 5.5) return 'severe';
  if (mag >= 4.5) return 'warning';
  if (mag >= 3.5) return 'watch';
  return 'info';
}

function earthquakeAlertCode(mag) {
  if (mag >= 5.5) return 'earthquake.strong';
  if (mag >= 4.5) return 'earthquake.moderate';
  return 'earthquake.minor';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(url, { timeoutMs = REQUEST_TIMEOUT_MS, retries = MAX_RETRIES, fetchImpl = fetch } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'EnviroShield-AI/2.0 (HackWithAditya)' },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await sleep(300 * 2 ** attempt);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('Upstream request failed');
}

function statusFromAge(retrievedAtIso, now = Date.now()) {
  if (!retrievedAtIso) return 'UNAVAILABLE';
  const ageMs = Math.max(0, now - Date.parse(retrievedAtIso));
  if (!Number.isFinite(ageMs)) return 'UNAVAILABLE';
  return ageMs > STALE_AFTER_MS ? 'STALE' : 'LIVE';
}

const MODEL_FEATURE_UNITS = Object.freeze({
  precipitation_mm: 'mm',
  rain_3d_mm: 'mm',
  rain_7d_mm: 'mm',
  temperature_mean_c: 'C',
  relative_humidity_mean_pct: '%',
  soil_moisture_0_7: 'm3/m3',
  soil_moisture_7_28: 'm3/m3',
  river_discharge_m3s: 'm3/s',
  river_discharge_change_3d_m3s: 'm3/s',
});

const MODEL_FEATURE_RANGES = Object.freeze({
  precipitation_mm: [0, 600],
  rain_3d_mm: [0, 1200],
  rain_7d_mm: [0, 2000],
  temperature_mean_c: [5, 50],
  relative_humidity_mean_pct: [0, 100],
  soil_moisture_0_7: [0, 1],
  soil_moisture_7_28: [0, 1],
  river_discharge_m3s: [0, 200000],
  river_discharge_change_3d_m3s: [-100000, 100000],
});

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function todayIsoInTimezone(timeZone = REGION.timezone, now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function normalizeWeatherResponse(json, retrievedAt = new Date().toISOString()) {
  const current = json?.current || {};
  const hourly = json?.hourly || {};
  const daily = json?.daily || {};
  const times = Array.isArray(hourly.time) ? hourly.time : [];
  const rainArr = Array.isArray(hourly.precipitation) ? hourly.precipitation : [];
  const soilArr = Array.isArray(hourly.soil_moisture_0_to_7cm) ? hourly.soil_moisture_0_to_7cm : [];

  const dailyTimes = Array.isArray(daily.time) ? daily.time : [];
  const dailyPrecip = Array.isArray(daily.precipitation_sum) ? daily.precipitation_sum : [];
  const dailyTemp = Array.isArray(daily.temperature_2m_mean) ? daily.temperature_2m_mean : [];
  const dailyHumidity = Array.isArray(daily.relative_humidity_2m_mean)
    ? daily.relative_humidity_2m_mean
    : [];
  const dailySoilTop = Array.isArray(daily.soil_moisture_0_to_7cm_mean)
    ? daily.soil_moisture_0_to_7cm_mean
    : [];
  const dailySoilRoot = Array.isArray(daily.soil_moisture_7_to_28cm_mean)
    ? daily.soil_moisture_7_to_28cm_mean
    : [];

  const observedDate =
    typeof current.time === 'string' && /^\d{4}-\d{2}-\d{2}/.test(current.time)
      ? current.time.slice(0, 10)
      : todayIsoInTimezone(REGION.timezone, new Date(retrievedAt));
  let todayIdx = dailyTimes.indexOf(observedDate);
  if (todayIdx < 0) {
    // Legacy/short mocked payloads have only 1–2 days; pick index 0 for those.
    todayIdx = dailyTimes.length > 7 ? 7 : 0;
  }

  // Latest numeric soil moisture (raw m³/m³ + approximate % saturation index)
  const latestSoilRaw = finiteOrNull(dailySoilTop[todayIdx]) ?? (soilArr.length ? finiteOrNull(soilArr[soilArr.length - 1]) : null);
  const latestSoilRootRaw = finiteOrNull(dailySoilRoot[todayIdx]);
  const soilPct =
    latestSoilRaw !== null
      ? Math.round(Math.min(100, Math.max(0, (latestSoilRaw / 0.5) * 100)) * 10) / 10
      : null;

  const weatherCode =
    typeof current.weather_code === 'number' && Number.isFinite(current.weather_code)
      ? current.weather_code
      : null;

  const rainNow =
    typeof current.precipitation === 'number' && Number.isFinite(current.precipitation)
      ? current.precipitation
      : rainArr.length
        ? finiteOrNull(rainArr[rainArr.length - 1])
        : null;

  const rain24Raw = finiteOrNull(dailyPrecip[todayIdx]);
  const rain24 = rain24Raw !== null ? Math.round(rain24Raw * 100) / 100 : null;

  const observedAt =
    typeof current.time === 'string' && current.time
      ? current.time.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(current.time)
        ? current.time
        : `${current.time}:00+05:30`
      : retrievedAt;

  const dailySeries = dailyTimes.map((date, idx) => ({
    date,
    precipitation_sum: finiteOrNull(dailyPrecip[idx]),
    temperature_2m_mean: finiteOrNull(dailyTemp[idx]),
    relative_humidity_2m_mean: finiteOrNull(dailyHumidity[idx]),
    soil_moisture_0_to_7cm_mean: finiteOrNull(dailySoilTop[idx]),
    soil_moisture_7_to_28cm_mean: finiteOrNull(dailySoilRoot[idx]),
  }));

  return {
    region_id: REGION.id,
    location_name: 'East Godavari / Kakinada',
    latitude: Number(json?.latitude ?? REGION.weatherLat),
    longitude: Number(json?.longitude ?? REGION.weatherLng),
    observed_at: observedAt,
    observed_date: observedDate,
    rainfall_intensity_mm_h: rainNow,
    rainfall_24h_mm: rain24,
    temperature_c:
      typeof current.temperature_2m === 'number' && Number.isFinite(current.temperature_2m)
        ? current.temperature_2m
        : null,
    humidity_pct:
      typeof current.relative_humidity_2m === 'number' &&
      Number.isFinite(current.relative_humidity_2m)
        ? current.relative_humidity_2m
        : null,
    soil_moisture_pct: soilPct,
    soil_moisture_0_7_m3_m3: latestSoilRaw !== null ? round4(latestSoilRaw) : null,
    soil_moisture_7_28_m3_m3: latestSoilRootRaw !== null ? round4(latestSoilRootRaw) : null,
    weather_code: weatherCode,
    condition_label: weatherCode !== null ? WMO_LABELS[weatherCode] || `WMO ${weatherCode}` : null,
    forecast_timestamps: times.slice(0, 6),
    daily_series: dailySeries,
    source: 'open-meteo',
    data_status: 'LIVE',
    is_forecast: true,
    retrieved_at: retrievedAt,
    dedup_key: `open-meteo:${REGION.id}:${observedAt}`,
  };
}

function normalizeRiverResponse(json, retrievedAt = new Date().toISOString()) {
  const daily = json?.daily || {};
  const dates = Array.isArray(daily.time) ? daily.time : [];
  const discharges = Array.isArray(daily.river_discharge) ? daily.river_discharge : [];
  const todayStr = todayIsoInTimezone(REGION.timezone, new Date(retrievedAt));
  let activeIdx = dates.indexOf(todayStr);
  if (activeIdx < 0) {
    // Pick the latest finite entry when date doesn't match (e.g., short mocks or UTC boundary)
    activeIdx = -1;
    for (let i = discharges.length - 1; i >= 0; i -= 1) {
      if (finiteOrNull(discharges[i]) !== null) {
        activeIdx = i;
        break;
      }
    }
  }
  const rawDischarge = activeIdx >= 0 ? finiteOrNull(discharges[activeIdx]) : null;
  const dischargeValue = rawDischarge !== null ? Math.round(rawDischarge * 100) / 100 : null;
  const prev3 = activeIdx >= 3 ? finiteOrNull(discharges[activeIdx - 3]) : null;
  const change3d =
    rawDischarge !== null && prev3 !== null ? round4(rawDischarge - prev3) : null;

  return {
    region_id: REGION.id,
    station_id: 'GLOFAS-DOWLAISWARAM',
    station_name: 'Godavari near Dowlaiswaram (GloFAS v4 grid)',
    latitude: Number(json?.latitude ?? REGION.riverLat),
    longitude: Number(json?.longitude ?? REGION.riverLng),
    river_water_level_m: null,
    river_discharge_m3_s: dischargeValue,
    river_discharge_change_3d_m3s: change3d,
    measurement_timestamp:
      activeIdx >= 0 && dates[activeIdx] ? `${dates[activeIdx]}T00:00:00+05:30` : retrievedAt,
    measurement_date: activeIdx >= 0 && dates[activeIdx] ? dates[activeIdx] : null,
    source: 'open-meteo-glofas',
    data_status: dischargeValue !== null ? 'LIVE' : 'UNAVAILABLE',
    quality_note:
      'GloFAS v4 modelled river discharge (m3/s). No verified live CWC water-level gauge feed (m) is connected; discharge is never converted to water level.',
    retrieved_at: retrievedAt,
    series: dates.map((d, i) => ({
      date: d,
      discharge_m3_s: finiteOrNull(discharges[i]),
    })),
  };
}

/**
 * Builds the exact 9-feature input vector expected by the East Godavari
 * trained logistic regression model (risk-engine/risk_engine/service.py).
 * Never fabricates missing values or converts discharge (m3/s) to level (m).
 */
function buildModelFeatures(weather, river, targetDate = null) {
  const weatherSeries = Array.isArray(weather?.daily_series) ? weather.daily_series : [];
  const riverSeries = Array.isArray(river?.series) ? river.series : [];

  const desiredDate =
    targetDate ||
    weather?.observed_date ||
    river?.measurement_date ||
    todayIsoInTimezone(REGION.timezone);

  const weatherByDate = new Map(weatherSeries.map((row) => [row.date, row]));
  let dayIdx = weatherSeries.findIndex((row) => row.date === desiredDate);
  let effectiveDate = desiredDate;
  if (dayIdx < 0 && weatherSeries.length > 0) {
    // Fall back only to a date present in both series when timezone differs
    const riverDates = new Set(riverSeries.map((row) => row.date));
    for (let i = weatherSeries.length - 1; i >= 0; i -= 1) {
      if (riverDates.has(weatherSeries[i].date)) {
        dayIdx = i;
        effectiveDate = weatherSeries[i].date;
        break;
      }
    }
  }

  const riverIdx = riverSeries.findIndex((row) => row.date === effectiveDate);
  const features = {
    precipitation_mm: null,
    rain_3d_mm: null,
    rain_7d_mm: null,
    temperature_mean_c: null,
    relative_humidity_mean_pct: null,
    soil_moisture_0_7: null,
    soil_moisture_7_28: null,
    river_discharge_m3s: null,
    river_discharge_change_3d_m3s: null,
  };

  if (dayIdx >= 0) {
    const todayWeather = weatherByDate.get(weatherSeries[dayIdx].date);
    const pToday = finiteOrNull(todayWeather?.precipitation_sum);
    if (pToday !== null) features.precipitation_mm = round4(pToday);

    if (dayIdx >= 2) {
      const p3 = [0, 1, 2].map((off) => finiteOrNull(weatherSeries[dayIdx - off]?.precipitation_sum));
      if (p3.every((v) => v !== null)) {
        features.rain_3d_mm = round4(p3.reduce((acc, v) => acc + v, 0));
      }
    }
    if (dayIdx >= 6) {
      const p7 = [0, 1, 2, 3, 4, 5, 6].map((off) =>
        finiteOrNull(weatherSeries[dayIdx - off]?.precipitation_sum),
      );
      if (p7.every((v) => v !== null)) {
        features.rain_7d_mm = round4(p7.reduce((acc, v) => acc + v, 0));
      }
    }

    const tMean = finiteOrNull(todayWeather?.temperature_2m_mean);
    const rhMean = finiteOrNull(todayWeather?.relative_humidity_2m_mean);
    const smTop = finiteOrNull(todayWeather?.soil_moisture_0_to_7cm_mean);
    const smRoot = finiteOrNull(todayWeather?.soil_moisture_7_to_28cm_mean);
    if (tMean !== null) features.temperature_mean_c = round4(tMean);
    if (rhMean !== null) features.relative_humidity_mean_pct = round4(rhMean);
    if (smTop !== null) features.soil_moisture_0_7 = round4(smTop);
    if (smRoot !== null) features.soil_moisture_7_28 = round4(smRoot);
  }

  if (riverIdx >= 0) {
    const qToday = finiteOrNull(riverSeries[riverIdx]?.discharge_m3_s);
    if (qToday !== null) features.river_discharge_m3s = round4(qToday);
    if (riverIdx >= 3) {
      const qPrev3 = finiteOrNull(riverSeries[riverIdx - 3]?.discharge_m3_s);
      if (qToday !== null && qPrev3 !== null) {
        features.river_discharge_change_3d_m3s = round4(qToday - qPrev3);
      }
    }
  }

  const missing = [];
  const invalid = [];
  for (const [name, [min, max]] of Object.entries(MODEL_FEATURE_RANGES)) {
    const val = features[name];
    if (val === null || !Number.isFinite(val)) {
      missing.push(name);
    } else if (val < min || val > max) {
      invalid.push({ feature: name, value: val, min, max });
    }
  }

  return {
    complete: missing.length === 0 && invalid.length === 0,
    target_date: effectiveDate,
    features,
    missing,
    invalid,
    units: MODEL_FEATURE_UNITS,
    river_water_level_m: null,
    river_level_status: 'UNAVAILABLE',
    sources: {
      weather: {
        source: weather?.source || 'open-meteo',
        fetch_status: weather?.fetch_status || weather?.data_status || 'UNAVAILABLE',
        data_status: weather?.data_status || 'UNAVAILABLE',
        persistence_status: weather?.persistence_status || 'NOT_CONFIGURED',
        persistence_error: weather?.persistence_error || null,
        observed_at: weather?.observed_at || null,
        retrieved_at: weather?.retrieved_at || null,
      },
      river: {
        source: river?.source || 'open-meteo-glofas',
        fetch_status: river?.fetch_status || river?.data_status || 'UNAVAILABLE',
        data_status: river?.data_status || 'UNAVAILABLE',
        persistence_status: river?.persistence_status || 'NOT_CONFIGURED',
        persistence_error: river?.persistence_error || null,
        measurement_timestamp: river?.measurement_timestamp || null,
        retrieved_at: river?.retrieved_at || null,
      },
    },
  };
}

function normalizeEarthquakeResponse(
  json,
  {
    centerLat = REGION.weatherLat,
    centerLng = REGION.weatherLng,
    radiusKm = REGION.earthquakeRadiusKm,
    retrievedAt = new Date().toISOString(),
  } = {},
) {
  const features = Array.isArray(json?.features) ? json.features : [];
  const events = [];
  for (const feat of features) {
    const props = feat?.properties || {};
    const coords = feat?.geometry?.coordinates || [];
    const lng = Number(coords[0]);
    const lat = Number(coords[1]);
    const depth = coords[2] !== undefined && coords[2] !== null ? Number(coords[2]) : null;
    const mag = Number(props.mag);
    if (!feat?.id || !Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(mag)) {
      continue;
    }
    const distance = Math.round(haversineKm(centerLat, centerLng, lat, lng) * 10) / 10;
    if (distance > radiusKm) continue;
    const eventTime =
      typeof props.time === 'number' && Number.isFinite(props.time)
        ? new Date(props.time).toISOString()
        : retrievedAt;
    events.push({
      event_id: String(feat.id),
      region_id: REGION.id,
      magnitude: Math.round(mag * 100) / 100,
      latitude: lat,
      longitude: lng,
      depth_km: depth !== null && Number.isFinite(depth) ? Math.round(depth * 10) / 10 : null,
      event_time: eventTime,
      place: typeof props.place === 'string' && props.place ? props.place : 'Unknown location',
      distance_km: distance,
      severity: earthquakeSeverity(mag),
      alert_code: earthquakeAlertCode(mag),
      source_url: typeof props.url === 'string' ? props.url : null,
      source: 'usgs',
      retrieved_at: retrievedAt,
    });
  }
  events.sort((a, b) => Date.parse(b.event_time) - Date.parse(a.event_time));
  return events;
}

function createEnvDataService({ dbRun, dbAll, supabase, fetchImpl = fetch, onEarthquakeAlert } = {}) {
  let weatherCache = null;
  let weatherCacheAt = 0;
  let weatherLastError = null;

  let riverCache = null;
  let riverCacheAt = 0;
  let riverLastError = null;

  let eqCache = null;
  let eqCacheAt = 0;
  let eqLastError = null;

  async function ensureTables() {
    if (!dbRun) return;
    await dbRun(`CREATE TABLE IF NOT EXISTS weather_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      region_id TEXT NOT NULL,
      location_name TEXT,
      latitude REAL,
      longitude REAL,
      observed_at TEXT,
      rainfall_intensity_mm_h REAL,
      rainfall_24h_mm REAL,
      temperature_c REAL,
      humidity_pct REAL,
      soil_moisture_pct REAL,
      weather_code INTEGER,
      condition_label TEXT,
      source TEXT,
      data_status TEXT,
      is_forecast INTEGER DEFAULT 1,
      retrieved_at TEXT,
      dedup_key TEXT UNIQUE
    )`);
    await dbRun(`CREATE TABLE IF NOT EXISTS earthquake_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT UNIQUE NOT NULL,
      region_id TEXT NOT NULL,
      magnitude REAL NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      depth_km REAL,
      event_time TEXT NOT NULL,
      place TEXT,
      distance_km REAL,
      severity TEXT,
      source_url TEXT,
      source TEXT,
      retrieved_at TEXT
    )`);
  }

function safePersistenceError(err) {
  if (!err) return 'Unknown persistence error';
  const code = err.code ? `${String(err.code)}: ` : '';
  const msg = typeof err.message === 'string' && err.message ? err.message : String(err);
  return `${code}${msg}`.slice(0, 200);
}

  async function getWeather({ forceRefresh = false } = {}) {
    const now = Date.now();
    if (!forceRefresh && weatherCache && now - weatherCacheAt < CACHE_TTL_MS) {
      const freshness = statusFromAge(weatherCache.retrieved_at, now);
      return {
        ...weatherCache,
        fetch_status: freshness,
        data_status: freshness,
        cached: true,
      };
    }

    const url =
      `${WEATHER_API_BASE}?latitude=${REGION.weatherLat}&longitude=${REGION.weatherLng}` +
      `&current=temperature_2m,relative_humidity_2m,precipitation,weather_code` +
      `&hourly=precipitation,soil_moisture_0_to_7cm` +
      `&daily=precipitation_sum,temperature_2m_mean,relative_humidity_2m_mean,soil_moisture_0_to_7cm_mean,soil_moisture_7_to_28cm_mean` +
      `&past_days=7&forecast_days=2&timezone=${encodeURIComponent(REGION.timezone)}`;

    let normalized;
    try {
      const json = await fetchJsonWithRetry(url, { fetchImpl });
      normalized = normalizeWeatherResponse(json, new Date().toISOString());
      weatherLastError = null;
    } catch (error) {
      weatherLastError = (error && error.message) || 'Open-Meteo weather request failed';
      if (weatherCache) {
        return {
          ...weatherCache,
          fetch_status: 'STALE',
          data_status: 'STALE',
          cached: true,
          error: weatherLastError,
        };
      }
      return {
        region_id: REGION.id,
        location_name: 'East Godavari / Kakinada',
        rainfall_intensity_mm_h: null,
        rainfall_24h_mm: null,
        temperature_c: null,
        humidity_pct: null,
        soil_moisture_pct: null,
        weather_code: null,
        condition_label: null,
        source: 'open-meteo',
        fetch_status: 'UNAVAILABLE',
        data_status: 'UNAVAILABLE',
        persistence_status: 'NOT_CONFIGURED',
        persistence_error: null,
        retrieved_at: null,
        error: weatherLastError,
      };
    }

    // Separate local SQLite and Supabase persistence from upstream fetch status.
    // A DB write failure must NEVER invalidate a fresh Open-Meteo observation.
    let persistenceStatus = supabase ? 'NOT_CONFIGURED' : 'NOT_CONFIGURED';
    let persistenceError = null;

    if (dbRun) {
      try {
        await dbRun(
          `INSERT OR IGNORE INTO weather_observations
           (region_id, location_name, latitude, longitude, observed_at, rainfall_intensity_mm_h,
            rainfall_24h_mm, temperature_c, humidity_pct, soil_moisture_pct, weather_code,
            condition_label, source, data_status, is_forecast, retrieved_at, dedup_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            normalized.region_id,
            normalized.location_name,
            normalized.latitude,
            normalized.longitude,
            normalized.observed_at,
            normalized.rainfall_intensity_mm_h,
            normalized.rainfall_24h_mm,
            normalized.temperature_c,
            normalized.humidity_pct,
            normalized.soil_moisture_pct,
            normalized.weather_code,
            normalized.condition_label,
            normalized.source,
            normalized.data_status,
            1,
            normalized.retrieved_at,
            normalized.dedup_key,
          ],
        );
      } catch (dbErr) {
        console.warn('[ENV-DATA] Local weather_observations save skipped:', safePersistenceError(dbErr));
      }
    }

    if (supabase) {
      try {
        const { error: sbError } = await supabase
          .from('weather_observations')
          .upsert(
            [
              {
                region_id: normalized.region_id,
                location_name: normalized.location_name,
                latitude: normalized.latitude,
                longitude: normalized.longitude,
                observed_at: normalized.observed_at,
                rainfall_intensity_mm_h: normalized.rainfall_intensity_mm_h,
                rainfall_24h_mm: normalized.rainfall_24h_mm,
                temperature_c: normalized.temperature_c,
                humidity_pct: normalized.humidity_pct,
                soil_moisture_pct: normalized.soil_moisture_pct,
                weather_code: normalized.weather_code,
                condition_label: normalized.condition_label,
                source: normalized.source,
                data_status: normalized.data_status,
                is_forecast: true,
                retrieved_at: normalized.retrieved_at,
                dedup_key: normalized.dedup_key,
              },
            ],
            { onConflict: 'dedup_key', ignoreDuplicates: true },
          );
        if (sbError) {
          persistenceStatus = 'FAILED';
          persistenceError = safePersistenceError(sbError);
          console.warn('[ENV-DATA] Supabase weather_observations upsert failed:', persistenceError);
        } else {
          persistenceStatus = 'SAVED';
        }
      } catch (sbErr) {
        persistenceStatus = 'FAILED';
        persistenceError = safePersistenceError(sbErr);
        console.warn('[ENV-DATA] Supabase weather_observations upsert threw:', persistenceError);
      }
    }

    const result = {
      ...normalized,
      fetch_status: normalized.data_status,
      data_status: normalized.data_status,
      persistence_status: persistenceStatus,
      persistence_error: persistenceError,
    };
    weatherCache = result;
    weatherCacheAt = now;
    return { ...result, cached: false };
  }

  async function getRiverForecast({ forceRefresh = false } = {}) {
    const now = Date.now();
    if (!forceRefresh && riverCache && now - riverCacheAt < CACHE_TTL_MS) {
      const freshness = statusFromAge(riverCache.retrieved_at, now);
      return {
        ...riverCache,
        fetch_status: freshness,
        data_status: freshness,
        cached: true,
      };
    }

    const url =
      `${RIVER_API_BASE}?latitude=${REGION.riverLat}&longitude=${REGION.riverLng}` +
      `&daily=river_discharge&past_days=7&forecast_days=4&timezone=${encodeURIComponent(REGION.timezone)}`;

    try {
      const json = await fetchJsonWithRetry(url, { fetchImpl });
      const normalized = {
        ...normalizeRiverResponse(json, new Date().toISOString()),
        persistence_status: 'NOT_CONFIGURED',
        persistence_error: null,
      };
      normalized.fetch_status = normalized.data_status;
      riverCache = normalized;
      riverCacheAt = now;
      riverLastError = null;
      return { ...normalized, cached: false };
    } catch (error) {
      riverLastError = (error && error.message) || 'Open-Meteo GloFAS request failed';
      if (riverCache) {
        return {
          ...riverCache,
          fetch_status: 'STALE',
          data_status: 'STALE',
          cached: true,
          error: riverLastError,
        };
      }
      return {
        region_id: REGION.id,
        station_id: 'GLOFAS-DOWLAISWARAM',
        station_name: 'Godavari near Dowlaiswaram (GloFAS v4 grid)',
        river_water_level_m: null,
        river_discharge_m3_s: null,
        measurement_timestamp: null,
        source: 'open-meteo-glofas',
        fetch_status: 'UNAVAILABLE',
        data_status: 'UNAVAILABLE',
        persistence_status: 'NOT_CONFIGURED',
        persistence_error: null,
        quality_note:
          'GloFAS v4 forecast unavailable. No verified live CWC water-level gauge feed is connected.',
        retrieved_at: null,
        error: riverLastError,
        series: [],
      };
    }
  }

  async function getEarthquakes({ forceRefresh = false, days = 30, radiusKm = REGION.earthquakeRadiusKm } = {}) {
    const safeDays = Math.min(365, Math.max(1, Number(days) || 30));
    const safeRadius = Math.min(1000, Math.max(10, Number(radiusKm) || REGION.earthquakeRadiusKm));
    const now = Date.now();
    if (
      !forceRefresh &&
      eqCache &&
      now - eqCacheAt < CACHE_TTL_MS &&
      eqCache.days === safeDays &&
      eqCache.radius_km === safeRadius
    ) {
      const freshness = statusFromAge(eqCache.retrieved_at, now);
      return {
        ...eqCache,
        fetch_status: freshness,
        data_status: freshness,
        cached: true,
      };
    }

    const startTime = new Date(now - safeDays * 86400 * 1000).toISOString().slice(0, 10);
    const url =
      `${USGS_API_BASE}?format=geojson` +
      `&starttime=${startTime}&latitude=${REGION.weatherLat}&longitude=${REGION.weatherLng}` +
      `&maxradiuskm=${safeRadius}&minmagnitude=2.0&orderby=time&limit=50`;

    let retrievedAt;
    let events;
    try {
      const json = await fetchJsonWithRetry(url, { fetchImpl });
      retrievedAt = new Date().toISOString();
      events = normalizeEarthquakeResponse(json, {
        centerLat: REGION.weatherLat,
        centerLng: REGION.weatherLng,
        radiusKm: safeRadius,
        retrievedAt,
      });
      eqLastError = null;
    } catch (error) {
      eqLastError = (error && error.message) || 'USGS earthquake request failed';
      if (eqCache) {
        return {
          ...eqCache,
          fetch_status: 'STALE',
          data_status: 'STALE',
          cached: true,
          error: eqLastError,
        };
      }
      // Fall back to local stored events if any exist
      let stored = [];
      if (dbAll) {
        const since = new Date(now - safeDays * 86400 * 1000).toISOString();
        try {
          stored = await dbAll(
            `SELECT * FROM earthquake_events WHERE event_time >= ? ORDER BY event_time DESC LIMIT 50`,
            [since],
          );
        } catch {
          stored = [];
        }
      }
      const fallbackStatus = stored.length ? 'STALE' : 'UNAVAILABLE';
      return {
        region_id: REGION.id,
        source: 'usgs',
        fetch_status: fallbackStatus,
        data_status: fallbackStatus,
        persistence_status: 'NOT_CONFIGURED',
        persistence_error: null,
        days: safeDays,
        radius_km: safeRadius,
        count: stored.length,
        retrieved_at: null,
        error: eqLastError,
        events: stored,
      };
    }

    let eqPersistenceStatus = supabase ? 'SAVED' : 'NOT_CONFIGURED';
    let eqPersistenceError = null;

    for (const evt of events) {
      if (dbRun) {
        try {
          await dbRun(
            `INSERT OR IGNORE INTO earthquake_events
             (event_id, region_id, magnitude, latitude, longitude, depth_km, event_time,
              place, distance_km, severity, source_url, source, retrieved_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              evt.event_id,
              evt.region_id,
              evt.magnitude,
              evt.latitude,
              evt.longitude,
              evt.depth_km,
              evt.event_time,
              evt.place,
              evt.distance_km,
              evt.severity,
              evt.source_url,
              evt.source,
              evt.retrieved_at,
            ],
          );
        } catch (dbErr) {
          console.warn('[ENV-DATA] Local earthquake_events save skipped:', safePersistenceError(dbErr));
        }
      }
      if (supabase) {
        try {
          const { error: sbError } = await supabase
            .from('earthquake_events')
            .upsert(
              [
                {
                  event_id: evt.event_id,
                  region_id: evt.region_id,
                  magnitude: evt.magnitude,
                  latitude: evt.latitude,
                  longitude: evt.longitude,
                  depth_km: evt.depth_km,
                  event_time: evt.event_time,
                  place: evt.place,
                  distance_km: evt.distance_km,
                  severity: evt.severity,
                  source_url: evt.source_url,
                  source: evt.source,
                  retrieved_at: evt.retrieved_at,
                },
              ],
              { onConflict: 'event_id', ignoreDuplicates: true },
            );
          if (sbError) {
            eqPersistenceStatus = 'FAILED';
            eqPersistenceError = safePersistenceError(sbError);
            console.warn('[ENV-DATA] Supabase earthquake_events upsert failed:', eqPersistenceError);
          }
        } catch (sbErr) {
          eqPersistenceStatus = 'FAILED';
          eqPersistenceError = safePersistenceError(sbErr);
          console.warn('[ENV-DATA] Supabase earthquake_events upsert threw:', eqPersistenceError);
        }
      }
      if (onEarthquakeAlert && evt.magnitude >= 4.0) {
        try {
          await Promise.resolve(onEarthquakeAlert(evt));
        } catch {
          // isolate alert handler failure
        }
      }
    }

    eqCache = {
      region_id: REGION.id,
      source: 'usgs',
      fetch_status: 'LIVE',
      data_status: 'LIVE',
      persistence_status: eqPersistenceStatus,
      persistence_error: eqPersistenceError,
      days: safeDays,
      radius_km: safeRadius,
      count: events.length,
      retrieved_at: retrievedAt,
      events,
    };
    eqCacheAt = now;
    return { ...eqCache, cached: false };
  }

  async function getRegionalSnapshot({ forceRefresh = false, stationState = null } = {}) {
    const [weather, riverForecast, earthquakes] = await Promise.all([
      getWeather({ forceRefresh }),
      getRiverForecast({ forceRefresh }),
      getEarthquakes({ forceRefresh }),
    ]);

    const station = stationState
      ? {
          station_id: stationState.station_id,
          station_name: stationState.station_name || 'Godavari Basin river gauge (simulated)',
          river_water_level_m: stationState.river_water_level_m,
          rainfall_intensity_mm_h: stationState.rainfall_intensity_mm_h,
          soil_moisture_pct: stationState.soil_moisture_pct,
          reservoir_level_m: stationState.reservoir_level_m,
          risk_level: stationState.risk_level,
          measurement_timestamp: stationState.sensor_timestamp,
          source: stationState.source || 'renode-simulation',
          data_status: stationState.simulation === false ? 'LIVE' : 'SIMULATED',
          simulation: stationState.simulation !== false,
        }
      : null;

    const statuses = [
      weather.fetch_status || weather.data_status,
      riverForecast.fetch_status || riverForecast.data_status,
      earthquakes.fetch_status || earthquakes.data_status,
    ];
    const healthyCount = statuses.filter((s) => s === 'LIVE').length;
    const overallStatus =
      healthyCount === 3 ? 'LIVE' : healthyCount > 0 ? 'PARTIAL' : 'UNAVAILABLE';

    return {
      region: REGION,
      generated_at: new Date().toISOString(),
      overall_status: overallStatus,
      sources: {
        weather: weather.fetch_status || weather.data_status,
        river_forecast: riverForecast.fetch_status || riverForecast.data_status,
        river_station: station ? station.data_status : 'UNAVAILABLE',
        earthquakes: earthquakes.fetch_status || earthquakes.data_status,
      },
      persistence: {
        weather: weather.persistence_status || 'NOT_CONFIGURED',
        river_forecast: riverForecast.persistence_status || 'NOT_CONFIGURED',
        earthquakes: earthquakes.persistence_status || 'NOT_CONFIGURED',
      },
      weather,
      river: {
        forecast: riverForecast,
        station,
        provenance_note:
          'River discharge forecast is from Open-Meteo GloFAS v4 (modelled). Station water level is simulated Renode/cloud telemetry. No verified live CWC water-level gauge feed is connected.',
      },
      earthquakes,
    };
  }

  async function getModelFeatures({ forceRefresh = false, targetDate = null } = {}) {
    const [weather, river] = await Promise.all([
      getWeather({ forceRefresh }),
      getRiverForecast({ forceRefresh }),
    ]);
    const built = buildModelFeatures(weather, river, targetDate);
    return {
      ...built,
      weather,
      river,
    };
  }

  return {
    REGION,
    MODEL_FEATURE_UNITS,
    MODEL_FEATURE_RANGES,
    ensureTables,
    getWeather,
    getRiverForecast,
    getEarthquakes,
    getModelFeatures,
    getRegionalSnapshot,
    buildModelFeatures,
    haversineKm,
    normalizeWeatherResponse,
    normalizeRiverResponse,
    normalizeEarthquakeResponse,
  };
}

module.exports = {
  REGION,
  MODEL_FEATURE_UNITS,
  MODEL_FEATURE_RANGES,
  haversineKm,
  earthquakeSeverity,
  earthquakeAlertCode,
  normalizeWeatherResponse,
  normalizeRiverResponse,
  normalizeEarthquakeResponse,
  buildModelFeatures,
  createEnvDataService,
};
