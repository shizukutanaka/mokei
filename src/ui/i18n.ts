/// <reference types="vite/client" />
import type { Dictionary, Language, TranslationKey } from './i18nTypes';

const modules = import.meta.glob('./locales/*.ts', { eager: true }) as Record<string, { default: Dictionary }>;

export const dictionaries: Record<Language, Dictionary> = Object.fromEntries(
  Object.entries(modules).map(([path, module]) => [/\/([^/]+)\.ts$/.exec(path)?.[1] ?? path, module.default])
);

export const availableLanguages = Object.keys(dictionaries).sort();
export const fallbackLanguage = 'en';

export function translate(language: Language, key: TranslationKey): string {
  return dictionaries[language]?.[key] ?? dictionaries[fallbackLanguage]?.[key] ?? key;
}

export type { Dictionary, Language, TranslationKey } from './i18nTypes';
