import { useEffect, useRef, useState, type FormEvent } from "react";
import { Bot, Loader2, MapPin, Send, ShieldAlert, User } from "lucide-react";

import {
  askRiskAssistant,
  type AssistantResponse,
  type LocationsResponse,
} from "@/lib/risk-prediction";
import { riskTone } from "@/lib/risk-ui";

export interface AssistantSeed {
  text: string;
  nonce: number;
}

export interface RiskAssistantPanelProps {
  locationsData: LocationsResponse | null;
  selectedLocationId: string | null;
  onSelectLocation: (locationId: string) => void;
  seed?: AssistantSeed | null;
}

interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  text: string;
  meta?: AssistantResponse;
  error?: boolean;
}

const DEFAULT_PROMPTS = [
  "What is the flood risk in my location?",
  "Which areas may experience higher flood risk?",
  "Why is this location at this risk level?",
  "Which parameters are influencing the prediction?",
  "What precautions should residents take?",
  "Where are the nearest available emergency shelters?",
];

function assistantGreeting(locationsData: LocationsResponse | null): string {
  if (!locationsData) {
    return "Hello. I am the EnviroShield flood assistant. I use live model outputs, verified official records and OpenStreetMap facility data. Load the Risk tab data first, then ask me about an East Godavari town.";
  }
  if (locationsData.data_status === "unavailable") {
    return "Hello. I am the EnviroShield flood assistant. Live town forecasts are unavailable right now, so I will say that clearly instead of guessing a current risk. I can still explain the model inputs, list verified historical facts and show mapped facilities.";
  }
  return "Hello. I am the EnviroShield flood assistant. I can explain the model risk for an East Godavari town, show the main factors, rank towns with higher estimated risk, give precautions, and find nearest OpenStreetMap candidate shelters. I only use live model outputs, verified records and bundled map data — I do not invent forecasts.";
}

