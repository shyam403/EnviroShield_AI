/**
 * Live telemetry from Supabase.
 *
 * One snapshot on start, a Realtime subscription for every new row, and a
 * snapshot re-fetch whenever the socket reconnects or the app comes back
 * online/foreground, so an event missed while offline is never lost.
 *
 * Nothing here invents a reading: when there is no row, the state is
 * "waiting"; a cached row is only shown as STALE/OFFLINE with its real age.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase-config";
import { saveLocal } from "./local-cache";
import type { SensorTelemetry } from "./sync";

export const TELEMETRY_DEVICE_ID = "ENVIRO-001";
export const STALE_AFTER_MS = 2 * 60 * 1000;

export type TelemetryPhase = "live" | "simulation" | "stale" | "offline" | "waiting";
export type RealtimeStatus = "connecting" | "subscribed" | "disconnected";

/** Where the displayed reading came from. Only `physical` is a real sensor. */
export type TelemetrySourceKind = "physical" | "cloud-simulation" | "renode-simulation" | "unknown";

export const SOURCE_KIND_LABEL: Record<TelemetrySourceKind, string> = {
  physical: "PHYSICAL SENSOR",
  "cloud-simulation": "CLOUD SIMULATION",
  "renode-simulation": "RENODE SIMULATION",
  unknown: "UNKNOWN SOURCE",
};

export function sourceKindOf(telemetry: SensorTelemetry | null): TelemetrySourceKind {
  switch (telemetry?.source) {
    case "cloud-simulation":
      return "cloud-simulation";
    case "renode-simulation":
    case "renode":
      return "renode-simulation";
    case "device":
      return "physical";
    default:
      return "unknown";
  }
}

const TELEMETRY_CACHE_KEY = "telemetry";

export interface CloudTelemetry {
  telemetry: SensorTelemetry | null;
  phase: TelemetryPhase;
  ageMs: number | null;
  realtime: RealtimeStatus;
  error: string | null;
  /** Newest row per device_id, for the sensor markers on the map. */
  latestByDevice: Record<string, SensorTelemetry>;
  refresh: () => Promise<void>;
  /** Apply a row the caller just wrote, so the writer updates immediately. */
  accept: (row: SensorTelemetry | null) => void;
}

