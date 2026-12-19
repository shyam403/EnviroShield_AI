import { getLanguageMetadata, type SupportedLanguage } from "./i18n-core.ts";

export type TtsResult = "speaking" | "unsupported" | "empty" | "no_voice";

const TTS_ENABLED_KEY = "enviroshield_tts_enabled_v1";

export function readTtsEnabled(): boolean {
  try {
    const stored = localStorage.getItem(TTS_ENABLED_KEY);
    return stored === null ? true : stored === "1";
  } catch {
    return true;
  }
}

export function writeTtsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(TTS_ENABLED_KEY, enabled ? "1" : "0");
  } catch {
    // Persistence is best-effort.
  }
}

export function getSpeechLanguage(language: SupportedLanguage): string {
  return getLanguageMetadata(language).bcp47;
}

export function chooseSpeechVoice(
  voices: readonly SpeechSynthesisVoice[],
  language: SupportedLanguage,
): SpeechSynthesisVoice | null {
  const expected = getSpeechLanguage(language).toLowerCase();
  const languagePrefix = expected.split("-")[0] ?? expected;
  return (
    voices.find((voice) => voice.lang.toLowerCase() === expected) ??
    voices.find((voice) => voice.lang.toLowerCase().startsWith(`${languagePrefix}-`)) ??
    voices.find((voice) => voice.lang.toLowerCase().startsWith(languagePrefix)) ??
    null
  );
}

export function isSpeechSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    "SpeechSynthesisUtterance" in window
  );
}

export function getSpeechVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSupported()) return [];
  return window.speechSynthesis.getVoices();
}

export function speakText(text: string, language: SupportedLanguage): TtsResult {
  if (!isSpeechSupported()) return "unsupported";
  const normalized = text.trim();
  if (!normalized) return "empty";

  const synth = window.speechSynthesis;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(normalized);
  utterance.lang = getSpeechLanguage(language);
  utterance.rate = 0.95;
  utterance.pitch = 1;
  const voice = chooseSpeechVoice(synth.getVoices(), language);
  if (voice) utterance.voice = voice;
  else if (!synth.getVoices().length) return "no_voice";

  synth.speak(utterance);
  return "speaking";
}

export function stopSpeech(): void {
  if (isSpeechSupported()) window.speechSynthesis.cancel();
}

export function pauseSpeech(): void {
  if (isSpeechSupported()) window.speechSynthesis.pause();
}

export function resumeSpeech(): void {
  if (isSpeechSupported()) window.speechSynthesis.resume();
}
