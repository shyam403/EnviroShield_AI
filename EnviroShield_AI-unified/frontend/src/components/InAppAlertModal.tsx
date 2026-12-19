import type { CriticalPercentEvaluation } from "@/lib/critical-percent";
import { getTierMeta } from "@/lib/alert-notifications";
import { useI18n } from "@/lib/i18n";

interface InAppAlertModalProps {
  evaluation: CriticalPercentEvaluation;
  isTest?: boolean;
  onHome: () => void;
  onSafeRoute: () => void;
  onMinimize: () => void;
}

export default function InAppAlertModal({
  evaluation,
  isTest = false,
  onHome,
  onSafeRoute,
  onMinimize,
}: InAppAlertModalProps) {
  const { t } = useI18n();
  const tier = evaluation.tier === "normal" ? "warning" : evaluation.tier;
  const meta = getTierMeta(tier);
  const dominant = evaluation.dominantSensor ? evaluation.sensors[evaluation.dominantSensor] : null;
  const tierLabel = t(`criticalAlert.tier.${tier}`);
  const tierGuidance = t(`criticalAlert.guidance.${tier}`);
  const dominantLabel = dominant
    ? dominant.sensor === "flood"
      ? t("ai.alert.flood")
      : dominant.sensor === "rainfall"
        ? t("ai.alert.air")
        : dominant.sensor === "rise_rate"
          ? t("ai.alert.riseRate")
          : dominant.sensor === "soil_moisture"
            ? t("ai.alert.soilMoisture")
            : t("ai.alert.reservoir")
    : null;

  const toneClasses =
    tier === "critical"
      ? {
          border: "border-danger/60",
          badge: "bg-danger/15 text-danger border-danger/40",
          accent: "bg-danger",
        }
      : tier === "high"
        ? {
            border: "border-danger/50",
            badge: "bg-danger/15 text-danger border-danger/35",
            accent: "bg-danger",
          }
        : {
            border: "border-warn/60",
            badge: "bg-warn/15 text-warn border-warn/40",
            accent: "bg-warn",
          };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="in-app-alert-title"
      className="glass-backdrop fixed inset-0 z-50 flex items-center justify-center p-5 bg-black/55 backdrop-blur-md"
    >
      <div
        className={`glass-sheet sheet-spring w-full max-w-sm rounded-3xl border-2 ${toneClasses.border} text-foreground overflow-hidden`}
      >
        <div className={`h-1.5 w-full ${toneClasses.accent}`} />

        <div className="p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-black uppercase tracking-wider border ${toneClasses.badge}`}
              >
                {meta.icon} {isTest ? "[TEST] " : ""}
                {tierLabel}
              </span>
              <span className="px-2.5 py-1 rounded-full bg-secondary border border-border text-xs font-black text-foreground">
                {evaluation.overallPercent}%
              </span>
            </div>

            <button
              type="button"
              onClick={onMinimize}
              aria-label={t("criticalAlert.minimize")}
              className="btn-press h-7 w-7 rounded-lg bg-secondary/70 hover:bg-secondary text-muted-foreground hover:text-foreground text-xs font-bold flex items-center justify-center"
            >
              —
            </button>
          </div>

          <div className="space-y-1.5">
            <h2 id="in-app-alert-title" className="text-lg font-black text-foreground leading-snug">
              {dominant && dominantLabel
                ? t("criticalAlert.modalHazard", {
                    label: dominantLabel,
                    value: dominant.valueText,
                  })
                : t("criticalAlert.modalFallback")}
            </h2>
            <p className="text-xs text-muted-foreground leading-relaxed">{tierGuidance}</p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={onHome}
              className="btn-press glass-card py-3 px-3 rounded-xl text-foreground text-xs font-bold uppercase tracking-wider"
            >
              🏠 {t("nav.home")}
            </button>
            <button
              type="button"
              onClick={onSafeRoute}
              className="btn-press glow-btn py-3 px-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold uppercase tracking-wider"
            >
              🗺️ {t("criticalAlert.safeRoute")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
