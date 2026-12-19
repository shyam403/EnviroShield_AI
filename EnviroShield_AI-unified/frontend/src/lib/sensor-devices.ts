/**
 * Sensor device registry: display names, active state and the operator-entered
 * coordinates of each EnviroShield device.
 *
 * There is exactly ONE source of truth for a sensor position: the
 * `sensor_devices` table keyed by `sensor_telemetry.device_id`. A device with
 * NULL latitude/longitude is treated as "location not published" and stays off
 * the map — no fallback position, no phone GPS, no shared default coordinate.
 *
 * Writes are owner-only. The database enforces this with RLS (`is_owner()`), so
 * a viewer that bypasses the UI is still refused; the UI check below is only a
 * convenience.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase-config";
import { STALE_AFTER_MS, type RealtimeStatus, type TelemetryPhase } from "./cloud-telemetry";
import type { SensorTelemetry } from "./sync";

/**
 * What a registered device actually is. EnviroShield currently runs on
 * simulations only: nothing is registered as `physical` until real hardware is
 * installed and surveyed, and the database enforces the distinction.
 */
export type SensorDeviceType = "simulated" | "physical";

export const DEVICE_TYPE_LABEL: Record<SensorDeviceType, string> = {
  simulated: "SIMULATED DEVICE",
  physical: "PHYSICAL DEVICE",
};

export const DEVICE_TYPE_SHORT: Record<SensorDeviceType, string> = {
  simulated: "SIMULATED",
  physical: "PHYSICAL",
};

/** Missing/unknown typing is always treated as simulated, never as hardware. */
export function deviceTypeOf(
  device:
    | {
        device_type?: string | null;
      }
    | null
    | undefined,
): SensorDeviceType {
  return device?.device_type === "physical" ? "physical" : "simulated";
}

export interface SensorDevice {
  device_id: string;
  display_name: string;
  device_type: SensorDeviceType;
  is_demo_location: boolean;
  latitude: number | null;
  longitude: number | null;
  location_description: string | null;
  is_active: boolean;
  last_location_at: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}

export interface SensorRegistry {
  devices: SensorDevice[];
  loading: boolean;
  error: string | null;
  /** True when the migration that creates `sensor_devices` has not been applied. */
  missingRegistry: boolean;
  realtime: RealtimeStatus;
  refresh: () => Promise<void>;
}

export const SENSOR_DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const SENSOR_REGISTRY_MIGRATION =
  "supabase/migrations/20261204090000_sensor_device_locations.sql";

export const SENSOR_DEVICE_TYPES_MIGRATION =
  "supabase/migrations/20261205120000_sensor_device_types.sql";

/** PostgREST/Postgres errors that mean "the registry table is not installed yet". */
export function isMissingRegistryError(message: string | null, code?: string | null): boolean {
  if (code === "42P01" || code === "PGRST205") return true;
  if (!message) return false;
  const text = message.toLowerCase();
  return (
    text.includes("schema cache") ||
    (text.includes("sensor_devices") && text.includes("does not exist"))
  );
}

export function validateDeviceId(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "Device ID is required.";
  if (!SENSOR_DEVICE_ID_PATTERN.test(trimmed)) {
    return "Use 1–128 characters: letters, digits, dot, dash, underscore or colon.";
  }
  return null;
}

export function validateDisplayName(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "Display name is required.";
  if (trimmed.length > 80) return "Keep the display name to 80 characters or fewer.";
  return null;
}

export function validateDescription(value: string): string | null {
  if (value.trim().length > 280) return "Keep the description to 280 characters or fewer.";
  return null;
}

/** Parses one coordinate, rejecting blanks, text and out-of-range values. */
export function parseCoordinate(
  raw: string,
  kind: "latitude" | "longitude",
): { value: number | null; error: string | null } {
  const text = raw.trim();
  if (!text) return { value: null, error: null };
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) {
    return { value: null, error: `Use a plain decimal number for ${kind}.` };
  }
  const value = Number(text);
  if (!Number.isFinite(value)) return { value: null, error: `${kind} is not a number.` };
  const limit = kind === "latitude" ? 90 : 180;
  if (value < -limit || value > limit) {
    return { value: null, error: `${kind} must be between -${limit} and ${limit}.` };
  }
  return { value, error: null };
}

export interface SensorDeviceInput {
  device_id: string;
  display_name: string;
  device_type: SensorDeviceType;
  is_demo_location: boolean;
  latitude: number | null;
  longitude: number | null;
  location_description: string | null;
  is_active: boolean;
}

export interface DeviceSaveResult {
  error: string | null;
  device: SensorDevice | null;
}

const FORBIDDEN_MESSAGE =
  "Not saved: this account is not allowed to change sensor locations. Only an owner can.";

function friendlyWriteError(message: string, code?: string | null): string {
  if (code === "42501" || message.toLowerCase().includes("row-level security")) {
    return FORBIDDEN_MESSAGE;
  }
  if (code === "23505") return "A device with that ID is already registered.";
  if (code === "42703") {
    return `The device typing columns are not installed yet. Apply ${SENSOR_DEVICE_TYPES_MIGRATION}.`;
  }
  if (code === "23514") return `Rejected by the database: ${message}`;
  if (isMissingRegistryError(message, code)) {
    return `The sensor location registry is not installed yet. Apply ${SENSOR_REGISTRY_MIGRATION}.`;
  }
  return message;
}

