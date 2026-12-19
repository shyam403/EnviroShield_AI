import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_LANGUAGE,
  LANGUAGE_INIT_SCRIPT,
  LANGUAGE_STORAGE_KEY,
  SUPPORTED_LANGUAGES,
  TRANSLATIONS,
  getLanguageMetadata,
  isSupportedLanguage,
  readStoredLanguage,
  translate,
  writeStoredLanguage,
  type SupportedLanguage,
} from "./i18n-core.ts";
import { en, type TranslationKey } from "./translations/en.ts";
import { hi } from "./translations/hi.ts";
import { te } from "./translations/te.ts";

function extractPlaceholders(template: string): string[] {
  const matches = [...template.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] ?? "");
  return [...new Set(matches)].sort();
}

test("default language is English and supported languages include en, te, and hi", () => {
  assert.equal(DEFAULT_LANGUAGE, "en");
  assert.deepEqual(
    SUPPORTED_LANGUAGES.map((lang) => lang.code),
    ["en", "te", "hi"],
  );
  assert.equal(getLanguageMetadata("en").bcp47, "en-IN");
  assert.equal(getLanguageMetadata("te").bcp47, "te-IN");
  assert.equal(getLanguageMetadata("hi").bcp47, "hi-IN");
  assert.equal(getLanguageMetadata("te").nativeName, "తెలుగు");
  assert.equal(getLanguageMetadata("hi").nativeName, "हिन्दी");
});

test("isSupportedLanguage accepts only en, te, and hi", () => {
  assert.equal(isSupportedLanguage("en"), true);
  assert.equal(isSupportedLanguage("te"), true);
  assert.equal(isSupportedLanguage("hi"), true);
  assert.equal(isSupportedLanguage("fr"), false);
  assert.equal(isSupportedLanguage(""), false);
  assert.equal(isSupportedLanguage(null), false);
  assert.equal(isSupportedLanguage(undefined), false);
});

test("all translation dictionaries have identical keys and non-empty strings", () => {
  const enKeys = Object.keys(en).sort();
  const teKeys = Object.keys(te).sort();
  const hiKeys = Object.keys(hi).sort();

  assert.deepEqual(teKeys, enKeys, "Telugu keys must match English keys");
  assert.deepEqual(hiKeys, enKeys, "Hindi keys must match English keys");

  for (const lang of ["en", "te", "hi"] as const satisfies readonly SupportedLanguage[]) {
    const dict = TRANSLATIONS[lang];
    for (const key of enKeys as TranslationKey[]) {
      const value = dict[key];
      assert.equal(typeof value, "string", `${lang}.${key} must be a string`);
      assert.ok(value.trim().length > 0, `${lang}.${key} must not be blank`);
    }
  }
});

test("all Telugu and Hindi translations preserve English interpolation placeholders", () => {
  const enKeys = Object.keys(en) as TranslationKey[];
  for (const key of enKeys) {
    const expectedTokens = extractPlaceholders(en[key]);
    assert.deepEqual(
      extractPlaceholders(te[key]),
      expectedTokens,
      `Telugu placeholder mismatch for key "${key}"`,
    );
    assert.deepEqual(
      extractPlaceholders(hi[key]),
      expectedTokens,
      `Hindi placeholder mismatch for key "${key}"`,
    );
  }
});

test("translate resolves language text and interpolates parameters", () => {
  assert.equal(translate("en", "nav.home"), "Home");
  assert.equal(translate("te", "nav.home"), "హోమ్");
  assert.equal(translate("hi", "nav.home"), "होम");

  assert.equal(translate("en", "onboarding.stepOf", { current: 2, total: 5 }), "Step 2 of 5");
  assert.equal(translate("te", "onboarding.stepOf", { current: 2, total: 5 }), "దశ 2 / 5");
  assert.equal(translate("hi", "onboarding.stepOf", { current: 2, total: 5 }), "चरण 2 / 5");
});

test("readStoredLanguage defaults to English and remembers persisted selection", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>();

  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };

  try {
    (globalThis as { window?: unknown }).window = { localStorage: mockStorage };

    assert.equal(readStoredLanguage(), "en");

    writeStoredLanguage("te");
    assert.equal(store.get(LANGUAGE_STORAGE_KEY), "te");
    assert.equal(readStoredLanguage(), "te");

    writeStoredLanguage("hi");
    assert.equal(readStoredLanguage(), "hi");

    store.set(LANGUAGE_STORAGE_KEY, "invalid-locale");
    assert.equal(readStoredLanguage(), "en");

    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("SecurityError");
        },
      },
    };
    assert.equal(readStoredLanguage(), "en");
    assert.doesNotThrow(() => writeStoredLanguage("te"));
  } finally {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  }
});

test("LANGUAGE_INIT_SCRIPT targets storage key and defaults to English", () => {
  assert.ok(LANGUAGE_INIT_SCRIPT.includes(LANGUAGE_STORAGE_KEY));
  assert.ok(LANGUAGE_INIT_SCRIPT.includes('"en"'));
  assert.ok(LANGUAGE_INIT_SCRIPT.includes('"te"'));
  assert.ok(LANGUAGE_INIT_SCRIPT.includes('"hi"'));
});
