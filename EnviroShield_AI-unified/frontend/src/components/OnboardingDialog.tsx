import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { ONBOARDING_STEP_COUNT } from "../lib/onboarding";
import type { TranslationKey } from "../lib/translations/en";

interface Props {
  open: boolean;
  onComplete: () => void;
}

const STEP_KEYS: Array<{ title: TranslationKey; body: TranslationKey }> = [
  { title: "onboarding.step1.title", body: "onboarding.step1.body" },
  { title: "onboarding.step2.title", body: "onboarding.step2.body" },
  { title: "onboarding.step3.title", body: "onboarding.step3.body" },
  { title: "onboarding.step4.title", body: "onboarding.step4.body" },
  { title: "onboarding.step5.title", body: "onboarding.step5.body" },
];

export default function OnboardingDialog({ open, onComplete }: Props) {
  const { language, supportedLanguages, setLanguage, t } = useI18n();
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (open) setStep(0);
  }, [open]);

  if (!open) return null;

  const current = STEP_KEYS[step]!;
  const last = step === ONBOARDING_STEP_COUNT - 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-background/80 p-4 backdrop-blur-xl"
    >
      <div className="glass-card w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-3xl border border-primary/25 p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[11px] font-black uppercase tracking-wider text-safe">
            {t("onboarding.stepOf", { current: step + 1, total: ONBOARDING_STEP_COUNT })}
          </span>
          <button
            type="button"
            onClick={onComplete}
            className="text-xs font-semibold text-muted-foreground hover:text-foreground"
          >
            {t("common.skip")}
          </button>
        </div>

        <div className="mt-5 flex gap-1.5" aria-hidden="true">
          {STEP_KEYS.map((_, index) => (
            <span
              key={index}
              className={`h-1 flex-1 rounded-full ${index <= step ? "bg-primary" : "bg-border"}`}
            />
          ))}
        </div>

        <div className="mt-6">
          <p className="text-4xl" aria-hidden="true">
            {["👋", "🌦️", "🚨", "🛡️", "🌐"][step]}
          </p>
          <h2 id="onboarding-title" className="mt-3 text-xl font-black text-foreground">
            {t(current.title)}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t(current.body)}</p>
        </div>

        {step === ONBOARDING_STEP_COUNT - 1 && (
          <div className="mt-5 grid grid-cols-1 min-[360px]:grid-cols-3 gap-2">
            {supportedLanguages.map((item) => (
              <button
                key={item.code}
                type="button"
                aria-pressed={language === item.code}
                onClick={() => setLanguage(item.code)}
                className={`rounded-xl border px-3 py-2 text-left ${
                  language === item.code
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-border bg-background/60 text-muted-foreground"
                }`}
              >
                <span className="block text-sm font-bold">{item.nativeName}</span>
                <span className="block text-[10px]">{item.englishName}</span>
              </button>
            ))}
          </div>
        )}

        <div className="mt-6 flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => setStep((currentStep) => Math.max(0, currentStep - 1))}
            className="btn-press rounded-xl border border-border px-4 py-2 text-sm font-bold text-muted-foreground disabled:opacity-40"
          >
            {t("common.back")}
          </button>
          <button
            type="button"
            onClick={() => (last ? onComplete() : setStep((currentStep) => currentStep + 1))}
            className="btn-press glow-btn rounded-xl bg-primary px-5 py-2 text-sm font-bold text-primary-foreground"
          >
            {last ? t("common.done") : t("common.next")}
          </button>
        </div>
      </div>
    </div>
  );
}
