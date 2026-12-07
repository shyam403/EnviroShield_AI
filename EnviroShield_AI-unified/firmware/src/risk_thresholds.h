#ifndef ENVIROSHIELD_RISK_THRESHOLDS_H
#define ENVIROSHIELD_RISK_THRESHOLDS_H

/* GENERATED FILE - DO NOT EDIT BY HAND. */
/* Source of truth: shared/risk_thresholds.json (version 1) */
/* Regenerate with: node scripts/gen_risk_thresholds.mjs */
/* spec-sha256: a2278ac71b8ef4e6e68a4db0637368e6cb99137417f1371cd657b0cd43c63047 */

#define RISK_SPEC_VERSION 1
#define RISK_SPEC_SHA256 "a2278ac71b8ef4e6e68a4db0637368e6cb99137417f1371cd657b0cd43c63047"

/* Flood: clearance in cm, lower is worse. */
#define RISK_FLOOD_CRITICAL_MAX 8
#define RISK_FLOOD_HIGH_MAX 12
#define RISK_FLOOD_MEDIUM_MAX 20

/* Air quality: percent purity, lower is worse. -1 means no critical band. */
#define RISK_AIR_CRITICAL_MAX -1
#define RISK_AIR_HIGH_MAX 54
#define RISK_AIR_MEDIUM_MAX 69

/* Water quality: percent purity, lower is worse. -1 means no critical band. */
#define RISK_WATER_CRITICAL_MAX -1
#define RISK_WATER_HIGH_MAX 64
#define RISK_WATER_MEDIUM_MAX 79

/* Earthquake: seismic index, higher is worse. */
#define RISK_EARTHQUAKE_HIGH_MIN 25
#define RISK_EARTHQUAKE_MEDIUM_MIN 18

#endif /* ENVIROSHIELD_RISK_THRESHOLDS_H */
