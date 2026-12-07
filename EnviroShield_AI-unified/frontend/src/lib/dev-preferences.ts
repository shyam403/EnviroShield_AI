/**
 * Owner-only developer preferences.
 *
 * These are display preferences stored on the device, never a permission
 * source: the database decides what an account may write. Sensor Control only
 * renders when the signed-in account is confirmed as owner by the server, so a
 * viewer that forces this flag on still gets a read-only dashboard and is still
 * rejected by `owner_set_telemetry`.
 */

const SENSOR_CONTROL_KEY = "enviroshield_dev_sensor_control";

/** Sensor Control is off until the owner explicitly enables it. */
export function readSensorControlEnabled(): boolean {
  try {
    return localStorage.getItem(SENSOR_CONTROL_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeSensorControlEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SENSOR_CONTROL_KEY, enabled ? "true" : "false");
  } catch {
    // Storage unavailable (private mode): the setting simply does not persist.
  }
}