/** Inserts or updates one device row. RLS rejects this for non-owners. */
export async function saveSensorDevice(
  input: SensorDeviceInput,
  { isNew }: { isNew: boolean },
): Promise<DeviceSaveResult> {
  if (!isSupabaseConfigured) {
    return { error: "Supabase is not configured on this build.", device: null };
  }

  const payload = {
    display_name: input.display_name.trim(),
    device_type: input.device_type,
    is_demo_location: input.is_demo_location,
    latitude: input.latitude,
    longitude: input.longitude,
    location_description: input.location_description?.trim()
      ? input.location_description.trim()
      : null,
    is_active: input.is_active,
  };

  const query = isNew
    ? supabase
        .from("sensor_devices")
        .insert({ device_id: input.device_id.trim(), ...payload })
        .select("*")
        .maybeSingle()
    : supabase
        .from("sensor_devices")
        .update(payload)
        .eq("device_id", input.device_id)
        .select("*")
        .maybeSingle();

  const { data, error } = await query;

  if (error) return { error: friendlyWriteError(error.message, error.code), device: null };

  // RLS-filtered UPDATE/DELETE returns zero rows without an error: treat that as
  // a refusal instead of reporting a silent success.
  if (!data) {
    return {
      error: isNew
        ? "Not saved: the database returned no row. Check your owner role and the device ID."
        : FORBIDDEN_MESSAGE,
      device: null,
    };
  }

  return { error: null, device: data as SensorDevice };
}

export function deviceAgeMs(
  telemetry: SensorTelemetry | null | undefined,
  now: number,
): number | null {
  if (!telemetry?.created_at) return null;
  const created = Date.parse(telemetry.created_at);
  if (!Number.isFinite(created)) return null;
  return Math.max(0, now - created);
}

/** live / simulation / stale / offline / waiting for one device's latest row. */
export function devicePhase(
  telemetry: SensorTelemetry | null | undefined,
  { online, now }: { online: boolean; now: number },
): TelemetryPhase {
  if (!online) return "offline";
  if (!telemetry) return "waiting";
  const age = deviceAgeMs(telemetry, now);
  if (age === null || age > STALE_AFTER_MS) return "stale";
  return telemetry.simulation === false ? "live" : "simulation";
}

/**
 * One snapshot fetch + one Realtime channel for the whole registry. Edits arrive
 * live for both owner and viewer accounts; reconnects re-fetch instead of
 * polling.
 */
export function useSensorDevices({
  enabled = true,
  online,
}: {
  enabled?: boolean;
  online: boolean;
}): SensorRegistry {
  const [devices, setDevices] = useState<SensorDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missingRegistry, setMissingRegistry] = useState(false);
  const [realtime, setRealtime] = useState<RealtimeStatus>("connecting");
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);

  const refresh = useCallback(async () => {
    // Coalesce bursts (reconnect + visibility + manual refresh) into one query.
    if (!enabled || !isSupabaseConfigured || inFlightRef.current) return;
    inFlightRef.current = true;
    setLoading(true);
    const { data, error: queryError } = await supabase
      .from("sensor_devices")
      .select("*")
      .order("display_name", { ascending: true });
    inFlightRef.current = false;

    if (queryError) {
      setMissingRegistry(isMissingRegistryError(queryError.message, queryError.code));
      setError(queryError.message);
      setLoading(false);
      return;
    }

    setMissingRegistry(false);
    setError(null);
    setDevices((data ?? []) as SensorDevice[]);
    setLoading(false);
  }, [enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh, online]);

  useEffect(() => {
    // Subscribing to a table that has no rows or does not exist yet makes the
    // Realtime client retry, and every retry used to re-trigger a snapshot
    // query. While the migration is not applied there is nothing to subscribe
    // to, so skip the channel entirely and re-evaluate once it appears.
    if (!enabled || !isSupabaseConfigured || missingRegistry) {
      setRealtime("disconnected");
      return;
    }

    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | undefined;

    const scheduleRefresh = () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void refresh();
      }, 250);
    };

    void (async () => {
      // Realtime RLS uses the token that joins the channel.
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      const token = data.session?.access_token;
      if (token) {
        await supabase.realtime.setAuth(token);
        if (cancelled) return;
      }

      channel = supabase
        .channel("sensor_devices:registry")
        .on("postgres_changes", { event: "*", schema: "public", table: "sensor_devices" }, () =>
          scheduleRefresh(),
        )
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            setRealtime("subscribed");
            void refresh();
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setRealtime("disconnected");
          } else {
            setRealtime("connecting");
          }
        });
    })();

    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (channel) void supabase.removeChannel(channel);
    };
  }, [enabled, missingRegistry, refresh]);

  return { devices, loading, error, missingRegistry, realtime, refresh };
}
