export type Locale = 'en' | 'zh-CN' | 'zh-TW';
export type LocaleChoice = Locale | 'system';

export const locales: readonly Locale[] = ['en', 'zh-CN', 'zh-TW'];
export const localeNames: Record<Locale, string> = { en: 'English', 'zh-CN': '简体中文', 'zh-TW': '繁體中文' };
export const localeSamples: Record<Locale, string> = { en: 'Aa', 'zh-CN': '简', 'zh-TW': '繁' };
const storageKey = 'repograph.locale';
const cookieName = 'repograph-locale';

export function matchLocale(tags: readonly string[]): Locale {
  for (const tag of tags) {
    const lower = tag.toLowerCase();
    if (lower === 'zh' || lower.startsWith('zh-')) return /^zh-(tw|hk|mo|hant)(-|$)/.test(lower) ? 'zh-TW' : 'zh-CN';
    if (lower === 'en' || lower.startsWith('en-')) return 'en';
  }
  return 'en';
}

function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (locales as readonly string[]).includes(value);
}

function storedChoice(): LocaleChoice {
  try {
    const value = localStorage.getItem(storageKey);
    return isLocale(value) ? value : 'system';
  } catch { return 'system'; }
}

function systemLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
}

const forced = typeof process === 'undefined' ? undefined : process.env.REPOGRAPH_LOCALE;
export const localeChoice: LocaleChoice = isLocale(forced) ? forced : storedChoice();
export const locale: Locale = localeChoice === 'system' ? matchLocale(systemLanguages()) : localeChoice;

if (typeof document !== 'undefined') {
  document.documentElement.lang = locale;
  document.cookie = `${cookieName}=${locale}; path=/; max-age=31536000; samesite=lax`;
}

export function chooseLocale(next: LocaleChoice) {
  try {
    if (next === 'system') localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, next);
  } catch {}
  location.reload();
}

export const number = new Intl.NumberFormat(locale);
export const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
export const shortDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
export const fullDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
export const relativeTime = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
export const conjunction = new Intl.ListFormat(locale, { type: 'conjunction' });
export const collator = new Intl.Collator(locale, { numeric: true });

const englishPlural = new Intl.PluralRules('en');
export function plural(count: number, one: string, other: string) {
  return englishPlural.select(count) === 'one' ? one : other;
}
export function count(value: number, one: string, other: string) {
  return `${number.format(value)} ${plural(value, one, other)}`;
}
