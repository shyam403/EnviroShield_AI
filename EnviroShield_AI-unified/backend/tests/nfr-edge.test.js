/**
 * NFR-2 edge-case tests for environmental data handling:
 *  - malformed external API payloads are never turned into fabricated values;
 *  - stale cached data is marked STALE after a provider failure;
 *  - network failure / timeout returns UNAVAILABLE with a clear error;
 *  - partial provider failure is isolated (one source down keeps others LIVE);
 *  - earthquake source fields and distance filtering are correct.
 *
 * No external network calls are made; fetch implementations are mocked.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createEnvDataService,
  normalizeWeatherResponse,
  normalizeRiverResponse,
  normalizeEarthquakeResponse,
  MODEL_FEATURE_UNITS,
} = require('../env-data');

function weatherPayload() {
  return {
    latitude: 16.97,
    longitude: 81.74,
    current: {
      time: '2026-12-19T12:00',
      temperature_2m: 29.1,
      relative_humidity_2m: 80,
      precipitation: 2.5,
      weather_code: 61,
    },
    hourly: { time: ['2026-12-19T12:00'], precipitation: [2.5], soil_moisture_0_to_7cm: [0.3] },
    daily: {
      time: ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'],
      precipitation_sum: [1, 2, 3, 4, 5, 6, 7, 8],
      temperature_2m_mean: [27, 27, 28, 28, 28, 29, 29, 29],
      relative_humidity_2m_mean: [70, 70, 72, 73, 75, 77, 79, 80],
      soil_moisture_0_to_7cm_mean: [0.2, 0.21, 0.22, 0.23, 0.24, 0.25, 0.26, 0.3],
      soil_moisture_7_to_28cm_mean: [0.2, 0.2, 0.21, 0.22, 0.23, 0.24, 0.25, 0.28],
    },
  };
}

function riverPayload() {
  return {
    latitude: 16.975,
    longitude: 81.725,
    daily: {
      time: ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'],
      river_discharge: [400, 410, 420, 430, 440, 450, 470, 500],
    },
  };
}

function eqPayload() {
  return {
    features: [
      {
        id: 'eq-edge-1',
        properties: { mag: 4.6, time: Date.now() - 5000, place: 'Near Kakinada', url: 'https://example.test/1' },
        geometry: { coordinates: [82.2, 17.0, 12] },
      },
    ],
  };
}

test('malformed weather and river payloads do not fabricate values', () => {
  const w = normalizeWeatherResponse({}, '2026-12-19T06:00:00.000Z');
  assert.equal(w.rainfall_24h_mm, null);
  assert.equal(w.temperature_c, null);
  assert.equal(w.humidity_pct, null);
  assert.equal(w.data_status, 'LIVE'); // normalized response; no numbers invented
  assert.equal(w.soil_moisture_0_7_m3_m3, null);

  const r = normalizeRiverResponse({ daily: { time: [], river_discharge: [] } }, '2026-12-19T06:00:00.000Z');
  assert.equal(r.river_discharge_m3_s, null);
  assert.equal(r.river_water_level_m, null, 'GloFAS discharge must never become water level');
  assert.equal(r.data_status, 'UNAVAILABLE');
});

test('malformed earthquake features are skipped and source units/types are retained', () => {
  const normalized = normalizeEarthquakeResponse({
    features: [
      { id: 'bad-1', properties: {}, geometry: { coordinates: [] } },
      { id: 'bad-2', properties: { mag: 'x' }, geometry: { coordinates: [82.2, 17.0, 10] } },
      { id: 'far', properties: { mag: 6.0, time: Date.now() }, geometry: { coordinates: [90, 26, 10] } },
      { id: 'ok', properties: { mag: 4.2, time: Date.now(), place: 'Near' }, geometry: { coordinates: [82.2, 17.0, 10] } },
    ],
  });
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].event_id, 'ok');
  assert.equal(normalized[0].source, 'usgs');
  assert.equal(normalized[0].source_url, null);
  assert.equal(MODEL_FEATURE_UNITS.river_discharge_m3s, 'm3/s');
  assert.equal(MODEL_FEATURE_UNITS.river_discharge_change_3d_m3s, 'm3/s');
});

test('network failure returns UNAVAILABLE with honest error and no numbers', async () => {
  const svc = createEnvDataService({
    fetchImpl: async () => {
      throw new Error('simulated network timeout');
    },
  });
  const weather = await svc.getWeather({ forceRefresh: true });
  assert.equal(weather.fetch_status, 'UNAVAILABLE');
  assert.equal(weather.data_status, 'UNAVAILABLE');
  assert.equal(weather.temperature_c, null);
  assert.match(weather.error, /simulated network timeout/);

  const river = await svc.getRiverForecast({ forceRefresh: true });
  assert.equal(river.data_status, 'UNAVAILABLE');
  assert.equal(river.river_discharge_m3_s, null);
  assert.equal(river.river_water_level_m, null);

  const eq = await svc.getEarthquakes({ forceRefresh: true });
  assert.equal(eq.data_status, 'UNAVAILABLE');
  assert.deepEqual(eq.events, []);
});

test('malformed JSON response body is isolated as UNAVAILABLE', async () => {
  const svc = createEnvDataService({
    fetchImpl: async () => ({
      ok: true,
      json: async () => {
        throw new Error('invalid JSON body');
      },
    }),
  });
  const snapshot = await svc.getRegionalSnapshot({ forceRefresh: true });
  assert.equal(snapshot.overall_status, 'UNAVAILABLE');
  assert.equal(snapshot.sources.weather, 'UNAVAILABLE');
  assert.equal(snapshot.sources.river_forecast, 'UNAVAILABLE');
  assert.equal(snapshot.sources.earthquakes, 'UNAVAILABLE');
});

test('cached data becomes STALE after a provider failure instead of silently pretending LIVE', async () => {
  let fail = false;
  const svc = createEnvDataService({
    fetchImpl: async (url) => {
      if (fail) throw new Error('provider down');
      if (String(url).includes('earthquake.usgs.gov')) return { ok: true, json: async () => eqPayload() };
      if (String(url).includes('flood-api.open-meteo.com')) return { ok: true, json: async () => riverPayload() };
      return { ok: true, json: async () => weatherPayload() };
    },
  });
  const liveSnapshot = await svc.getRegionalSnapshot({ forceRefresh: true });
  assert.equal(liveSnapshot.overall_status, 'LIVE');

  fail = true;
  const staleWeather = await svc.getWeather({ forceRefresh: true });
  assert.equal(staleWeather.data_status, 'STALE');
  assert.equal(staleWeather.fetch_status, 'STALE');
  assert.equal(staleWeather.cached, true);
  assert.match(staleWeather.error, /provider down/);
  assert.equal(staleWeather.temperature_c, 29.1, 'stale cached observation is retained and clearly labelled STALE');

  const staleRiver = await svc.getRiverForecast({ forceRefresh: true });
  assert.equal(staleRiver.data_status, 'STALE');
  assert.equal(staleRiver.river_water_level_m, null);

  const staleEq = await svc.getEarthquakes({ forceRefresh: true });
  assert.equal(staleEq.data_status, 'STALE');
  assert.equal(staleEq.count, 1);
});

test('HTTP error status from one provider does not break the other sources', async () => {
  const svc = createEnvDataService({
    fetchImpl: async (url) => {
      if (String(url).includes('earthquake.usgs.gov')) return { ok: false, status: 503, json: async () => ({}) };
      if (String(url).includes('flood-api.open-meteo.com')) return { ok: true, json: async () => riverPayload() };
      return { ok: true, json: async () => weatherPayload() };
    },
  });
  const snapshot = await svc.getRegionalSnapshot({ forceRefresh: true });
  assert.equal(snapshot.overall_status, 'PARTIAL');
  assert.equal(snapshot.sources.weather, 'LIVE');
  assert.equal(snapshot.sources.river_forecast, 'LIVE');
  assert.equal(snapshot.sources.earthquakes, 'UNAVAILABLE');
  assert.equal(snapshot.weather.rainfall_intensity_mm_h, 2.5);
  assert.equal(snapshot.river.forecast.river_discharge_m3_s, 500);
});
