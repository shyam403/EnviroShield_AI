import { useState } from "react";
import { useI18n } from "../lib/i18n";
import { isSpeechSupported, readTtsEnabled, speakText, type TtsResult } from "../lib/tts";

interface Props {
  text: string;
  className?: string;
}

export default function VoiceReadoutButton({ text, className = "" }: Props) {
  const { language, languageMeta, t } = useI18n();
  const [status, setStatus] = useState<TtsResult | null>(null);
  const enabled = readTtsEnabled();
  const supported = isSpeechSupported();

  const handleSpeak = () => {
    if (!enabled || !supported) {
      setStatus(!supported ? "unsupported" : "empty");
      return;
    }
    setStatus(speakText(text, language));
  };

  const statusText =
    status === "unsupported"
      ? t("tts.unsupported")
      : status === "no_voice"
        ? t("tts.noVoiceForLang", { language: languageMeta.nativeName })
        : null;

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        disabled={!enabled || !supported}
        onClick={handleSpeak}
        className={`btn-press rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-bold text-primary disabled:opacity-50 ${className}`}
      >
        🔊 {t("tts.readAloud")}
      </button>
      {statusText && (
        <span role="status" className="text-[10px] text-muted-foreground">
          {statusText}
        </span>
      )}
    </span>
  );
}
