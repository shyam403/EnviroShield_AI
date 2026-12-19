import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useI18n } from "@/lib/i18n";
import { useTheme, type ThemeMode } from "@/lib/theme";

/**
 * Compact three-mode theme selector for the app header: one icon button,
 * a small menu, and no extra chrome when closed.
 */
export default function ThemeMenu() {
  const { mode, resolved, setMode } = useTheme();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const options: { id: ThemeMode; label: string; hint: string; Icon: typeof Sun }[] = [
    { id: "light", label: t("theme.light"), hint: t("theme.lightHint"), Icon: Sun },
    { id: "dark", label: t("theme.dark"), hint: t("theme.darkHint"), Icon: Moon },
    { id: "system", label: t("theme.system"), hint: t("theme.systemHint"), Icon: Monitor },
  ];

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
  const modeLabel =
    mode === "system" ? t("theme.system") : mode === "light" ? t("theme.light") : t("theme.dark");
  const resolvedLabel = resolved === "dark" ? t("theme.dark") : t("theme.light");

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t("theme.label")}: ${modeLabel}${mode === "system" ? ` (${resolvedLabel})` : ""}`}
        title={t("theme.label")}
        className="btn-press glass-card flex h-8 items-center gap-1 rounded-full px-2 text-foreground"
      >
        <Current className="h-4 w-4" aria-hidden="true" />
        <span className="hidden text-[11px] font-bold sm:inline">
          {mode === "system"
            ? t("theme.auto")
            : mode === "light"
              ? t("theme.light")
              : t("theme.dark")}
        </span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t("theme.label")}
          className="glass-sheet sheet-spring absolute right-0 top-full z-50 mt-2 w-48 overflow-hidden rounded-2xl p-1.5 text-popover-foreground"
        >
          {options.map(({ id, label, hint, Icon }) => {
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
                className={`btn-press flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left ${
                  active ? "bg-primary/15 text-foreground" : "hover:bg-secondary/60"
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
            {t("theme.savedNote")}
          </p>
        </div>
      )}
    </div>
  );
}
