import { regex } from "arkregex";

import { parseItemDate, parseItemLanguage } from "@zotlit/db";
import type { IndexedItem, LanguageNameLookup } from "@zotlit/db";

import { formatCreator } from "./format-creator.ts";

export type SearchMatches = [number, number][];

export interface SearchOptions {
  limit: number;
  uses?: Readonly<Record<string, number>>;
  cited?: readonly string[];
}

interface ItemSearchDocument {
  readonly title: string;
  readonly shortTitle: string;
  readonly creators: string;
  readonly publicationTitle: string;
  readonly court: string;
  readonly citationKey: string;
  readonly year: string;
}

const DOI_RE = regex("\\b10\\.\\d{4,9}/[^\\s\\]\\)]+", "iu");
const ISBN_RE = regex(
  "\\b(?:ISBN[-: ]*)?(?=(?:\\D*\\d){10}(?:(?:\\D*\\d){3})?\\D*\\b)\\d[\\d -]{8,16}[\\dXx]\\b",
  "iu",
);
const BRACKETS_RE = regex("[()\\[\\]{}]", "gu");
const STRIPPED_PUNCT_RE = regex("[,;.]", "gu");
const ET_AL_RE = regex("\\bet\\s+al\\b\\.?|&\\s*\\bal\\b\\.?", "giu");
const AND_RE = regex("\\band\\b", "giu");
const LEADING_AT_RE = regex("^\\s*@", "u");
const WHITESPACE_RE = regex("\\s+", "gu");
const ZOTERO_KEY_RE = regex("^[A-Z0-9]{8}$", "u");

export function cleanQuery(input: string): string {
  if (DOI_RE.test(input) || ISBN_RE.test(input)) return input;

  return input
    .replace(BRACKETS_RE, " ")
    .replace(LEADING_AT_RE, " ")
    .replace(ET_AL_RE, " ")
    .replace(AND_RE, " ")
    .replace(STRIPPED_PUNCT_RE, " ")
    .replace(WHITESPACE_RE, " ")
    .trim();
}

function compareRecent(a: RecentRecord, b: RecentRecord): number {
  return (
    (b.lastActivity ?? -Infinity) - (a.lastActivity ?? -Infinity) ||
    (a.indexedKey < b.indexedKey ? -1 : a.indexedKey > b.indexedKey ? 1 : 0)
  );
}

export interface RecentRecord {
  readonly indexedKey: string;
  readonly lastActivity: number | null;
}

export function zoteroKeyOf(cleaned: string): string | null {
  const key = cleaned.toUpperCase();
  return ZOTERO_KEY_RE.test(key) ? key : null;
}

export function pickRecent<R extends RecentRecord>(
  recent: readonly R[],
  byKey: (indexedKey: string) => R | undefined,
  { limit, uses, cited }: SearchOptions,
): R[] {
  const candidates = new Map(
    recent.slice(0, limit).map((record) => [record.indexedKey, record]),
  );
  const citedKeys = new Set(cited);
  for (const key of citedKeys) {
    const record = byKey(key);
    if (record) candidates.set(key, record);
  }
  for (const [key, use] of Object.entries(uses ?? {})) {
    const record = byKey(key);
    if (
      record &&
      Number.isFinite(use) &&
      (record.lastActivity === null || use > record.lastActivity)
    ) {
      candidates.set(key, { ...record, lastActivity: use });
    }
  }
  return [...candidates.values()]
    .sort(
      (a, b) =>
        Number(citedKeys.has(b.indexedKey)) -
          Number(citedKeys.has(a.indexedKey)) || compareRecent(a, b),
    )
    .slice(0, limit);
}

export function toSearchDocument(
  item: IndexedItem,
  languageLookup: LanguageNameLookup | null,
): ItemSearchDocument {
  const language = parseItemLanguage(item.language, languageLookup);
  return {
    title: item.title ?? "",
    shortTitle: item.shortTitle ?? "",
    creators: item.creators
      .map((creator) => formatCreator(creator, language))
      .filter((name) => name.length > 0)
      .join("; "),
    publicationTitle: item.publicationTitle ?? "",
    court: item.court ?? "",
    citationKey: item.citationKey ?? "",
    year: parseItemDate(item.date)?.year?.toString() ?? "",
  };
}
