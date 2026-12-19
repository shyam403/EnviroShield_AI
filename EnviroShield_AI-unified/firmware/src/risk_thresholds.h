#ifndef ENVIROSHIELD_RISK_THRESHOLDS_H
#define ENVIROSHIELD_RISK_THRESHOLDS_H

/* GENERATED FILE - DO NOT EDIT BY HAND. */
/* Source of truth: shared/risk_thresholds.json (version 2) */
/* Regenerate with: node scripts/gen_risk_thresholds.mjs */
/* spec-sha256: d6ce31f2b00a522251ff722c056c5f7948dbbeb6deb4f9b1b20f595353ace017 */

#define RISK_SPEC_VERSION 2
#define RISK_SPEC_SHA256 "d6ce31f2b00a522251ff722c056c5f7948dbbeb6deb4f9b1b20f595353ace017"

/* Flood river water level in metres, higher is worse.
 * CONFIGURABLE LOCAL OPERATIONAL THRESHOLDS - not official danger levels. */
#define RISK_FLOOD_CRITICAL_MIN 8.00
#define RISK_FLOOD_HIGH_MIN 6.00
#define RISK_FLOOD_MODERATE_MIN 4.50
#define RISK_FLOOD_LOW_MIN 3.00

#endif /* ENVIROSHIELD_RISK_THRESHOLDS_H */
