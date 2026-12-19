import { ArrowRight, Bot, Building2, CloudRain, MapPin, Waves } from "lucide-react";

import type {
  EventReplay,
  LocationsResponse,
  MetadataResponse,
  RiskLevel,
} from "@/lib/risk-prediction";
import { eventShortName, formatNumber, riskTone } from "@/lib/risk-ui";

export interface RiskLocationsPanelProps {
  metadata: MetadataResponse | null;
  locationsData: LocationsResponse | null;
  selectedLocationId: string | null;
  onSelectLocation: (locationId: string) => void;
  onOpenOverview: () => void;
  onOpenMap: () => void;
  onOpenAssistant: (question?: string) => void;
}

function ReplayRow({ replay }: { replay: EventReplay }) {
  const peakTone = riskTone(replay.peak_risk_level);
  const meanTone = riskTone(replay.mean_risk_level);
  return (
    <tr className="border-t border-border/70 align-top">
      <td className="py-2 pr-2">
        <p className="text-[11px] font-bold text-foreground">{eventShortName(replay.event_id)}</p>
        <p className="text-[9.5px] text-muted-foreground">
          {replay.start_date} to {replay.end_date}
        </p>
      </td>
      <td className="px-2 py-2">
        <p className="text-[10.5px] font-semibold text-foreground">{replay.peak_date}</p>
        <p className="text-[9.5px] text-muted-foreground">
          {formatNumber(replay.peak_day_rain_7d_mm, 1)} mm rain in 7 days
        </p>
      </td>
      <td className="px-2 py-2">
        <span className={`inline-flex rounded-full border px-2 py-0.5 text-[9.5px] font-bold ${peakTone.badge}`}>
          {replay.peak_risk_level} · {replay.peak_probability_percent.toFixed(1)}%
        </span>
        <p className="mt-1 text-[9.5px] text-muted-foreground">Peak model estimate</p>
      </td>
      <td className="px-2 py-2">
        <span className={`inline-flex rounded-full border px-2 py-0.5 text-[9.5px] font-bold ${meanTone.badge}`}>
          {replay.mean_risk_level} · {replay.mean_probability_percent.toFixed(1)}%
        </span>
        <p className="mt-1 text-[9.5px] text-muted-foreground">Mean over event days</p>
      </td>
      <td className="hidden px-2 py-2 text-right text-[10.5px] font-semibold text-foreground sm:table-cell">
        {formatNumber(replay.river_discharge_on_peak_day_m3s, 0)} m³/s
      </td>
    </tr>
  );
}