export function useCloudTelemetry({
  online,
  enabled = true,
}: {
  online: boolean;
  enabled?: boolean;
}): CloudTelemetry {
  // Start with nothing: a cached row is never shown until the cloud confirms it.
  const [telemetry, setTelemetry] = useState<SensorTelemetry | null>(null);
  // Newest row per device, from the same stream. This is what the map plots.
  const [byDevice, setByDevice] = useState<Record<string, SensorTelemetry>>({});
  const [realtime, setRealtime] = useState<RealtimeStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(() => Date.now());
  // A cached row is not evidence of a live feed: only a row confirmed by the
  // cloud (snapshot or Realtime event) may be labelled LIVE/SIMULATION.
  const [confirmed, setConfirmed] = useState(false);
  const latestRef = useRef<SensorTelemetry | null>(telemetry);

  const applyRow = useCallback((row: SensorTelemetry | null) => {
    if (!row || !row.created_at) return;

    // One subscription feeds both the dashboard and the fleet map: every
    // device's newest row is kept here, and only the primary device changes
    // the dashboard reading.
    setByDevice((previous) => {
      const current = previous[row.device_id];
      if (current && Date.parse(current.created_at) >= Date.parse(row.created_at)) return previous;
      return { ...previous, [row.device_id]: row };
    });

    if (row.device_id !== TELEMETRY_DEVICE_ID) return;

    const current = latestRef.current;
    // Ignore out-of-order deliveries: the newest row always wins.
    if (current && Date.parse(row.created_at) < Date.parse(current.created_at)) return;
    latestRef.current = row;
    setConfirmed(true);
    setTelemetry(row);
    saveLocal(TELEMETRY_CACHE_KEY, row);
  }, []);

  const refresh = useCallback(async () => {
    if (!isSupabaseConfigured) {
      setError("Supabase is not configured.");
      return;
    }
    const [primaryRes, fleetRes] = await Promise.all([
      supabase
        .from("sensor_telemetry")
        .select("*")
        .eq("device_id", TELEMETRY_DEVICE_ID)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      // A single small snapshot for the fleet: no per-device queries.
      supabase
        .from("sensor_telemetry")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(120),
    ]);

    if (primaryRes.error) {
      setError(primaryRes.error.message);
      return;
    }
    setError(null);

    if (!fleetRes.error && fleetRes.data) {
      const newest: Record<string, SensorTelemetry> = {};
      for (const row of fleetRes.data as SensorTelemetry[]) {
        if (!row?.device_id || !row.created_at) continue;
        const current = newest[row.device_id];
        if (!current || Date.parse(row.created_at) > Date.parse(current.created_at)) {
          newest[row.device_id] = row;
        }
      }
      setByDevice((previous) => {
        const merged = { ...previous };
        for (const [deviceId, row] of Object.entries(newest)) {
          const current = merged[deviceId];
          if (!current || Date.parse(row.created_at) >= Date.parse(current.created_at)) {
            merged[deviceId] = row;
          }
        }
        return merged;
      });
    }

    const row = (primaryRes.data as SensorTelemetry | null) ?? null;
    if (row) {
      applyRow(row);
      return;
    }
    // The cloud has no telemetry: drop any cached reading so the dashboard
    // shows WAITING/`--` instead of presenting stale data as a live feed.
    latestRef.current = null;
    setConfirmed(false);
    setTelemetry(null);
    saveLocal(TELEMETRY_CACHE_KEY, null);
  }, [applyRow]);

  // Initial snapshot + reconnect snapshots.
  useEffect(() => {
    if (!enabled || !isSupabaseConfigured) return;
    void refresh();
  }, [enabled, online, refresh]);

  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => setTick(Date.now()), 5000);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        setTick(Date.now());
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled || !isSupabaseConfigured) {
      setRealtime("disconnected");
      return;
    }

    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | undefined;

    void (async () => {
      // Realtime RLS evaluates the token used to join the channel. Publish the
      // signed-in access token first: joining with the anon key makes every
      // row_change silently filtered out.
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      const token = data.session?.access_token;
      if (token) {
        await supabase.realtime.setAuth(token);
        if (cancelled) return;
      }

      channel = supabase
        .channel(`sensor_telemetry:fleet`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "sensor_telemetry",
          },
          (payload) => applyRow(payload.new as SensorTelemetry),
        )
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            setRealtime("subscribed");
            // Re-fetch on every (re)subscribe to close any gap while offline.
            void refresh();
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setRealtime("disconnected");
          } else {
            setRealtime("connecting");
          }
        });
    })();

    return () => {
      cancelled = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [enabled, applyRow, refresh]);

  const createdMs = telemetry ? Date.parse(telemetry.created_at) : NaN;
  const ageMs = Number.isFinite(createdMs) ? Math.max(0, tick - createdMs) : null;

  let phase: TelemetryPhase;
  if (!enabled || !isSupabaseConfigured || !online) phase = "offline";
  else if (!telemetry || ageMs === null) phase = "waiting";
  else if (ageMs > STALE_AFTER_MS) phase = "stale";
  // A cached row that the cloud has not confirmed yet is stale, never "live".
  else if (!confirmed) phase = "stale";
  else if (telemetry.simulation === false) phase = "live";
  else phase = "simulation";

  return {
    telemetry,
    phase,
    ageMs,
    realtime,
    error,
    refresh,
    accept: applyRow,
    latestByDevice: byDevice,
  };
}

export const TELEMETRY_PHASE_LABEL: Record<TelemetryPhase, string> = {
  live: "Live Telemetry",
  simulation: "Simulation Live",
  stale: "Telemetry Stale",
  offline: "Offline",
  waiting: "Waiting for Data",
};
