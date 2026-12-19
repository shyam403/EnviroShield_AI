/**
 * Client-only loader for the Leaflet + OpenStreetMap map.
 *
 * Leaflet reads `window` and `document` as soon as its module loads, so it must
 * never be imported during server rendering. The dynamic import starts inside a
 * browser-only effect, the panel shows a loading state meanwhile, and a failed
 * load (offline phone, missing chunk) shows a retry state instead of breaking
 * the dashboard — the offline SVG map stays available above.
 */

import { Loader2, Map as MapIcon, RefreshCw } from "lucide-react";
import { useEffect, useState, type ComponentType } from "react";

import type { OsmMapProps } from "@/components/OsmMapCanvas";
import { useI18n } from "@/lib/i18n";

type OsmMapComponent = ComponentType<OsmMapProps>;

export default function StreetMap(props: OsmMapProps) {
  const { t } = useI18n();
  const [MapComponent, setMapComponent] = useState<OsmMapComponent | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    import("@/components/OsmMapCanvas")
      .then((module) => {
        if (!cancelled) setMapComponent(() => module.default);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (failed) {
    return (
      <div
        className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[var(--map-bg)] p-6 text-center"
        role="alert"
      >
        <MapIcon className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
        <p className="text-sm font-bold text-foreground">{t("map.streetLoadFailed")}</p>
        <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
          {t("map.tilesErrorBody")}
        </p>
        <button
          type="button"
          onClick={() => {
            setFailed(false);
            setAttempt((count) => count + 1);
          }}
          className="mt-1 inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-[11px] font-bold text-foreground hover:bg-secondary"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t("common.retry")}
        </button>
      </div>
    );
  }

  if (!MapComponent) {
    return (
      <div
        className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[var(--map-bg)] p-6 text-center"
        role="status"
      >
        <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
        <p className="text-xs font-semibold text-muted-foreground">{t("map.streetLoading")}</p>
      </div>
    );
  }

  return <MapComponent {...props} />;
}