export default function RiskAssistantPanel({
  locationsData,
  selectedLocationId,
  onSelectLocation,
  seed,
}: RiskAssistantPanelProps) {
  const selectedLocation = locationsData?.locations.find((item) => item.id === selectedLocationId) ?? null;
  const nextId = useRef(1);
  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: 0, role: "assistant", text: assistantGreeting(locationsData) },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>(DEFAULT_PROMPTS);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastSeed = useRef<number | null>(null);

  useEffect(() => {
    const container = scrollRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages, busy]);

  const sendMessage = async (raw: string) => {
    const text = raw.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    setInput("");
    const userMessage: ChatMessage = { id: nextId.current++, role: "user", text };
    setMessages((current) => [...current, userMessage]);
    try {
      const response = await askRiskAssistant(text, selectedLocationId);
      setMessages((current) => [
        ...current,
        { id: nextId.current++, role: "assistant", text: response.answer, meta: response },
      ]);
      if (response.suggested_questions?.length) setSuggestions(response.suggested_questions);
    } catch (err) {
      const message = err instanceof Error ? err.message : "The assistant could not answer.";
      setError(message);
      setMessages((current) => [
        ...current,
        {
          id: nextId.current++,
          role: "assistant",
          text: `I could not reach the risk service or complete that answer. ${message}`,
          error: true,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (seed && seed.nonce !== lastSeed.current) {
      lastSeed.current = seed.nonce;
      void sendMessage(seed.text);
    }
    // sendMessage intentionally runs only when a new seed arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void sendMessage(input);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,255px)_minmax(0,1fr)]">
      <aside className="space-y-4 rounded-3xl border border-border bg-card p-4 shadow-sm">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/15 text-primary">
              <Bot className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-safe">Grounded assistant</p>
              <h3 className="text-base font-bold text-foreground">Flood assistant</h3>
            </div>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Answers are built from the prediction engine, live forecast status, verified official facts and
            OpenStreetMap records. No free-form forecast is invented.
          </p>
        </div>

        <label className="block">
          <span className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground">Ask about town</span>
          <select
            value={selectedLocationId ?? ""}
            onChange={(event) => onSelectLocation(event.target.value)}
            className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2 text-xs font-semibold text-foreground outline-none focus:border-primary"
          >
            {(locationsData?.locations ?? []).map((location) => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-[10px] text-muted-foreground">
            Used when your question does not name a town.
          </span>
        </label>

        <div>
          <p className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground">Suggested questions</p>
          <div className="mt-2 flex flex-col gap-1.5">
            {suggestions.map((question) => (
              <button
                key={question}
                type="button"
                onClick={() => void sendMessage(question)}
                disabled={busy}
                className="rounded-xl border border-border bg-background/60 px-3 py-2 text-left text-[10.5px] font-semibold leading-snug text-foreground transition hover:border-primary/40 hover:bg-primary/5 disabled:opacity-60"
              >
                {question}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-warn/40 bg-warn/10 p-3 text-[10px] leading-relaxed text-muted-foreground">
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
            <p>
              For official warnings, follow APSDMA, CWC and district administration advisories. Call 112 for
              emergency help, 1077 for the district emergency operations centre and 108 for an ambulance.
            </p>
          </div>
        </div>
      </aside>

      <section className="flex h-[68vh] min-h-[540px] max-h-[760px] flex-col overflow-hidden rounded-3xl border border-border bg-card shadow-sm">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/40 px-4 py-3">
          <div>
            <p className="text-xs font-bold text-foreground">Ask about flood risk, factors, precautions or shelters</p>
            <p className="mt-0.5 text-[10.5px] text-muted-foreground">
              Context: {selectedLocation ? `${selectedLocation.name} · ${selectedLocation.current_district}` : "No town selected"}
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-[10px] font-bold text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-safe" />
            Model + verified records
          </span>
        </div>

        <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto bg-background/40 p-4">
          {messages.map((message) => {
            if (message.role === "user") {
              return (
                <div key={message.id} className="flex justify-end gap-2">
                  <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2.5 text-xs leading-relaxed text-primary-foreground shadow-sm">
                    {message.text}
                  </div>
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground">
                    <User className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                </div>
              );
            }
            const meta = message.meta;
            const tone = riskTone(meta?.risk_level ?? null);
            const linkedLocation = meta?.location_id
              ? locationsData?.locations.find((item) => item.id === meta.location_id)
              : null;
            return (
              <div key={message.id} className="flex items-start gap-2">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
                  <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <div
                  className={`max-w-[92%] space-y-2 rounded-2xl rounded-tl-md border px-3.5 py-3 shadow-sm ${
                    message.error ? "border-danger/40 bg-danger/10" : "border-border bg-card"
                  }`}
                >
                  {meta && (
                    <div className="flex flex-wrap items-center gap-2">
                      {linkedLocation && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                          <MapPin className="h-3 w-3" aria-hidden="true" /> {linkedLocation.name}
                        </span>
                      )}
                      {meta.risk_level && (
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${tone.badge}`}>
                          {meta.risk_level}
                          {meta.probability_percent != null ? ` · ${meta.probability_percent.toFixed(1)}%` : ""}
                        </span>
                      )}
                    </div>
                  )}
                  <p className="whitespace-pre-line text-[12px] leading-relaxed text-foreground">{message.text}</p>
                  {meta && (
                    <>
                      {meta.data_basis.length > 0 && (
                        <div className="rounded-xl border border-border bg-background/60 px-2.5 py-2">
                          <p className="text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">Basis</p>
                          <p className="mt-0.5 text-[10px] leading-relaxed text-muted-foreground">
                            {meta.data_basis.join(" · ")}
                          </p>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {meta.sources.map((source) => (
                          <span
                            key={source}
                            className="rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-[9.5px] text-muted-foreground"
                          >
                            {source}
                          </span>
                        ))}
                      </div>
                      {linkedLocation && linkedLocation.id !== selectedLocationId && (
                        <button
                          type="button"
                          onClick={() => onSelectLocation(linkedLocation.id)}
                          className="rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-[10px] font-bold text-primary hover:bg-primary/15"
                        >
                          Open {linkedLocation.name} in Overview
                        </button>
                      )}
                      {meta.limitations.length > 0 && (
                        <details className="text-[10px] text-muted-foreground">
                          <summary className="cursor-pointer font-semibold text-foreground">Limits of this answer</summary>
                          <ul className="mt-1 list-disc space-y-0.5 pl-4">
                            {meta.limitations.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
          {busy && (
            <div className="flex items-center gap-2 text-[11px] font-semibold text-muted-foreground" role="status">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/15 text-primary">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              </span>
              Checking the model, forecast status and verified records…
            </div>
          )}
        </div>

        {error && (
          <p className="shrink-0 border-t border-danger/30 bg-danger/10 px-4 py-1.5 text-[10.5px] text-danger" role="alert">
            {error}
          </p>
        )}

        <form onSubmit={handleSubmit} className="flex shrink-0 items-end gap-2 border-t border-border bg-card p-3">
          <label className="flex-1">
            <span className="sr-only">Question for the flood assistant</span>
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void sendMessage(input);
                }
              }}
              rows={2}
              maxLength={1000}
              placeholder="Ask about flood risk, factors, precautions or shelters…"
              className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
            />
          </label>
          <button
            type="submit"
            disabled={busy || input.trim().length === 0}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-bold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
            Send
          </button>
        </form>
      </section>
    </div>
  );
}
