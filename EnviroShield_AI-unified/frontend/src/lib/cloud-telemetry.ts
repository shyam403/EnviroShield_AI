/**
 * Live flood telemetry from Supabase (`flood_telemetry` table).
 *
 * One snapshot on start, a Realtime subscription for every new row, and a
 * snapshot re-fetch whenever the socket reconnects or the app comes back
 * online/foreground, so an event missed while offline is never lost.
 *
 * Also tracks `previousTelemetry` so river rise rate can be computed from
 * consecutive rows when the incoming payload omits it.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase-config";
import { saveLocal } from "./local-cache";
import type { SensorTelemetry } from "./sync";

export const TELEMETRY_STATION_ID = "ENVIRO-001";
/** Backwards-compatible alias used by older components. */
export const TELEMETRY_DEVICE_ID = TELEMETRY_STATION_ID;
export const STALE_AFTER_MS = 2 * 60 * 1000;

export type TelemetryPhase = "live" | "simulation" | "stale" | "offline" | "waiting";
export type RealtimeStatus = "connecting" | "subscribed" | "disconnected";

/** Where the displayed reading came from. Only `physical` is a real sensor. */
export type TelemetrySourceKind = "physical" | "cloud-simulation" | "renode-simulation" | "unknown";

export const SOURCE_KIND_LABEL: Record<TelemetrySourceKind, string> = {
  physical: "PHYSICAL STATION",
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
  previousTelemetry: SensorTelemetry | null;
  phase: TelemetryPhase;
  ageMs: number | null;
  realtime: RealtimeStatus;
  error: string | null;
  /** Newest row per station_id, for the station markers on the map. */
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
  const [telemetry, setTelemetry] = useState<SensorTelemetry | null>(null);
  const [previousTelemetry, setPreviousTelemetry] = useState<SensorTelemetry | null>(null);
  const [byStation, setByStation] = useState<Record<string, SensorTelemetry>>({});
  const [realtime, setRealtime] = useState<RealtimeStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(() => Date.now());
  const [confirmed, setConfirmed] = useState(false);
  const latestRef = useRef<SensorTelemetry | null>(telemetry);

  const applyRow = useCallback((row: SensorTelemetry | null) => {
    if (!row || !row.created_at || !row.station_id) return;

    setByStation((previous) => {
      const current = previous[row.station_id];
      if (current && Date.parse(current.created_at) >= Date.parse(row.created_at)) return previous;
      return { ...previous, [row.station_id]: row };
    });

    if (row.station_id !== TELEMETRY_STATION_ID) return;

    const current = latestRef.current;
    if (current && Date.parse(row.created_at) < Date.parse(current.created_at)) return;
    if (
      current &&
      current.id !== row.id &&
      Date.parse(row.created_at) > Date.parse(current.created_at)
    ) {
      setPreviousTelemetry(current);
    }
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
        .from("flood_telemetry")
        .select("*")
        .eq("station_id", TELEMETRY_STATION_ID)
        .order("created_at", { ascending: false })
        .limit(2),
      supabase
        .from("flood_telemetry")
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
        if (!row?.station_id || !row.created_at) continue;
        const current = newest[row.station_id];
        if (!current || Date.parse(row.created_at) > Date.parse(current.created_at)) {
          newest[row.station_id] = row;
        }
      }
      setByStation((previous) => {
        const merged = { ...previous };
        for (const [stationId, row] of Object.entries(newest)) {
          const current = merged[stationId];
          if (!current || Date.parse(row.created_at) >= Date.parse(current.created_at)) {
            merged[stationId] = row;
          }
        }
        return merged;
      });
    }

    const rows = (primaryRes.data as SensorTelemetry[] | null) ?? [];
    const row = rows[0] ?? null;
    if (rows[1]) {
      setPreviousTelemetry(rows[1]);
    }
    if (row) {
      applyRow(row);
      return;
    }
    latestRef.current = null;
    setConfirmed(false);
    setPreviousTelemetry(null);
    setTelemetry(null);
    saveLocal(TELEMETRY_CACHE_KEY, null);
  }, [applyRow]);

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
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      const token = data.session?.access_token;
      if (token) {
        await supabase.realtime.setAuth(token);
        if (cancelled) return;
      }

      channel = supabase
        .channel("flood_telemetry:fleet")
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "flood_telemetry" },
          (payload) => applyRow(payload.new as SensorTelemetry),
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
  else if (!confirmed) phase = "stale";
  else if (telemetry.simulation === false) phase = "live";
  else phase = "simulation";

  return {
    telemetry,
    previousTelemetry,
    phase,
    ageMs,
    realtime,
    error,
    refresh,
    accept: applyRow,
    latestByDevice: byStation,
  };
}

export const TELEMETRY_PHASE_LABEL: Record<TelemetryPhase, string> = {
  live: "Live Telemetry",
  simulation: "Simulation Live",
  stale: "Telemetry Stale",
  offline: "Offline",
  waiting: "Waiting for Data",
};
