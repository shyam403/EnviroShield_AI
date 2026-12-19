import assert from "node:assert/strict";
import test from "node:test";

import { chooseSpeechVoice, getSpeechLanguage } from "./tts.ts";

function voice(lang: string): SpeechSynthesisVoice {
  return { lang } as SpeechSynthesisVoice;
}

test("TTS language codes map to the three supported locales", () => {
  assert.equal(getSpeechLanguage("en"), "en-IN");
  assert.equal(getSpeechLanguage("te"), "te-IN");
  assert.equal(getSpeechLanguage("hi"), "hi-IN");
});

test("TTS voice selection prefers exact locale then language prefix", () => {
  const voices = [voice("en-US"), voice("te-IN"), voice("hi-IN")];
  assert.equal(chooseSpeechVoice(voices, "te")?.lang, "te-IN");
  assert.equal(chooseSpeechVoice([voice("en-US")], "en")?.lang, "en-US");
});

test("TTS voice selection returns null when no matching voice exists", () => {
  assert.equal(chooseSpeechVoice([voice("fr-FR")], "hi"), null);
});
