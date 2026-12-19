import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGES,
  applyDocumentLanguage,
  getLanguageMetadata,
  readStoredLanguage,
  translate,
  writeStoredLanguage,
  type LanguageMetadata,
  type SupportedLanguage,
  type TranslationParams,
} from "./i18n-core.ts";
import type { TranslationKey } from "./translations/en.ts";

export interface I18nContextValue {
  language: SupportedLanguage;
  languageMeta: LanguageMetadata;
  supportedLanguages: readonly LanguageMetadata[];
  setLanguage: (language: SupportedLanguage) => void;
  t: (key: TranslationKey, params?: TranslationParams) => string;
}

const I18nContext = createContext<I18nContextValue>({
  language: DEFAULT_LANGUAGE,
  languageMeta: getLanguageMetadata(DEFAULT_LANGUAGE),
  supportedLanguages: SUPPORTED_LANGUAGES,
  setLanguage: () => {},
  t: (key, params) => translate(DEFAULT_LANGUAGE, key, params),
});

export function I18nProvider({ children }: { children: ReactNode }) {
  // Start with DEFAULT_LANGUAGE on SSR and first client render so hydration
  // always matches prerendered HTML, then apply any stored preference on mount.
  const [language, setLanguageState] = useState<SupportedLanguage>(DEFAULT_LANGUAGE);

  useEffect(() => {
    const stored = readStoredLanguage();
    setLanguageState(stored);
    applyDocumentLanguage(stored);
  }, []);

  useEffect(() => {
    applyDocumentLanguage(language);
  }, [language]);

  const setLanguage = useCallback((next: SupportedLanguage) => {
    setLanguageState(next);
    writeStoredLanguage(next);
    applyDocumentLanguage(next);
  }, []);

  const t = useCallback(
    (key: TranslationKey, params?: TranslationParams) => translate(language, key, params),
    [language],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      language,
      languageMeta: getLanguageMetadata(language),
      supportedLanguages: SUPPORTED_LANGUAGES,
      setLanguage,
      t,
    }),
    [language, setLanguage, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

// Paired context hook exported alongside I18nProvider to preserve module API.
// eslint-disable-next-line react-refresh/only-export-components
export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export type { TranslationKey, SupportedLanguage, TranslationParams, LanguageMetadata };
