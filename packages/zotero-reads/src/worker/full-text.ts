import { regex } from "arkregex";

import { resolveIndexedKeyLibraryIn } from "@zotlit/db";
import type { ZoteroDatabase } from "@zotlit/db";
import {
  hasTermWithPrefix,
  nearTerms,
  searchByCitationKeyPrefix,
  searchByZoteroKey,
  searchLibraryGroups,
  searchNewest,
  searchRanked,
  searchRecent,
  searchRecentByKey,
  searchTokens,
  titleHighlights,
} from "@zotlit/db/search";
import type {
  RecentRow,
  SearchRow,
  SearchScope,
  SearchToken,
} from "@zotlit/db/search";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { SearchMatches, SearchOptions } from "./query.ts";
import { cleanQuery, pickRecent, zoteroKeyOf } from "./query.ts";

export interface FullTextRequest extends SearchOptions {
  readonly libraryIDs: readonly number[];
  readonly query: string;
  readonly slipTerms: number;
}

export interface FullTextHit extends SearchRow {
  readonly matches: SearchMatches;
}

const PHRASE_TOKENS = 12;
const SHORT_WORD = 3;
const SLIP_MIN = 4;
const TWO_SLIPS_FROM = 8;
const LATIN_START = regex("^[a-z]", "u");
const LEADING_AT = regex("^@", "u");
const WHITESPACE = regex("\\s", "u");
const JOINER = regex("^['’ʼ\\-‐‑]$", "u");
const LATIN_WORD = regex("^\\p{scx=Latin}+$", "u");

const UTF8 = new TextEncoder();
const FROM_UTF8 = new TextDecoder();

const bounded = (word: string, tokens: readonly SearchToken[]): string => {
  const last = tokens[PHRASE_TOKENS];
  return last === undefined
    ? word
    : FROM_UTF8.decode(UTF8.encode(word).subarray(0, last[1]));
};

const phrase = (word: string): string => `"${word.replaceAll('"', '""')}"`;

const clause = (word: string): string =>
  `(${phrase(word)} OR ${phrase(word)}*)`;

const joinedForm = (
  word: string,
  tokens: readonly SearchToken[],
): string | null => {
  if (tokens.length < 2) return null;
  const bytes = UTF8.encode(word);
  const joined = tokens
    .slice(1)
    .every(([, start], index) =>
      JOINER.test(FROM_UTF8.decode(bytes.subarray(tokens[index]![2], start))),
    );
  return joined ? tokens.map(([term]) => term).join("") : null;
};

const wordClause = (db: ZoteroDatabase, word: string): string => {
  const joined = joinedForm(word, searchTokens(db, word));
  return joined === null
    ? clause(word)
    : `(${phrase(word)} OR ${phrase(word)}* OR ${phrase(joined)} OR ${phrase(joined)}*)`;
};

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
  { libraryIDs, slipTerms }: FullTextRequest,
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
      hasTermWithPrefix(db, term, libraryIDs)
    ) {
      marked.push(word);
      return wordClause(db, word);
    }
    const near = nearTerms(db, {
      term,
      edits: length >= TWO_SLIPS_FROM ? 2 : 1,
      libraryIDs,
      limit: slipTerms,
    });
    if (near.length === 0) {
      marked.push(word);
      return wordClause(db, word);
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
  const groups = searchLibraryGroups(db);
  const groupOf = new Map(
    groups.map((library) => [library.libraryID, library.groupID]),
  );
  const recent = (row: RecentRow) => ({
    ...row,
    indexedKey: formatIndexedKey(row.key, groupOf.get(row.libraryID)),
  });
  const named = [...(request.cited ?? []), ...Object.keys(request.uses ?? {})]
    .map((indexedKey) => resolveIndexedKeyLibraryIn(groups, indexedKey))
    .filter(
      (found): found is { key: string; libraryID: number } =>
        found !== null && libraryIDs.includes(found.libraryID),
    );
  const byKey = new Map(
    searchRecentByKey(db, named)
      .map(recent)
      .map((row) => [row.indexedKey, row]),
  );
  return pickRecent(
    searchRecent(db, { libraryIDs, limit }).map(recent),
    (key) => byKey.get(key),
    request,
  ).map(({ itemID, libraryID, key }) => ({
    itemID,
    libraryID,
    key,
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
  const typed = query.replaceAll("\0", "");
  const pasted = typed.trim().replace(LEADING_AT, "").normalize("NFC");
  const cleaned = cleanQuery(typed).normalize("NFC");
  const scope: SearchScope = { libraryIDs, limit };
  const key = zoteroKeyOf(cleaned);
  if (key !== null) {
    const found = searchByZoteroKey(db, key, scope);
    if (found.length > 0) return found.map((row) => ({ ...row, matches: [] }));
  }
  const words = queryWords(db, cleaned);
  if (words.length === 0) return [];
  const broad = isBroad(db, words);
  const keyed = broad
    ? []
    : [...new Set([pasted, cleaned])]
        .filter((prefix) => prefix.length > 0 && !WHITESPACE.test(prefix))
        .flatMap((prefix) => searchByCitationKeyPrefix(db, prefix, scope));
  const read = broad ? searchNewest : searchRanked;
  let used: readonly string[] = words;
  let ranked = read(
    db,
    words.map((word) => wordClause(db, word)).join(" AND "),
    {
      libraryIDs,
      limit: limit + keyed.length,
    },
  );
  if (ranked.length === 0 && keyed.length === 0) {
    const fixed = corrected(db, words, request);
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
