import { useEffect, useState } from "react";
import {
  Bot,
  Database,
  FlaskConical,
  Gauge,
  Layers,
  Loader2,
  Map as MapIcon,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Waves,
} from "lucide-react";

import EastGodavariRiskMap from "@/components/EastGodavariRiskMap";
import RiskAssistantPanel, { type AssistantSeed } from "@/components/RiskAssistantPanel";
import RiskLocationsPanel from "@/components/RiskLocationsPanel";
import RiskModelLabPanel from "@/components/RiskModelLabPanel";
import RiskOverviewPanel from "@/components/RiskOverviewPanel";
import {
  fetchRiskEvacuation,
  fetchRiskInputs,
  fetchRiskLocations,
  fetchRiskMetadata,
  fetchRiskValidation,
  type EvacuationResponse,
  type InputsResponse,
  type LocationsResponse,
  type MetadataResponse,
  type ValidationResponse,
} from "@/lib/risk-prediction";
import { formatAgeSeconds, formatDateTime } from "@/lib/risk-ui";

type SubTab = "overview" | "locations" | "map" | "assistant" | "model";

const TAB_STORAGE_KEY = "enviroshield_risk_town";

export interface RiskPredictionDashboardProps {
  livePosition?: { lat: number; lng: number } | null;
  fallbackPosition?: { lat: number; lng: number } | null;
}

