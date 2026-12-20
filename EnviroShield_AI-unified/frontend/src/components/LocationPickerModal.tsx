/**
 * Full-screen map picker for the owner's sensor-location form.
 *
 * It reuses the same unified MapCanvas as the disaster map (no second map
 * implementation) and is purely a coordinate selector: the picked point is only
 * written to the database when the owner presses Save in the form behind it.
 */

import { useEffect, useState } from "react";
import { X } from "lucide-react";

import MapCanvas, {
  DEFAULT_MAP_LAYERS,
  type MapCanvasHandle,
  type MapLayers,
} from "@/components/MapCanvas";
import { BASE_ZONES, CITY, isInsideOfflineMap } from "@/data/city";
import { useOnlineStatus } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";

interface Props {
  open: boolean;
  initial: { lat: number; lng: number } | null;
  onClose: () => void;
  onPick: (lat: number, lng: number) => void;
}

/** Clean 2D parcel view: boundaries + roads + water + facilities, no 3D clutter. */
const PICKER_LAYERS: MapLayers = {
  ...DEFAULT_MAP_LAYERS,
  buildings: false,
  terrain: false,
  zoneColors: true,
  zoneBoundaries: true,
  floodedRoads: true,
  gpsLocation: false,
};

export default function LocationPickerModal({ open, initial, onClose, onPick }: Props) {
  const { t } = useI18n();
  const online = useOnlineStatus();
  const [handle, setHandle] = useState<MapCanvasHandle | null>(null);
  const [picked, setPicked] = useState<{ lat: number; lng: number } | null>(initial);

  useEffect(() => {
    if (!open) return;
    setPicked(initial);
    const id = window.setTimeout(() => {
      if (initial) handle?.focus(initial.lat, initial.lng, 15);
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
      aria-label={t("picker.title")}
      className="fixed inset-0 z-50 flex flex-col bg-background"
    >
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top))]">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
            {t("picker.kicker")}
          </p>
          <h2 className="truncate text-base font-black text-foreground">{t("picker.title")}</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("common.close")}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border text-foreground hover:bg-secondary"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0">
          <MapCanvas
            zones={BASE_ZONES}
            edges={CITY.edges}
            places={CITY.places}
            buildings={CITY.buildings}
            layers={PICKER_LAYERS}
            viewMode="2d"
            online={online}
            route={null}
            alternatives={[]}
            user={null}
            userStale={false}
            manualPin={picked}
            pickMode
            selectedPlaceId={null}
            selectedZoneId={null}
            selectedRoadId={null}
            sensors={[]}
            selectedSensorId={null}
            onPickPoint={(lat, lng) => setPicked({ lat, lng })}
            onSelectPlace={() => undefined}
            onSelectZone={() => undefined}
            onSelectRoad={() => undefined}
            onSelectSensor={() => undefined}
            handleRef={setHandle}
          />
        </div>

        <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center px-3">
          <span className="rounded-full bg-primary px-3 py-1 text-[11px] font-bold text-primary-foreground shadow-lg">
            {t("picker.tapHint")}
          </span>
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 p-3">
          <div className="pointer-events-auto rounded-2xl border border-border bg-card/95 p-3 shadow-xl backdrop-blur">
            <p className="font-mono text-[11px] text-foreground">
              {picked
                ? `${picked.lat.toFixed(5)}, ${picked.lng.toFixed(5)}`
                : t("picker.noneSelected")}
            </p>
            {picked && (
              <p className="mt-1 text-[10px] text-muted-foreground">
                {t("picker.useLocation")} ·{" "}
                {picked.lat >= 16.9 && picked.lat <= 17.04 ? "Kakinada area" : "—"}
              </p>
            )}
            {outsideMap && (
              <p className="mt-1 text-[10px] leading-relaxed text-warn">
                {t("picker.outsideMapNote")}
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!picked}
                onClick={() => {
                  if (picked) onPick(picked.lat, picked.lng);
                }}
                className="flex-1 min-w-[140px] rounded-xl bg-primary py-2.5 px-3 text-xs font-black uppercase tracking-wider text-primary-foreground disabled:opacity-40"
              >
                {t("picker.useLocation")}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-border px-3 py-2.5 text-xs font-bold text-muted-foreground"
              >
                {t("common.cancel")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
