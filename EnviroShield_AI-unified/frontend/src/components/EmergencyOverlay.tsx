import type { Place } from "@/data/city";
import type { Recommendation } from "@/lib/intelligence";
import { localizePlaceKind } from "@/lib/i18n-core";
import { useI18n } from "@/lib/i18n";
import type { Route } from "@/lib/routing";
import type { TranslationKey } from "@/lib/translations/en";

const INSTRUCTION_KEYS: TranslationKey[] = [
  "emergency.instruction1",
  "emergency.instruction2",
  "emergency.instruction3",
  "emergency.instruction4",
  "emergency.instruction5",
  "emergency.instruction6",
];

interface Props {
  recommendations: Recommendation[];
  activeRoute: Route | null;
  positionLabel: string;
  positionStale: boolean;
  /** True when a routing origin is known but no safe route could be ranked. */
  hasOrigin?: boolean;
  online: boolean;
  onSelect: (place: Place) => void;
  onExit: () => void;
}

function scoreColor(score: number) {
  if (score >= 78) return "text-risk-green";
  if (score >= 50) return "text-risk-yellow";
  return "text-risk-red";
}

export default function EmergencyOverlay({
  recommendations,
  activeRoute,
  positionLabel,
  positionStale,
  hasOrigin = false,
  online,
  onSelect,
  onExit,
}: Props) {
  const { t } = useI18n();
  return (
    <div className="glass-backdrop fixed inset-0 z-50 flex flex-col overflow-y-auto bg-background/80 backdrop-blur-xl">
      <header className="glass-taskbar flex items-center justify-between gap-3 border-b-2 border-risk-red bg-risk-red/15 px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))]">
        <div>
          <p className="label-caps text-risk-red">{t("emergency.modeActive")}</p>
          <h2 className="font-display text-2xl leading-tight">{t("emergency.headline")}</h2>
        </div>
        <button
          onClick={onExit}
          className="btn-press glass-card rounded-xl px-3.5 py-2 text-sm font-semibold uppercase tracking-wider"
        >
          {t("common.exit")}
        </button>
      </header>

      <div className="sheet-spring space-y-4 px-4 py-4">
        <section className="glass-card rounded-2xl p-3.5">
          <p className="label-caps text-muted-foreground">{t("emergency.yourPosition")}</p>
          <p className="mt-1 text-lg font-semibold">{positionLabel}</p>
          {positionStale && (
            <p className="mt-1 text-sm text-risk-yellow">{t("emergency.positionStale")}</p>
          )}
          {!online && (
            <p className="mt-1 text-sm text-muted-foreground">{t("emergency.offlineNote")}</p>
          )}
        </section>

        {activeRoute && (
          <section className="glass-card rounded-2xl border-2 border-route bg-route/10 p-3.5">
            <p className="label-caps text-muted-foreground">{t("emergency.routeSelected")}</p>
            <div className="mt-2 grid grid-cols-3 gap-2 text-center">
              <div>
                <p className={`font-display text-2xl ${scoreColor(activeRoute.safetyScore)}`}>
                  {activeRoute.safetyScore}
                </p>
                <p className="label-caps text-muted-foreground">{t("emergency.safety")}</p>
              </div>
              <div>
                <p className="font-display text-2xl">
                  {(activeRoute.distanceM / 1000).toFixed(1)} km
                </p>
                <p className="label-caps text-muted-foreground">{t("emergency.distance")}</p>
              </div>
              <div>
                <p className="font-display text-2xl">{activeRoute.walkMinutes} min</p>
                <p className="label-caps text-muted-foreground">{t("emergency.onFoot")}</p>
              </div>
            </div>
            {activeRoute.dangerousSections > 0 && (
              <p className="mt-2 text-sm text-risk-red">
                {t("emergency.dangerousSections", { count: activeRoute.dangerousSections })}
              </p>
            )}
          </section>
        )}

        <section>
          <p className="label-caps mb-2 text-muted-foreground">
            {t("emergency.nearestSafePlaces")}
          </p>
          <ul className="space-y-2">
            {recommendations.map(({ place, route }) => (
              <li key={place.id}>
                <button
                  onClick={() => onSelect(place)}
                  className="btn-press glass-card flex w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-3 text-left"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-base font-semibold">{place.name}</span>
                    <span className="label-caps text-muted-foreground">
                      {localizePlaceKind(place.kind, t)}
                      {place.isOpen === false ? ` · ${t("common.closed").toLowerCase()}` : ""}
                      {place.capacity && place.occupancy
                        ? ` · ${t("emergency.spaces", { count: place.capacity - place.occupancy })}`
                        : ""}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={`block font-display text-xl ${scoreColor(route.safetyScore)}`}>
                      {route.safetyScore}
                    </span>
                    <span className="label-caps text-muted-foreground">
                      {(route.distanceM / 1000).toFixed(1)} km
                    </span>
                  </span>
                </button>
              </li>
            ))}
            {!recommendations.length && (
              <li className="rounded-lg border border-border bg-panel p-3 text-sm text-muted-foreground">
                {hasOrigin ? t("emergency.noSafeRoute") : t("emergency.setPositionHint")}
              </li>
            )}
          </ul>
        </section>

        <section className="rounded-lg border border-border bg-panel p-3">
          <p className="label-caps text-muted-foreground">{t("emergency.services")}</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {[
              { label: t("emergency.ambulance"), num: "108" },
              { label: t("emergency.police"), num: "100" },
              { label: t("emergency.disaster"), num: "1077" },
            ].map((s) => (
              <a
                key={s.num}
                href={`tel:${s.num}`}
                className="rounded-md border border-border bg-secondary px-2 py-3 text-center"
              >
                <span className="block font-display text-2xl">{s.num}</span>
                <span className="label-caps text-muted-foreground">{s.label}</span>
              </a>
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-border bg-panel p-3">
          <p className="label-caps text-muted-foreground">{t("emergency.instructions")}</p>
          <ol className="mt-2 space-y-2 text-sm">
            {INSTRUCTION_KEYS.map((key, i) => (
              <li key={key} className="flex gap-2">
                <span className="font-display text-accent">{i + 1}</span>
                <span>{t(key)}</span>
              </li>
            ))}
          </ol>
        </section>

        <p className="pb-6 text-xs text-muted-foreground">{t("emergency.batteryNote")}</p>
      </div>
    </div>
  );
}
