import assert from "node:assert/strict";
import test from "node:test";

import {
  SOS_TRACKING_DURATION_MS,
  SOS_UPDATE_COUNT,
  SOS_UPDATE_INTERVAL_MS,
  isSosTrackingExpired,
} from "./sos-tracking.ts";

test("SOS tracking updates every 30 seconds for 15 minutes", () => {
  assert.equal(SOS_UPDATE_INTERVAL_MS, 30_000);
  assert.equal(SOS_TRACKING_DURATION_MS, 15 * 60_000);
  assert.equal(SOS_UPDATE_COUNT, 30);
});

test("SOS tracking expires only at the 15-minute boundary", () => {
  const startedAt = 1000;
  assert.equal(isSosTrackingExpired(startedAt, startedAt + SOS_TRACKING_DURATION_MS - 1), false);
  assert.equal(isSosTrackingExpired(startedAt, startedAt + SOS_TRACKING_DURATION_MS), true);
});
