import {
  DEFAULT_LOCALE,
  PSEUDO_LOCALE,
  messages,
  type Locale,
  type MessageKey,
} from "./catalog.js";

const LOCALE_STORAGE_KEY = "junban:locale";

function readStoredLocale(): Locale {
  try {
    if (typeof window === "undefined") return DEFAULT_LOCALE;
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return stored === PSEUDO_LOCALE || stored === DEFAULT_LOCALE ? stored : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

let activeLocale: Locale = readStoredLocale();

const pseudoMap: Record<string, string> = {
  a: "á",
  e: "ë",
  i: "ï",
  o: "ô",
  u: "ü",
  A: "Á",
  E: "Ë",
  I: "Ï",
  O: "Ô",
  U: "Ü",
};

function pseudoLocalize(value: string): string {
  return `[!! ${value.replace(/[aeiouAEIOU]/g, (char) => pseudoMap[char] ?? char)} !!]`;
}

export function setLocale(locale: Locale): void {
  activeLocale = locale;
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    // Locale persistence is best-effort.
  }
}

export function availableLocales(): Locale[] {
  return [DEFAULT_LOCALE, PSEUDO_LOCALE];
}

export function getLocale(): Locale {
  return activeLocale;
}

export function t(key: MessageKey, values: Record<string, string | number> = {}): string {
  const fallback = messages.en[key] ?? key;
  const localized = activeLocale === PSEUDO_LOCALE ? pseudoLocalize(fallback) : fallback;
  return localized.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`));
}

export function formatDate(
  value: Date | string | number,
  options: Intl.DateTimeFormatOptions = {},
  locale: Locale = activeLocale,
): string {
  return new Intl.DateTimeFormat(
    locale === PSEUDO_LOCALE ? DEFAULT_LOCALE : locale,
    options,
  ).format(new Date(value));
}

export function formatPlural(
  count: number,
  forms: { one: string; other: string },
  locale: Locale = activeLocale,
): string {
  const rules = new Intl.PluralRules(locale === PSEUDO_LOCALE ? DEFAULT_LOCALE : locale);
  return rules.select(count) === "one" ? forms.one : forms.other;
}

export type { Locale, MessageKey };
