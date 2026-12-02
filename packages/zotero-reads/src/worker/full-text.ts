import { regex } from "arkregex";
import { Effect } from "effect";

import { resolveIndexedKeyLibraryIn } from "@zotlit/db";
import type { ZoteroDatabase } from "@zotlit/db";
import {
  countMatchesUpTo,
  hasTermWithPrefix,
  nearTerms,
  searchByCitationKeyPrefix,
  searchByZoteroKey,
  searchLibraryGroups,
  searchNewest,
  searchNewestWindow,
  searchRanked,
  searchRankedWindow,
  searchRecent,
  searchRecentByKey,
  searchTokens,
  titleHighlights,
} from "@zotlit/db/search";
import type {
  NewestPosition,
  NewestWindowRows,
  RecentRow,
  SearchRow,
  SearchScope,
  SearchToken,
} from "@zotlit/db/search";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { ReadWith } from "./item-scan.ts";
import type { SearchMatches, SearchOptions } from "./query.ts";
import { cleanQuery, pickRecent, zoteroKeyOf } from "./query.ts";

export interface FullTextRequest extends SearchOptions {
  readonly libraryIDs: readonly number[];
  readonly query: string;
  readonly slipTerms: number;
  readonly rankWindow?: number;
  readonly newestPaths?: NewestPaths;
}

export interface NewestPaths {
  readonly sparse: number;
  readonly window: number;
  readonly budget: number;
}

export interface FullTextHit extends SearchRow {
  readonly matches: SearchMatches;
}

const RANK_WINDOW = 300;
const NEWEST_PATHS: NewestPaths = { sparse: 2000, window: 50, budget: 40 };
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

const corrected = Effect.fnUntraced(function* <E>(
  readWith: ReadWith<E>,
  words: readonly string[],
  { libraryIDs, slipTerms }: FullTextRequest,
) {
  let changed = false;
  const marked: string[] = [];
  const clauses: string[] = [];
  for (const word of words) {
    const {
      term,
      length,
      single,
      clause: exact,
    } = yield* readWith((db) => {
      const tokens = searchTokens(db, word);
      const [first] = tokens.map(([text]) => text);
      return {
        term: first,
        length: first === undefined ? 0 : Array.from(first).length,
        single: tokens.length === 1,
        clause: wordClause(db, word),
      };
    });
    if (
      term === undefined ||
      !single ||
      length < SLIP_MIN ||
      !LATIN_START.test(term) ||
      (yield* readWith((db) => hasTermWithPrefix(db, term, libraryIDs)))
    ) {
      marked.push(word);
      clauses.push(exact);
      continue;
    }
    const near = yield* readWith((db) =>
      nearTerms(db, {
        term,
        edits: length >= TWO_SLIPS_FROM ? 2 : 1,
        libraryIDs,
        limit: slipTerms,
      }),
    );
    if (near.length === 0) {
      marked.push(word);
      clauses.push(exact);
      continue;
    }
    changed = true;
    marked.push(...near);
    clauses.push(`(${near.map(clause).join(" OR ")})`);
  }
  return changed
    ? ({ match: clauses.join(" AND "), words: marked } satisfies Corrected)
    : null;
});

interface NewestRequest extends SearchScope {
  readonly match: string;
  readonly paths: NewestPaths;
}

const newestHits = Effect.fnUntraced(function* <E>(
  readWith: ReadWith<E>,
  {
    match,
    libraryIDs,
    limit,
    paths: { sparse, window, budget },
  }: NewestRequest,
) {
  const sparseRead = readWith((db) =>
    searchNewest(db, match, { libraryIDs, limit }),
  );
  const found = yield* readWith((db) =>
    countMatchesUpTo(db, match, sparse + 1),
  );
  if (found <= sparse) return yield* sparseRead;
  const rows: SearchRow[] = [];
  let after: NewestPosition | null = null;
  for (let windows = 0; ; windows++) {
    if (windows === budget) return yield* sparseRead;
    const from = after;
    const page: NewestWindowRows = yield* readWith((db) =>
      searchNewestWindow(db, match, {
        libraryIDs,
        limit: limit - rows.length,
        after: from,
        window,
      }),
    );
    rows.push(...page.rows);
    if (rows.length >= limit || page.next === null) return rows;
    after = page.next;
  }
});

