import { dynamicRegExp } from "@zotlit/config/regex";

import { DATE_FORMATS, DAY_SUFFIXES, ZOTERO_LOCALES } from "./date-formats.ts";

const DEFAULT_DATE_LOCALE = "en-US";

export interface DatePatterns {
  readonly country: string;
  readonly months: readonly string[];
  readonly monthRe: RegExp;
  readonly dayRe: RegExp;
}

export function resolveZoteroLocale(requested: string): string {
  if (ZOTERO_LOCALES.includes(requested)) return requested;
  const language = requested.slice(0, 2);
  if (ZOTERO_LOCALES.includes(language)) return language;
  const candidates = ZOTERO_LOCALES.filter(
    (locale) => locale.slice(0, 2) === language,
  );
  if (candidates.length === 0) return "en-US";
  const regionIsLanguage = (locale: string) =>
    // oxlint-disable-next-line zotlit-search/no-lowercase-match -- the language and region codes of a locale, which are ASCII
    locale.slice(0, 2) === locale.slice(3, 5).toLowerCase();
  candidates.sort((a, b) => {
    if (a === "en-US") return -1;
    if (b === "en-US") return 1;
    if (regionIsLanguage(a)) return -1;
    if (regionIsLanguage(b)) return 1;
    return a.slice(3, 5).localeCompare(b.slice(3, 5));
  });
  return candidates[0]!;
}

function monthNames(zoteroLocale: string): {
  short: readonly string[];
  long: readonly string[];
} {
  let locale = zoteroLocale;
  let english = locale.startsWith("en");
  if (!Object.hasOwn(DATE_FORMATS, locale)) locale = locale.slice(0, 2);
  if (!Object.hasOwn(DATE_FORMATS, locale)) {
    locale = `${locale}-${locale.toUpperCase()}`;
  }
  if (!Object.hasOwn(DATE_FORMATS, locale)) {
    const sameLanguage = Object.keys(DATE_FORMATS).filter((key) =>
      key.startsWith(locale.slice(0, 2)),
    );
    if (sameLanguage.length > 0) locale = sameLanguage[0]!;
  }
  if (!Object.hasOwn(DATE_FORMATS, locale)) {
    locale = "en-US";
    english = true;
  }
  const months = DATE_FORMATS[locale]!;
  if (english) return months;
  const englishMonths = DATE_FORMATS["en-US"]!;
  return {
    short: [...months.short, ...englishMonths.short],
    long: [...months.long, ...englishMonths.long],
  };
}

const cache = new Map<string, DatePatterns>();

export function datePatterns(requested = DEFAULT_DATE_LOCALE): DatePatterns {
  const locale = resolveZoteroLocale(requested);
  const known = cache.get(locale);
  if (known) return known;
  const names = monthNames(locale);
  const months = [...names.short, ...names.long].map((month) =>
    month.toLowerCase(),
  );
  const suffixes = (DAY_SUFFIXES[locale] ?? DAY_SUFFIXES["en-US"]!).replaceAll(
    /, ?/g,
    "|",
  );
  const result: DatePatterns = {
    country: locale.slice(3),
    months,
    monthRe: dynamicRegExp<
      string,
      { captures: [string, string, string | undefined] }
    >(
      "the client puts the month names in the pattern unescaped",
      `(.*)(?:^|[^\\p{L}]|[\\u{10000}-\\u{10FFFF}])(${months.join("|")})[^ ]*(?: (.*)$|$)`,
      "iu",
    ),
    dayRe: dynamicRegExp<string, { captures: [string, string] }>(
      "the client puts the day suffixes in the pattern unescaped",
      `\\b([0-9]{1,2})(?:${suffixes})?\\b(.*)`,
      "i",
    ),
  };
  cache.set(locale, result);
  return result;
}