const SUB_TABS: Array<{ id: SubTab; label: string; icon: React.ReactNode }> = [
  { id: "overview", label: "Overview", icon: <Gauge className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: "locations", label: "Locations", icon: <MapPin className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: "map", label: "Map & evacuation", icon: <MapIcon className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: "assistant", label: "Assistant", icon: <Bot className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: "model", label: "Model & validation", icon: <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" /> },
];

export default function RiskPredictionDashboard({
  livePosition,
  fallbackPosition,
}: RiskPredictionDashboardProps) {
  const [subTab, setSubTab] = useState<SubTab>("overview");
  const [metadata, setMetadata] = useState<MetadataResponse | null>(null);
  const [inputsData, setInputsData] = useState<InputsResponse | null>(null);
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [locationsData, setLocationsData] = useState<LocationsResponse | null>(null);
  const [evacuation, setEvacuation] = useState<EvacuationResponse | null>(null);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [locationsError, setLocationsError] = useState<string | null>(null);
  const [evacuationError, setEvacuationError] = useState<string | null>(null);
  const [assistantSeed, setAssistantSeed] = useState<AssistantSeed | null>(null);

  const applyLocations = (next: LocationsResponse) => {
    setLocationsData(next);
    setSelectedLocationId((current) => {
      if (current && next.locations.some((item) => item.id === current)) return current;
      const matched = next.locations.find((item) => item.id === "rajamahendravaram");
      if (matched) return matched.id;
      return next.highest_today ?? next.locations[0]?.id ?? null;
    });
  };

  const loadAll = async () => {
    setLoading(true);
    setLoadError(null);
    setRefreshError(null);
    setLocationsError(null);
    setEvacuationError(null);
    const [metaResult, inputsResult, validationResult, locationsResult, evacuationResult] =
      await Promise.allSettled([
        fetchRiskMetadata(),
        fetchRiskInputs(),
        fetchRiskValidation(),
        fetchRiskLocations(false),
        fetchRiskEvacuation(),
      ]);

    if (metaResult.status === "fulfilled") setMetadata(metaResult.value);
    if (inputsResult.status === "fulfilled") setInputsData(inputsResult.value);
    if (validationResult.status === "fulfilled") setValidation(validationResult.value);
    if (locationsResult.status === "fulfilled") {
      applyLocations(locationsResult.value);
    } else {
      setLocationsError(
        locationsResult.reason instanceof Error
          ? locationsResult.reason.message
          : "Town forecast data could not load.",
      );
    }
    if (evacuationResult.status === "fulfilled") {
      setEvacuation(evacuationResult.value);
    } else {
      setEvacuationError(
        evacuationResult.reason instanceof Error
          ? evacuationResult.reason.message
          : "The evacuation network could not load.",
      );
    }
    if (metaResult.status === "rejected" && inputsResult.status === "rejected") {
      setLoadError(
        metaResult.reason instanceof Error
          ? metaResult.reason.message
          : "Could not load the flood-risk service.",
      );
    }
    setLoading(false);
  };

  useEffect(() => {
    void loadAll();
    try {
      const saved = localStorage.getItem(TAB_STORAGE_KEY);
      if (saved) setSelectedLocationId(saved);
    } catch {
      // Ignore local storage failures.
    }
  }, []);

  useEffect(() => {
    if (!selectedLocationId) return;
    try {
      localStorage.setItem(TAB_STORAGE_KEY, selectedLocationId);
    } catch {
      // Ignore local storage failures.
    }
  }, [selectedLocationId]);

  const refreshForecast = async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const next = await fetchRiskLocations(true);
      applyLocations(next);
      setLocationsError(null);
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : "Forecast refresh failed.");
    } finally {
      setRefreshing(false);
    }
  };

  const openLocations = () => setSubTab("locations");
  const openMap = () => setSubTab("map");
  const openModel = () => setSubTab("model");
  const openAssistant = (question?: string) => {
    if (question) setAssistantSeed({ text: question, nonce: Date.now() });
    setSubTab("assistant");
  };

  const liveLabel =
    locationsData?.data_status === "live"
      ? "Live forecast"
      : locationsData?.data_status === "partial"
        ? "Partial live forecast"
        : locationsData
          ? "Live forecast unavailable"
          : "Forecast not loaded";

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-background pb-24 text-foreground">
      <div className="mx-auto w-full max-w-6xl space-y-4 px-4 py-5">
        {/* Platform header */}
        <header className="relative overflow-hidden rounded-3xl border border-border bg-card p-5 shadow-sm">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-primary/15 blur-3xl"
          />
          <div className="relative flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-safe">
                  EnviroShield Flood Intelligence
                </p>
                <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[9.5px] font-bold text-primary">
                  <Waves className="h-3 w-3" aria-hidden="true" /> East Godavari study area
                </span>
              </div>
              <h1 className="mt-1.5 text-2xl font-black tracking-tight text-foreground sm:text-3xl">
                AI flood risk, evacuation &amp; preparedness
              </h1>
              <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
                A district-trained machine-learning model analyses verified 2019–2024 East Godavari flood
                records, local weather and Godavari river flow. It produces town-level risk estimates, factors,
                forecast periods, offline evacuation guidance and a grounded assistant. It is not an official
                flood warning.
              </p>
            </div>
            <div className="flex flex-col items-start gap-2 sm:items-end">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[10.5px] font-bold ${
                  locationsData?.data_status === "live"
                    ? "border-safe/40 bg-safe/10 text-safe"
                    : locationsData?.data_status === "partial"
                      ? "border-warn/40 bg-warn/10 text-warn"
                      : "border-danger/40 bg-danger/10 text-danger"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    locationsData?.data_status === "live"
                      ? "bg-safe"
                      : locationsData?.data_status === "partial"
                        ? "bg-warn"
                        : "bg-danger"
                  }`}
                />
                {liveLabel}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-[9.5px] font-semibold text-muted-foreground">
                  <Database className="h-3 w-3" aria-hidden="true" />
                  {metadata?.model_display_name ?? "Loading model…"}
                </span>
                {locationsData?.generated_at_utc && (
                  <span className="rounded-full border border-border bg-background px-2.5 py-1 text-[9.5px] font-semibold text-muted-foreground">
                    Updated {formatDateTime(locationsData.generated_at_utc)} · {formatAgeSeconds(locationsData.age_seconds)}
                  </span>
                )}
              </div>
            </div>
          </div>
        </header>

        {/* Sub navigation */}
        <nav
          aria-label="Flood intelligence sections"
          className="sticky top-0 z-20 -mx-4 flex gap-1 overflow-x-auto border-y border-border bg-background/95 px-4 py-2 backdrop-blur-md"
        >
          {SUB_TABS.map((item) => {
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id)}
                aria-current={active ? "page" : undefined}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-[11px] font-bold transition ${
                  active
                    ? "bg-primary text-primary-foreground shadow-sm"
                    : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            );
          })}
        </nav>

        {loadError && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-danger/40 bg-danger/10 p-4 text-[11px] text-foreground" role="alert">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
              <div>
                <p className="font-bold">The flood-risk service is not available</p>
                <p className="mt-0.5 text-muted-foreground">{loadError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-[11px] font-bold text-primary-foreground hover:bg-primary/90"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Retry
            </button>
          </div>
        )}

        {refreshError && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-warn/40 bg-warn/10 p-3 text-[10.5px] text-foreground" role="alert">
            <span>
              Could not refresh the live forecast. {locationsData?.generated_at_utc
                ? `Still showing the response from ${formatDateTime(locationsData.generated_at_utc)}.`
                : ""}{" "}
              {refreshError}
            </span>
            <button
              type="button"
              onClick={() => void refreshForecast()}
              disabled={refreshing}
              className="shrink-0 font-bold text-warn hover:underline disabled:opacity-60"
            >
              Retry refresh
            </button>
          </div>
        )}

        {loading ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center gap-3 rounded-3xl border border-border bg-card p-6 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-primary" aria-hidden="true" />
            <div>
              <p className="text-sm font-bold text-foreground">Loading flood intelligence…</p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Fetching model metadata, live town forecasts, historical validation and evacuation geodata.
              </p>
            </div>
          </div>
        ) : (
          <div>
            {subTab === "overview" && (
              <>
                {locationsError && !locationsData && (
                  <div className="mb-4 rounded-2xl border border-warn/40 bg-warn/10 p-3 text-[11px] text-foreground" role="status">
                    <p className="font-bold">Town forecast data could not load</p>
                    <p className="mt-0.5 text-muted-foreground">{locationsError}</p>
                    <button
                      type="button"
                      onClick={() => void loadAll()}
                      className="mt-2 rounded-xl border border-border bg-card px-2.5 py-1.5 text-[10.5px] font-bold hover:bg-secondary"
                    >
                      Retry all
                    </button>
                  </div>
                )}
                <RiskOverviewPanel
                  metadata={metadata}
                  inputsData={inputsData}
                  locationsData={locationsData}
                  selectedLocationId={selectedLocationId}
                  onSelectLocation={setSelectedLocationId}
                  onRefresh={() => void refreshForecast()}
                  refreshing={refreshing}
                  onOpenLocations={openLocations}
                  onOpenMap={openMap}
                  onOpenAssistant={openAssistant}
                  onOpenModel={openModel}
                />
              </>
            )}

            {subTab === "locations" && (
              <>
                {locationsError && (
                  <div className="mb-3 rounded-2xl border border-warn/40 bg-warn/10 p-3 text-[11px] text-muted-foreground">
                    {locationsError}
                  </div>
                )}
                <RiskLocationsPanel
                  metadata={metadata}
                  locationsData={locationsData}
                  selectedLocationId={selectedLocationId}
                  onSelectLocation={setSelectedLocationId}
                  onOpenOverview={() => setSubTab("overview")}
                  onOpenMap={openMap}
                  onOpenAssistant={openAssistant}
                />
              </>
            )}

            {subTab === "map" && (
              <>
                {evacuation ? (
                  <EastGodavariRiskMap
                    geodata={evacuation}
                    locationsData={locationsData}
                    selectedLocationId={selectedLocationId}
                    onSelectLocation={setSelectedLocationId}
                    livePosition={livePosition}
                    fallbackPosition={fallbackPosition}
                  />
                ) : (
                  <div className="rounded-3xl border border-border bg-card p-6 text-center">
                    <Layers className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden="true" />
                    <p className="mt-2 text-sm font-bold text-foreground">Evacuation map data is not loaded</p>
                    <p className="mx-auto mt-1 max-w-md text-[11px] leading-relaxed text-muted-foreground">
                      {evacuationError ??
                        "The bundled OpenStreetMap/OSRM map network is unavailable. Start the risk API or rebuild the network with scripts/build_evacuation_network.py."}
                    </p>
                    <button
                      type="button"
                      onClick={() => void loadAll()}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-[11px] font-bold text-primary-foreground hover:bg-primary/90"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Retry
                    </button>
                  </div>
                )}
              </>
            )}

            {subTab === "assistant" && (
              <RiskAssistantPanel
                locationsData={locationsData}
                selectedLocationId={selectedLocationId}
                onSelectLocation={setSelectedLocationId}
                seed={assistantSeed}
              />
            )}

            {subTab === "model" && (
              <RiskModelLabPanel
                metadata={metadata}
                inputsData={inputsData}
                validation={validation}
                locationsData={locationsData}
                selectedLocationId={selectedLocationId}
              />
            )}
          </div>
        )}

        <footer className="rounded-2xl border border-border bg-card/60 p-3 text-[10px] leading-relaxed text-muted-foreground">
          <p>
            <span className="font-bold text-foreground">Research estimate, not an official flood warning.</span>{" "}
            {metadata?.disclaimer ??
              "Follow APSDMA, CWC and district administration advisories. Call 112 for emergency help and 1077 for the district emergency operations centre."}
          </p>
          <p className="mt-1">
            Weather and river inputs: Open-Meteo / ERA5 and GloFAS. Map facilities and routes: OpenStreetMap and
            OSRM. Historical labels: CWC, APSDMA, NRSC/APSAC and the Godavari Flood Contingency Plan 2020. Town
            forecasts apply one district-trained model to local forecast inputs; town-level flood labels were not
            available.
          </p>
        </footer>
      </div>
    </div>
  );
}
