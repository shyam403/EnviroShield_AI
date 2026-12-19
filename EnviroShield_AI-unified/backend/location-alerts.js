/**
 * EnviroShield AI — Location-Targeted Alerts & Delivery Latency (R1.2)
 *
 * Matches active alerts against configured monitoring zones and caller
 * coordinates in memory ONLY. Precise GPS coordinates are NEVER persisted,
 * logged, or echoed back in public API responses.
 */
'use strict';

const { haversineKm } = require('./env-data');

const DEFAULT_ZONES = [
  {
    zone_code: 'EAST_GODAVARI_CORE',
    name: 'East Godavari / Kakinada & Godavari Basin',
    region_id: 'east-godavari',
    center_lat: 16.9891,
    center_lng: 82.2475,
    radius_km: 80,
    station_id: 'ENVIRO-001',
    hazard_types: ['flood', 'earthquake'],
    active: true,
  },
];

function distanceBand(distanceKm) {
  if (distanceKm == null || !Number.isFinite(distanceKm)) return 'unknown';
  if (distanceKm < 5) return '<5 km';
  if (distanceKm < 20) return '5-20 km';
  if (distanceKm < 50) return '20-50 km';
  if (distanceKm < 100) return '50-100 km';
  return '>100 km';
}

function alertCodeForRisk(riskLevel, hazardType = 'flood') {
  const risk = String(riskLevel || '').toUpperCase();
  if (hazardType === 'earthquake') {
    if (risk === 'CRITICAL' || risk === 'SEVERE') return 'earthquake.strong';
    if (risk === 'HIGH' || risk === 'WARNING') return 'earthquake.moderate';
    return 'earthquake.minor';
  }
  switch (risk) {
    case 'CRITICAL':
      return 'flood.critical';
    case 'HIGH':
      return 'flood.high';
    case 'MODERATE':
      return 'flood.moderate';
    default:
      return 'flood.advisory';
  }
}

/**
 * Determine whether a single alert matches a user location against configured
 * monitoring zones (no raw coordinates retained in return value).
 */
function matchAlertToLocation(alert, userCoords, zones = DEFAULT_ZONES) {
  const hasCoords =
    userCoords &&
    typeof userCoords.lat === 'number' &&
    Number.isFinite(userCoords.lat) &&
    typeof userCoords.lng === 'number' &&
    Number.isFinite(userCoords.lng);

  if (!hasCoords) {
    return {
      matched: true,
      match_reason: 'no_location_summary',
      zone_code: null,
      distance_band: 'unknown',
      note: 'Location permission not granted; returning regional summary alert only.',
    };
  }

  const hazardType = alert.hazard_type || 'flood';
  const activeZones = (Array.isArray(zones) && zones.length ? zones : DEFAULT_ZONES).filter(
    (z) => z.active !== false && (!z.hazard_types || z.hazard_types.includes(hazardType)),
  );

  // Prefer zone tied to the alert's station; otherwise check all active zones
  const stationZones = alert.station_id
    ? activeZones.filter((z) => z.station_id === alert.station_id)
    : [];
  const candidateZones = stationZones.length ? stationZones : activeZones;

  let nearest = null;
  for (const zone of candidateZones) {
    const dist = haversineKm(userCoords.lat, userCoords.lng, zone.center_lat, zone.center_lng);
    if (!nearest || dist < nearest.dist) {
      nearest = { zone, dist };
    }
    if (dist <= Number(zone.radius_km || 50)) {
      return {
        matched: true,
        match_reason: 'inside_zone',
        zone_code: zone.zone_code,
        radius_km: Number(zone.radius_km || 50),
        distance_band: distanceBand(dist),
        note: null,
      };
    }
  }

  // Earthquake alerts also match if user is within 150 km of the epicenter itself
  if (
    hazardType === 'earthquake' &&
    typeof alert.latitude === 'number' &&
    typeof alert.longitude === 'number'
  ) {
    const eqDist = haversineKm(userCoords.lat, userCoords.lng, alert.latitude, alert.longitude);
    if (eqDist <= 150) {
      return {
        matched: true,
        match_reason: 'within_radius',
        zone_code: nearest?.zone?.zone_code || null,
        distance_band: distanceBand(eqDist),
        note: null,
      };
    }
  }

  return {
    matched: false,
    match_reason: 'outside_zone',
    zone_code: nearest?.zone?.zone_code || null,
    distance_band: nearest ? distanceBand(nearest.dist) : 'unknown',
    note: 'Outside configured monitoring zone alert radius.',
  };
}

/**
 * Filter a batch of authorized recipient objects against an alert & zone.
 * Used by tests and server-side dispatch to prove nearby users receive alerts
 * while distant users outside the zone do not.
 */
function selectTargetedRecipients(alert, recipients, zones = DEFAULT_ZONES) {
  const triggeredAt = alert.triggered_at || alert.issued_at || new Date().toISOString();
  const deliveredAt = new Date().toISOString();
  const latencyMs = Math.max(0, Date.parse(deliveredAt) - Date.parse(triggeredAt));
  const selected = [];
  const excluded = [];

  for (const recipient of recipients || []) {
    const coords =
      recipient &&
      recipient.location_permission !== 'denied' &&
      recipient.location_permission !== 'ungranted' &&
      typeof recipient.lat === 'number' &&
      typeof recipient.lng === 'number'
        ? { lat: recipient.lat, lng: recipient.lng }
        : null;

    const match = matchAlertToLocation(alert, coords, zones);
    const entry = {
      user_id: recipient.user_id,
      language: recipient.language || 'en',
      match_reason: match.match_reason,
      zone_code: match.zone_code,
      distance_band: match.distance_band,
      triggered_at: triggeredAt,
      delivered_at: deliveredAt,
      latency_ms: Number.isFinite(latencyMs) ? latencyMs : 0,
      within_60s_sla: Number.isFinite(latencyMs) ? latencyMs <= 60_000 : true,
    };

    if (match.matched) {
      selected.push(entry);
    } else {
      excluded.push({ user_id: recipient.user_id, distance_band: match.distance_band, zone_code: match.zone_code });
    }
  }

  return { selected, excluded, triggered_at: triggeredAt, delivered_at: deliveredAt };
}

module.exports = {
  DEFAULT_ZONES,
  distanceBand,
  alertCodeForRisk,
  matchAlertToLocation,
  selectTargetedRecipients,
};