const recentHits = Effect.fnUntraced(function* <E>(
  readWith: ReadWith<E>,
  request: FullTextRequest,
) {
  const { libraryIDs, limit } = request;
  const groups = yield* readWith(searchLibraryGroups);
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
    (yield* readWith((db) => searchRecentByKey(db, named)))
      .map(recent)
      .map((row) => [row.indexedKey, row]),
  );
  const latest = yield* readWith((db) =>
    searchRecent(db, { libraryIDs, limit }),
  );
  return pickRecent(latest.map(recent), (key) => byKey.get(key), request).map(
    ({ itemID, libraryID, key }) => ({
      itemID,
      libraryID,
      key,
      matches: [] as SearchMatches,
    }),
  );
});

export const fullTextSearch = Effect.fnUntraced(function* <E>(
  readWith: ReadWith<E>,
  request: FullTextRequest,
) {
  const {
    libraryIDs,
    query,
    limit,
    rankWindow = RANK_WINDOW,
    newestPaths = NEWEST_PATHS,
  } = request;
  if (limit <= 0) return [];
  if (query.trim().length === 0) return yield* recentHits(readWith, request);
  const typed = query.replaceAll("\0", "");
  const pasted = typed.trim().replace(LEADING_AT, "").normalize("NFC");
  const cleaned = cleanQuery(typed).normalize("NFC");
  const scope: SearchScope = { libraryIDs, limit };
  const key = zoteroKeyOf(cleaned);
  if (key !== null) {
    const found = yield* readWith((db) => searchByZoteroKey(db, key, scope));
    if (found.length > 0)
      return found.map((row): FullTextHit => ({ ...row, matches: [] }));
  }
  const { words, broad, match } = yield* readWith((db) => {
    const parsed = queryWords(db, cleaned);
    return {
      words: parsed,
      broad: parsed.length > 0 && isBroad(db, parsed),
      match: parsed.map((word) => wordClause(db, word)).join(" AND "),
    };
  });
  if (words.length === 0) return [];
  const keyed: SearchRow[] = [];
  if (!broad)
    for (const prefix of new Set([pasted, cleaned]))
      if (prefix.length > 0 && !WHITESPACE.test(prefix))
        keyed.push(
          ...(yield* readWith((db) =>
            searchByCitationKeyPrefix(db, prefix, scope),
          )),
        );
  const read = (text: string, within: SearchScope) =>
    broad
      ? newestHits(readWith, { ...within, match: text, paths: newestPaths })
      : Effect.filterOrElse(
          readWith((db) =>
            searchRankedWindow(db, text, { ...within, window: rankWindow }),
          ),
          (rows) => rows !== null,
          () => readWith((db) => searchRanked(db, text, within)),
        );
  let used: readonly string[] = words;
  let ranked = yield* read(match, { libraryIDs, limit: limit + keyed.length });
  if (ranked.length === 0 && keyed.length === 0) {
    const fixed = yield* corrected(readWith, words, request);
    if (fixed) {
      used = fixed.words;
      ranked = yield* read(fixed.match, scope);
    }
  }
  const seen = new Set<number>();
  const rows: SearchRow[] = [];
  for (const row of [...keyed, ...ranked]) {
    if (seen.has(row.itemID) || rows.length >= limit) continue;
    seen.add(row.itemID);
    rows.push(row);
  }
  const marks = yield* readWith((db) =>
    titleHighlights(
      db,
      rows.map((row) => row.itemID),
      used,
    ),
  );
  return rows.map((row): FullTextHit => ({
    ...row,
    matches: marks.get(row.itemID) ?? [],
  }));
});
