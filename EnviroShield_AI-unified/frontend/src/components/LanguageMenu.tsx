import { Check, Languages } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useI18n } from "@/lib/i18n";

/**
 * Compact language selector for the top-right app header: English, Telugu, and Hindi.
 * Mirrors ThemeMenu's interaction model and keyboard/pointer dismissal.
 */
export default function LanguageMenu() {
  const { language, languageMeta, supportedLanguages, setLanguage, t } = useI18n();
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

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t("lang.label")}: ${languageMeta.nativeName}`}
        title={t("lang.label")}
        className="btn-press glass-card flex h-8 items-center gap-1 rounded-full px-2 text-foreground"
      >
        <Languages className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="text-[11px] font-bold leading-none">{languageMeta.shortCode}</span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t("lang.label")}
          className="glass-sheet sheet-spring absolute right-0 top-full z-50 mt-2 w-48 overflow-hidden rounded-2xl p-1.5 text-popover-foreground"
        >
          {supportedLanguages.map((item) => {
            const active = language === item.code;
            const hint =
              item.code === "en"
                ? t("lang.en.english")
                : item.code === "te"
                  ? t("lang.te.english")
                  : t("lang.hi.english");
            return (
              <button
                key={item.code}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  setLanguage(item.code);
                  setOpen(false);
                }}
                className={`btn-press flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left ${
                  active ? "bg-primary/15 text-foreground" : "hover:bg-secondary/60"
                }`}
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border bg-background/60 text-[10px] font-bold">
                  {item.shortCode}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-bold">{item.nativeName}</span>
                  <span className="block text-[10px] text-muted-foreground">{hint}</span>
                </span>
                {active && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                )}
              </button>
            );
          })}
          <p className="px-2.5 pb-1 pt-1.5 text-[10px] leading-snug text-muted-foreground">
            {t("lang.savedNote")}
          </p>
        </div>
      )}
    </div>
  );
}
