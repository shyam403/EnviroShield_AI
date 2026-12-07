/**
 * Full-screen map picker for the owner's sensor-location form.
 *
 * It reuses the same offline MapCanvas as the disaster map (no second map
 * implementation) and is purely a coordinate selector: the picked point is only
 * written to the database when the owner presses Save in the form behind it.
 */

import { useEffect, useState } from "react";
import { X } from "lucide-react";

import MapCanvas, { type HazardLayers, type MapCanvasHandle } from "@/components/MapCanvas";
import { BASE_ZONES, CITY, isInsideOfflineMap } from "@/data/city";

interface Props {
  open: boolean;
  initial: { lat: number; lng: number } | null;
  onClose: () => void;
  onPick: (lat: number, lng: number) => void;
}

const PICKER_LAYERS: HazardLayers = {
  flood: true,
  seismic: false,
  air: false,
  water: false,
  shelters: true,
  closures: true,
  sensors: false,
};

export default function LocationPickerModal({ open, initial, onClose, onPick }: Props) {
  const [handle, setHandle] = useState<MapCanvasHandle | null>(null);
  const [picked, setPicked] = useState<{ lat: number; lng: number } | null>(initial);

  useEffect(() => {
    if (!open) return;
    setPicked(initial);
    const id = window.setTimeout(() => {
      if (initial) handle?.focus(initial.lat, initial.lng, 4);
      else handle?.reset();
    }, 80);
    return () => window.clearTimeout(id);
  }, [open, initial, handle]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const outsideMap = picked != null && !isInsideOfflineMap(picked);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pick sensor location on the map"
      className="fixed inset-0 z-50 flex flex-col bg-background"
    >
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top))]">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
            Sensor location
          </p>
          <h2 className="truncate text-base font-black text-foreground">
            Tap the map to place the device
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close map picker"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border text-foreground hover:bg-secondary"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="relative min-h-0 flex-1">
        <MapCanvas
          zones={BASE_ZONES}
          edges={CITY.edges}
          nodeById={CITY.nodeById}
          buildings={CITY.buildings}
          places={CITY.places}
          closures={[]}
          layers={PICKER_LAYERS}
          mapStyle="standard"
          route={null}
          alternatives={[]}
          user={null}
          userStale={false}
          manualPin={picked}
          pickMode
          selectedPlaceId={null}
          selectedZoneId={null}
          selectedClosureId={null}
          sensors={[]}
          selectedSensorId={null}
          lowMotion={false}
          onPickPoint={(lat, lng) => setPicked({ lat, lng })}
          onSelectPlace={() => undefined}
          onSelectZone={() => undefined}
          onSelectClosure={() => undefined}
          onSelectSensor={() => undefined}
          handleRef={setHandle}
        />

        <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center px-3">
          <span className="rounded-full bg-primary px-3 py-1 text-[11px] font-bold text-primary-foreground shadow-lg">
            Tap anywhere on the map
          </span>
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 p-3">
          <div className="pointer-events-auto rounded-2xl border border-border bg-card/95 p-3 shadow-xl backdrop-blur">
            <p className="font-mono text-[11px] text-foreground">
              {picked
                ? `${picked.lat.toFixed(5)}, ${picked.lng.toFixed(5)}`
                : "No position selected"}
            </p>
            {outsideMap && (
              <p className="mt-1 text-[10px] leading-relaxed text-warn">
                This point is outside the offline map extent, so the marker will not be visible on
                the disaster map. Coordinates are still saved as entered.
              </p>
            )}
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={!picked}
                onClick={() => {
                  if (picked) onPick(picked.lat, picked.lng);
                }}
                className="flex-1 rounded-xl bg-primary py-2.5 text-xs font-black uppercase tracking-wider text-primary-foreground disabled:opacity-40"
              >
                Use this location
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-border px-3 py-2.5 text-xs font-bold text-muted-foreground"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
