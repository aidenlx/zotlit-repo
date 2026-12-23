import { Effect } from "effect";

import { regex } from "@zotlit/config/regex";
import { resolveIndexedKeyLibraryIn } from "@zotlit/db";
import type { ZoteroDatabase } from "@zotlit/db";
import {
  boundedPhrase,
  hasTermWithPrefix,
  isBroadWord,
  joinedForm,
  nearTerms,
  phraseForms,
  searchByZoteroKey,
  searchLibraryGroups,
  searchNewest,
  searchNewestWindow,
  searchRanked,
  searchRankedWindow,
  searchRecent,
  searchRecentByKey,
  searchHighlights,
  searchTokens,
} from "@zotlit/db/search";
import type {
  FieldMatch,
  RecentRow,
  SearchRow,
  SearchScope,
  SearchToken,
} from "@zotlit/db/search";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { ReadWith } from "./item-scan.ts";
import type { CitedRow } from "./paper-keys.ts";
import { papersWithCitationKey } from "./paper-keys.ts";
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
  readonly fieldMatches: FieldMatch[];
  readonly citationKeyPrefix: number;
}

const RANK_WINDOW = 300;
const NEWEST_PATHS: NewestPaths = { sparse: 2000, window: 50, budget: 40 };
const SLIP_MIN = 4;
const TWO_SLIPS_FROM = 8;
const LATIN_START = regex("^[a-z]", "u");

const clause = (text: string, joined: string | null = null): string =>
  `(${phraseForms({ text, joined, prefix: true })})`;

interface QueryWord {
  readonly text: string;
  readonly tokens: readonly SearchToken[];
}

const wordClause = ({ text, tokens }: QueryWord): string =>
  clause(text, joinedForm(text, tokens));

function tokenizedWords(db: ZoteroDatabase, cleaned: string): QueryWord[] {
  return cleaned.split(" ").flatMap((word) => {
    const tokens = searchTokens(db, word);
    return tokens.length === 0 ? [] : [boundedPhrase(word, tokens)];
  });
}

const isBroad = (words: readonly QueryWord[]): boolean =>
  words.every(({ tokens }) => isBroadWord(tokens));

interface Corrected {
  readonly match: string;
  readonly words: readonly string[];
}

const corrected = Effect.fnUntraced(function* <E>(
  readWith: ReadWith<E>,
  words: readonly QueryWord[],
  { libraryIDs, slipTerms }: FullTextRequest,
) {
  let changed = false;
  const marked: string[] = [];
  const clauses: string[] = [];
  for (const parsed of words) {
    const { text: word, tokens } = parsed;
    const term = tokens[0]?.[0];
    const length = term === undefined ? 0 : Array.from(term).length;
    const exact = wordClause(parsed);
    if (
      term === undefined ||
      tokens.length !== 1 ||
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
    clauses.push(`(${near.map((term) => clause(term)).join(" OR ")})`);
  }
  return changed
    ? ({ match: clauses.join(" AND "), words: marked } satisfies Corrected)
    : null;
});

function newestWindow(
  db: ZoteroDatabase,
  match: string,
  { libraryIDs, limit, sparse, window, budget }: SearchScope & NewestPaths,
): SearchRow[] | null {
  if (budget === 0) return searchNewest(db, match, { libraryIDs, limit });
  const page = searchNewestWindow(db, match, {
    libraryIDs,
    limit,
    after: null,
    sparse,
    window: window * budget,
  });
  return page.rows.length >= limit || page.next === null ? page.rows : null;
}

function highlighted(
  db: ZoteroDatabase,
  {
    keyed,
    ranked,
  }: { keyed: ReadonlyMap<number, CitedRow>; ranked: readonly SearchRow[] },
  { words, limit }: { words: readonly string[]; limit: number },
): FullTextHit[] {
  const seen = new Set<number>();
  const rows: SearchRow[] = [];
  for (const row of [...[...keyed.values()].map(({ row }) => row), ...ranked]) {
    if (rows.length >= limit) break;
    if (seen.has(row.itemID)) continue;
    seen.add(row.itemID);
    rows.push(row);
  }
  const marks = searchHighlights(
    db,
    rows.map((row) => row.itemID),
    words,
  );
  return rows.map((row) => {
    const mark = marks.get(row.itemID);
    return {
      ...row,
      matches: mark?.title ?? [],
      fieldMatches: mark?.fields ?? [],
      citationKeyPrefix: keyed.get(row.itemID)?.prefixLength ?? 0,
    };
  });
}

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
      fieldMatches: [],
      citationKeyPrefix: 0,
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
  const cleaned = cleanQuery(typed).normalize("NFC");
  const scope: SearchScope = { libraryIDs, limit };
  const key = zoteroKeyOf(cleaned);
  if (key !== null) {
    const found = yield* readWith((db) => searchByZoteroKey(db, key, scope));
    if (found.length > 0)
      return found.map((row): FullTextHit => ({
        ...row,
        matches: [],
        fieldMatches: [],
        citationKeyPrefix: 0,
      }));
  }
  const { words, broad, keyed } = yield* readWith((db) => {
    const parsed = tokenizedWords(db, cleaned);
    const broad = isBroad(parsed);
    return {
      words: parsed,
      broad,
      keyed: broad
        ? new Map<number, CitedRow>()
        : papersWithCitationKey(db, typed, scope),
    };
  });
  if (words.length === 0) return [];
  const match = words
    .map((word) => (broad ? `"${word.tokens[0]![0]}"*` : wordClause(word)))
    .join(" AND ");
  const within = { libraryIDs, limit: limit + keyed.size };
  const read = (text: string, used: readonly string[]) => {
    const finish = (db: ZoteroDatabase, rows: SearchRow[]) =>
      highlighted(db, { keyed, ranked: rows }, { words: used, limit });
    return Effect.filterOrElse(
      readWith((db) => {
        const rows = broad
          ? newestWindow(db, text, { ...within, ...newestPaths })
          : searchRankedWindow(db, text, { ...within, window: rankWindow });
        return rows === null ? null : finish(db, rows);
      }),
      (hits) => hits !== null,
      () =>
        readWith((db) =>
          finish(db, (broad ? searchNewest : searchRanked)(db, text, within)),
        ),
    );
  };
  const hits = yield* read(
    match,
    words.map(({ text }) => text),
  );
  if (hits.length > 0 || broad) return hits;
  const fixed = yield* corrected(readWith, words, request);
  return fixed === null ? hits : yield* read(fixed.match, fixed.words);
});
