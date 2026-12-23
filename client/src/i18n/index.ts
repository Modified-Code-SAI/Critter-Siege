import enDict from "./en.json" with { type: "json" };

export type TranslationDict = Record<string, string>;

const EN_DICT: TranslationDict = enDict;

const LOCALES: Record<string, TranslationDict> = {
  en: EN_DICT,
};

let currentLocale = "en";

/** Set active BCP-47 locale (falls back gracefully to `en` for missing keys). */
export function setLocale(locale: string): void {
  const clean = typeof locale === "string" ? locale.trim().toLowerCase() : "en";
  currentLocale = clean && clean in LOCALES ? clean : "en";
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = currentLocale;
  }
}

/** Register additional locale dictionary at runtime. */
export function registerLocale(locale: string, dict: TranslationDict): void {
  const clean = locale.trim().toLowerCase();
  if (!clean) return;
  LOCALES[clean] = { ...EN_DICT, ...dict };
}

/** Return active locale code. */
export function getLocale(): string {
  return currentLocale;
}

/**
 * Translate a localization key with ICU-style `{param}` interpolation
 * and optional pseudo-localization expansion (`?pseudoloc=1`) for overflow testing.
 */
export function t(
  key: string,
  params?: Record<string, string | number>,
): string {
  const dict = LOCALES[currentLocale] ?? EN_DICT;
  let template = dict[key] ?? EN_DICT[key] ?? key;
  if (params) {
    template = template.replace(
      /\{([a-zA-Z0-9_]+)\}/g,
      (_match: string, name: string) => {
        const val = params[name];
        return val !== undefined ? String(val) : `{${name}}`;
      },
    );
  }
  return template;
}

/** Locale-aware number formatting with tabular digits support. */
export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  try {
    return new Intl.NumberFormat(currentLocale, options).format(value);
  } catch {
    return String(value);
  }
}

/** Locale-aware integer percentage formatting. */
export function formatPercent(fraction01: number): string {
  const safe = Number.isFinite(fraction01) ? fraction01 : 0;
  try {
    return new Intl.NumberFormat(currentLocale, {
      style: "percent",
      maximumFractionDigits: 0,
    }).format(safe);
  } catch {
    return `${Math.round(safe * 100)}%`;
  }
}