export default function RiskLocationsPanel({
  metadata,
  locationsData,
  selectedLocationId,
  onSelectLocation,
  onOpenOverview,
  onOpenMap,
  onOpenAssistant,
}: RiskLocationsPanelProps) {
  const locations = locationsData?.locations ?? [];
  const selectedLocation = locations.find((item) => item.id === selectedLocationId) ?? locations[0] ?? null;
  const ranked = [...locations].sort((a, b) => {
    if (a.data_status !== "ok" && b.data_status !== "ok") return a.name.localeCompare(b.name);
    if (a.data_status !== "ok") return 1;
    if (b.data_status !== "ok") return -1;
    return (b.today?.flood_probability ?? 0) - (a.today?.flood_probability ?? 0);
  });
  const counts = locationsData?.risk_level_counts ?? { Low: 0, Moderate: 0, High: 0, Critical: 0 };
  const totalOk = locations.filter((item) => item.data_status === "ok").length;

  return (
    <div className="space-y-5">
      <section className="rounded-3xl border border-border bg-card p-4 shadow-sm">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-safe">Location-wise vulnerability</p>
        <h2 className="mt-0.5 text-lg font-black tracking-tight text-foreground">
          Town flood-risk estimates across the East Godavari study area
        </h2>
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          {metadata?.study_area ?? locationsData?.study_area}. {locationsData?.study_area_note ?? metadata?.study_area_note}
        </p>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="rounded-2xl border border-border bg-background/60 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">How town estimates differ</p>
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
              {locationsData?.model_scope_note ?? metadata?.model_scope_note}
            </p>
          </div>
          <div className="rounded-2xl border border-border bg-background/60 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Today&apos;s distribution</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {(["Low", "Moderate", "High", "Critical"] as RiskLevel[]).map((level) => (
                <span
                  key={level}
                  className={`rounded-full border px-2.5 py-1 text-[10px] font-bold ${riskTone(level).badge}`}
                >
                  {level}: {counts[level]}
                </span>
              ))}
            </div>
            <p className="mt-1.5 text-[10px] text-muted-foreground">
              {totalOk} of {locations.length} towns have complete live forecast inputs.
            </p>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {ranked.map((location) => {
          const today = location.data_status === "ok" ? location.today : null;
          const tone = riskTone(today?.risk_level ?? null);
          const selected = selectedLocation?.id === location.id;
          const replayPeak = location.historical_replay_peak;
          return (
            <article
              key={location.id}
              className={`flex flex-col rounded-3xl border p-4 shadow-sm transition ${
                selected ? "border-primary/60 bg-primary/5 ring-1 ring-primary/25" : "border-border bg-card"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <button type="button" onClick={() => onSelectLocation(location.id)} className="min-w-0 text-left">
                  <h3 className="truncate text-sm font-black text-foreground">{location.name}</h3>
                  <p className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                    <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                    {location.current_district}
                  </p>
                </button>
                {today ? (
                  <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${tone.badge}`}>
                    {today.risk_level}
                  </span>
                ) : (
                  <span className="shrink-0 rounded-full border border-border bg-secondary px-2.5 py-0.5 text-[10px] font-bold text-muted-foreground">
                    Unavailable
                  </span>
                )}
              </div>

              {today ? (
                <>
                  <div className="mt-3 flex items-end justify-between gap-2">
                    <div>
                      <p className="text-2xl font-black leading-none text-foreground">
                        {today.probability_percent.toFixed(1)}%
                      </p>
                      <p className="mt-1 text-[10px] text-muted-foreground">
                        Flood probability · {today.forecast_date}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs font-bold text-foreground">{today.confidence_percent.toFixed(1)}%</p>
                      <p className="text-[9.5px] text-muted-foreground">Confidence</p>
                    </div>
                  </div>
                  <div className="mt-2.5 grid grid-cols-2 gap-2">
                    <div className="rounded-xl bg-background/70 p-2">
                      <p className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                        <CloudRain className="h-3 w-3" aria-hidden="true" /> 7-day rain
                      </p>
                      <p className="mt-0.5 text-[11px] font-bold text-foreground">
                        {formatNumber(today.inputs.rain_7d_mm, 1)} mm
                      </p>
                    </div>
                    <div className="rounded-xl bg-background/70 p-2">
                      <p className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                        <Waves className="h-3 w-3" aria-hidden="true" /> River flow
                      </p>
                      <p className="mt-0.5 text-[11px] font-bold text-foreground">
                        {formatNumber(today.inputs.river_discharge_m3s, 0)} m³/s
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
                    Forecast window peak:{" "}
                    <span className="font-bold text-foreground">
                      {location.peak
                        ? `${location.peak.risk_level} · ${location.peak.probability_percent.toFixed(1)}% on ${location.peak.date}`
                        : "not available"}
                    </span>
                  </p>
                </>
              ) : (
                <div className="mt-3 flex-1 rounded-2xl border border-warn/35 bg-warn/10 p-3 text-[10.5px] leading-relaxed text-muted-foreground">
                  <p className="font-bold text-foreground">Live forecast unavailable</p>
                  <p className="mt-0.5">
                    {location.data_unavailable_reason ?? "No current town estimate is shown. Old values are not reused."}
                  </p>
                </div>
              )}

              {replayPeak && (
                <div className="mt-2.5 rounded-xl border border-border bg-background/60 p-2.5">
                  <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                    Historical event replay · not current
                  </p>
                  <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                    {eventShortName(replayPeak.event_id)} peak:{" "}
                    <span className="font-bold text-foreground">
                      {replayPeak.peak_risk_level} · {replayPeak.peak_probability_percent.toFixed(1)}%
                    </span>{" "}
                    on {replayPeak.peak_date}
                  </p>
                </div>
              )}

              <div className="mt-auto flex flex-wrap gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => onSelectLocation(location.id)}
                  className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[10px] font-bold transition ${
                    selected ? "border-primary/50 bg-primary/10 text-primary" : "border-border bg-background text-foreground hover:bg-secondary"
                  }`}
                >
                  <Building2 className="h-3 w-3" aria-hidden="true" />
                  {selected ? "Selected" : "Select town"}
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAssistant(`What is the flood risk in ${location.name}?`)}
                  className="inline-flex items-center gap-1 rounded-xl border border-border bg-background px-2.5 py-1.5 text-[10px] font-bold text-foreground hover:bg-secondary"
                >
                  <Bot className="h-3 w-3" aria-hidden="true" /> Ask
                </button>
              </div>
            </article>
          );
        })}
        {locations.length === 0 && (
          <p className="rounded-2xl border border-border bg-card p-4 text-xs text-muted-foreground md:col-span-2 xl:col-span-3">
            No town forecast data is loaded. Start the risk API and refresh.
          </p>
        )}
      </section>

      {selectedLocation && (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <div className="min-w-0 rounded-3xl border border-border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Selected town record</p>
                <h3 className="mt-0.5 text-base font-bold text-foreground">{selectedLocation.name}</h3>
                <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                  {selectedLocation.current_district} · {selectedLocation.lat.toFixed(4)}°N, {selectedLocation.lng.toFixed(4)}°E
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onOpenOverview}
                  className="inline-flex items-center gap-1 rounded-xl border border-primary/40 bg-primary/10 px-2.5 py-1.5 text-[10px] font-bold text-primary hover:bg-primary/15"
                >
                  Overview <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={onOpenMap}
                  className="inline-flex items-center gap-1 rounded-xl border border-border bg-background px-2.5 py-1.5 text-[10px] font-bold text-foreground hover:bg-secondary"
                >
                  Map & routes
                </button>
              </div>
            </div>

            <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">{selectedLocation.local_context}</p>

            <div className="mt-4">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-foreground">Verified official records mentioning this area</h4>
                <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-[9px] font-bold text-muted-foreground">
                  Historical facts
                </span>
              </div>
              <div className="mt-2 space-y-2">
                {selectedLocation.historical_evidence.map((item, index) => (
                  <div key={`${item.event_id}-${index}`} className="rounded-xl border border-border bg-background/60 p-3">
                    <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">
                      {eventShortName(item.event_id)} · {item.source_id}
                    </p>
                    <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">{item.fact}</p>
                  </div>
                ))}
                {selectedLocation.historical_evidence.length === 0 && (
                  <p className="rounded-xl border border-border bg-background/60 p-3 text-[10.5px] text-muted-foreground">
                    No town-specific official statement was found. The district-level records still apply.
                  </p>
                )}
              </div>
            </div>

            <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground/80">
              Official records are context. Town-specific daily flood labels were not available for model
              training, so these facts are not used as extra labels or fake precision.
            </p>
          </div>

          <div className="min-w-0 rounded-3xl border border-border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Historical flood pattern analysis</p>
                <h3 className="mt-0.5 text-base font-bold text-foreground">
                  {selectedLocation.name} · verified event-day replay
                </h3>
              </div>
              <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-[9px] font-bold text-muted-foreground">
                Not a current forecast
              </span>
            </div>
            <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">
              {locationsData?.historical_replay_meta.labels_note ??
                "District event windows replayed with town-specific ERA5 weather and shared GloFAS river discharge. This is not a town-specific accuracy score."}
            </p>
            {selectedLocation.historical_event_replay.length > 0 ? (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[460px] text-left">
                  <thead>
                    <tr className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">
                      <th className="pb-2 pr-2">Event</th>
                      <th className="px-2 pb-2">Peak day</th>
                      <th className="px-2 pb-2">Peak estimate</th>
                      <th className="px-2 pb-2">Mean estimate</th>
                      <th className="hidden px-2 pb-2 text-right sm:table-cell">River flow</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedLocation.historical_event_replay.map((replay) => (
                      <ReplayRow key={replay.event_id} replay={replay} />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-3 rounded-xl border border-border bg-background/60 p-3 text-[11px] text-muted-foreground">
                Historical replay data is not bundled. Run scripts/build_location_history.py to rebuild it.
              </p>
            )}
            <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground/80">
              All four events score high for this town because the model relies heavily on the shared Godavari
              discharge and the event days are real flood days. Differences between towns come from local
              rainfall and soil moisture. The replay does not measure town-level hit rate.
            </p>
          </div>
        </section>
      )}

      {locationsData?.official_impacts && (
        <section className="rounded-3xl border border-border bg-card p-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Historical flood information</p>
              <h3 className="mt-0.5 text-base font-bold text-foreground">Verified district impact summaries</h3>
            </div>
            <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-[9px] font-bold text-muted-foreground">
              Official reports · processed internally
            </span>
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">
            {locationsData.official_impacts.district_reorganisation_note}
          </p>
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            {locationsData.official_impacts.event_impacts.map((impact) => (
              <article key={impact.event_id} className="rounded-2xl border border-border bg-background/60 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold text-foreground">
                    {eventShortName(impact.event_id)} · {impact.headline}
                  </h4>
                  <span className="text-[9px] text-muted-foreground">{impact.pages}</span>
                </div>
                <ul className="mt-2 space-y-1.5">
                  {impact.facts.slice(0, 3).map((fact) => (
                    <li key={fact} className="flex items-start gap-1.5 text-[10.5px] leading-relaxed text-muted-foreground">
                      <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-primary" />
                      {fact}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[9px] uppercase tracking-wider text-muted-foreground/80">
                  Sources: {impact.source_ids.join(" · ")}
                </p>
              </article>
            ))}
          </div>
          <details className="mt-3 rounded-2xl border border-border bg-background/60 p-3 text-[10.5px] text-muted-foreground">
            <summary className="cursor-pointer font-bold text-foreground">
              Cyclone, extreme-weather and relief context
            </summary>
            <ul className="mt-2 space-y-1.5">
              {locationsData.official_impacts.cyclone_and_extreme_weather.map((fact) => (
                <li key={fact}>• {fact}</li>
              ))}
              {locationsData.official_impacts.relief_and_emergency_contacts.map((fact) => (
                <li key={fact}>• {fact}</li>
              ))}
            </ul>
          </details>
        </section>
      )}
    </div>
  );
}
