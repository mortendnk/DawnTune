/**
 * Minimal i18n: English (reference) and German. The language follows the browser unless the user picks one;
 * `t()` reads reactive state, so Svelte components re-render when the language changes.
 */
import { de } from './de';
import { en, type MessageKey } from './en';

export type Lang = 'en' | 'de';
export type LangSetting = 'auto' | Lang;

const DICTS: Record<Lang, Record<MessageKey, string>> = { en, de };
export const LANGS: Lang[] = ['en', 'de'];

export function detectLang(): Lang {
  const prefs = typeof navigator !== 'undefined' ? [...(navigator.languages ?? []), navigator.language] : [];
  for (const p of prefs) {
    const base = p?.toLowerCase().split('-')[0];
    if (base && (LANGS as string[]).includes(base)) return base as Lang;
  }
  return 'en';
}

class I18n {
  lang = $state<Lang>(detectLang());

  set(setting: LangSetting): void {
    this.lang = setting === 'auto' ? detectLang() : setting;
    if (typeof document !== 'undefined') document.documentElement.lang = this.lang;
  }
}

export const i18n = new I18n();

/** Translates `key`, replacing `{name}` placeholders with `params`. */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const text = DICTS[i18n.lang][key] ?? en[key];
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

export type { MessageKey };
