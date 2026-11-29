import { regex } from "arkregex";

import { getIndexedItemsByID, resolveIndexedKeyLibrary } from "@zotlit/db";
import type { IndexedItem, ZoteroDatabase } from "@zotlit/db";
import {
  hasTermWithPrefix,
  nearTerms,
  pendingSearchItems,
  searchByCitationKeyPrefix,
  searchByZoteroKey,
  searchItemIDsByKey,
  searchNewest,
  searchRanked,
  searchRecent,
  searchTokens,
  titleHighlights,
  writeSearchDocuments,
} from "@zotlit/db/search";
import type {
  SearchDocument,
  SearchRow,
  SearchScope,
  SearchToken,
} from "@zotlit/db/search";

import type { SearchMatches, SearchOptions } from "./query.ts";
import {
  cleanQuery,
  pickRecent,
  toSearchDocument,
  zoteroKeyOf,
} from "./query.ts";

export interface FullTextRequest extends SearchOptions {
  readonly libraryIDs: readonly number[];
  readonly query: string;
  readonly slipTerms: number;
}

export interface FullTextHit extends SearchRow {
  readonly matches: SearchMatches;
}

const PHRASE_CHARS = 12;
const SHORT_WORD = 3;
const SLIP_MIN = 4;
const TWO_SLIPS_FROM = 8;
const LATIN_START = regex("^[a-z]", "u");
const LATIN_WORD = regex("^\\p{scx=Latin}+$", "u");
const UNSPACED = regex(
  "[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}]",
  "u",
);

export function fullTextDocumentOf(item: IndexedItem): SearchDocument {
  const document = toSearchDocument(item, null);
  return {
    itemID: item.itemID,
    title: document.title,
    shortTitle: document.shortTitle,
    creators: document.creators,
    venue: [document.publicationTitle, document.court]
      .filter(Boolean)
      .join("; "),
    year: document.year,
    citationKey: document.citationKey,
  };
}

const writeIndexedDocuments = (
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): void =>
  writeSearchDocuments(
    db,
    itemIDs,
    getIndexedItemsByID(db, itemIDs).map(fullTextDocumentOf),
  );

export function* writePendingDocuments(
  db: ZoteroDatabase,
  batchRows: number,
  write: (
    db: ZoteroDatabase,
    itemIDs: readonly number[],
  ) => void = writeIndexedDocuments,
): Generator<number, void> {
  for (;;) {
    const pending = pendingSearchItems(db, batchRows);
    if (pending.length === 0) return;
    write(db, pending);
    yield pending.length;
  }
}

const UTF8 = new TextEncoder();
const FROM_UTF8 = new TextDecoder();

const bounded = (word: string, tokens: readonly SearchToken[]): string => {
  const last = tokens.filter(([term]) => UNSPACED.test(term))[PHRASE_CHARS];
  return last === undefined
    ? word
    : FROM_UTF8.decode(UTF8.encode(word).subarray(0, last[1]));
};

const phrase = (word: string): string => `"${word.replaceAll('"', '""')}"`;

const clause = (word: string): string =>
  `(${phrase(word)} OR ${phrase(word)}*)`;

export function queryWords(db: ZoteroDatabase, cleaned: string): string[] {
  return cleaned.split(" ").flatMap((word) => {
    const tokens = searchTokens(db, word);
    return tokens.length > 0 ? [bounded(word, tokens)] : [];
  });
}

const isBroad = (db: ZoteroDatabase, words: readonly string[]): boolean =>
  words.every((word) => {
    const [token, ...rest] = searchTokens(db, word);
    return (
      token !== undefined &&
      rest.length === 0 &&
      Array.from(token[0]).length < SHORT_WORD &&
      LATIN_WORD.test(token[0])
    );
  });

interface Corrected {
  readonly match: string;
  readonly words: readonly string[];
}

function corrected(
  db: ZoteroDatabase,
  words: readonly string[],
  slipTerms: number,
): Corrected | null {
  let changed = false;
  const marked: string[] = [];
  const clauses = words.map((word) => {
    const tokens = searchTokens(db, word);
    const [term] = tokens.map(([text]) => text);
    const length = term === undefined ? 0 : Array.from(term).length;
    if (
      term === undefined ||
      tokens.length !== 1 ||
      length < SLIP_MIN ||
      !LATIN_START.test(term) ||
      hasTermWithPrefix(db, term)
    ) {
      marked.push(word);
      return clause(word);
    }
    const near = nearTerms(db, {
      term,
      edits: length >= TWO_SLIPS_FROM ? 2 : 1,
      limit: slipTerms,
    });
    if (near.length === 0) {
      marked.push(word);
      return clause(word);
    }
    changed = true;
    marked.push(...near);
    return `(${near.map(clause).join(" OR ")})`;
  });
  return changed ? { match: clauses.join(" AND "), words: marked } : null;
}

function recentHits(
  db: ZoteroDatabase,
  request: FullTextRequest,
): FullTextHit[] {
  const { libraryIDs, limit } = request;
  const named = [...(request.cited ?? []), ...Object.keys(request.uses ?? {})]
    .map((indexedKey) => resolveIndexedKeyLibrary(db, indexedKey))
    .filter(
      (found): found is { key: string; libraryID: number } =>
        found !== null && libraryIDs.includes(found.libraryID),
    );
  const top = getIndexedItemsByID(db, searchRecent(db, { libraryIDs, limit }));
  const byKey = new Map(
    getIndexedItemsByID(db, searchItemIDsByKey(db, named)).map((item) => [
      item.indexedKey,
      item,
    ]),
  );
  return pickRecent(top, (key) => byKey.get(key), request).map((item) => ({
    itemID: item.itemID,
    libraryID: item.libraryID,
    key: item.key,
    matches: [],
  }));
}

export function fullTextSearch(
  db: ZoteroDatabase,
  request: FullTextRequest,
): FullTextHit[] {
  const { libraryIDs, query, limit } = request;
  if (limit <= 0) return [];
  if (query.trim().length === 0) return recentHits(db, request);
  const cleaned = cleanQuery(query.replaceAll("\0", "")).normalize("NFC");
  const scope: SearchScope = { libraryIDs, limit };
  const key = zoteroKeyOf(cleaned);
  if (key !== null) {
    const found = searchByZoteroKey(db, key, scope);
    if (found.length > 0) return found.map((row) => ({ ...row, matches: [] }));
  }
  const words = queryWords(db, cleaned);
  if (words.length === 0) return [];
  const keyed = cleaned.includes(" ")
    ? []
    : searchByCitationKeyPrefix(db, cleaned, scope);
  const read = isBroad(db, words) ? searchNewest : searchRanked;
  let used: readonly string[] = words;
  let ranked = read(db, words.map(clause).join(" AND "), {
    libraryIDs,
    limit: limit + keyed.length,
  });
  if (ranked.length === 0 && keyed.length === 0) {
    const fixed = corrected(db, words, request.slipTerms);
    if (fixed) {
      used = fixed.words;
      ranked = read(db, fixed.match, scope);
    }
  }
  const seen = new Set<number>();
  const rows: SearchRow[] = [];
  for (const row of [...keyed, ...ranked]) {
    if (seen.has(row.itemID) || rows.length >= limit) continue;
    seen.add(row.itemID);
    rows.push(row);
  }
  const marks = titleHighlights(
    db,
    rows.map((row) => row.itemID),
    used,
  );
  return rows.map((row) => ({ ...row, matches: marks.get(row.itemID) ?? [] }));
}
