export const SOS_UPDATE_INTERVAL_MS = 30_000;
export const SOS_TRACKING_DURATION_MS = 15 * 60_000;
export const SOS_UPDATE_COUNT = SOS_TRACKING_DURATION_MS / SOS_UPDATE_INTERVAL_MS;

export function isSosTrackingExpired(startedAt: number, now: number): boolean {
  return now - startedAt >= SOS_TRACKING_DURATION_MS;
}
