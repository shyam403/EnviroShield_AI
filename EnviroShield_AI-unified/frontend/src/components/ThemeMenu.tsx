import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useTheme, type ThemeMode } from "@/lib/theme";

const OPTIONS: { id: ThemeMode; label: string; hint: string; Icon: typeof Sun }[] = [
  { id: "light", label: "Light", hint: "Always light", Icon: Sun },
  { id: "dark", label: "Dark", hint: "Always dark", Icon: Moon },
  { id: "system", label: "System", hint: "Follow device", Icon: Monitor },
];

/**
 * Compact three-mode theme selector for the app header: one icon button,
 * a small menu, and no extra chrome when closed.
 */
export default function ThemeMenu() {
  const { mode, resolved, setMode } = useTheme();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const Current = mode === "light" ? Sun : mode === "dark" ? Moon : Monitor;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Theme: ${mode}${mode === "system" ? ` (${resolved})` : ""}`}
        title="Theme"
        className="flex h-8 items-center gap-1 rounded-full border border-border bg-secondary/70 px-2 text-foreground transition-colors hover:bg-secondary"
      >
        <Current className="h-4 w-4" aria-hidden="true" />
        <span className="hidden text-[11px] font-bold sm:inline">
          {mode === "system" ? "Auto" : mode === "light" ? "Light" : "Dark"}
        </span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Theme"
          className="absolute right-0 top-full z-50 mt-2 w-48 overflow-hidden rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl"
        >
          {OPTIONS.map(({ id, label, hint, Icon }) => {
            const active = mode === id;
            return (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  setMode(id);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                  active ? "bg-secondary text-foreground" : "hover:bg-secondary/70"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-bold">{label}</span>
                  <span className="block text-[10px] text-muted-foreground">{hint}</span>
                </span>
                {active && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                )}
              </button>
            );
          })}
          <p className="px-2.5 pb-1 pt-1.5 text-[10px] leading-snug text-muted-foreground">
            Saved on this device and applied to every screen.
          </p>
        </div>
      )}
    </div>
  );
}
