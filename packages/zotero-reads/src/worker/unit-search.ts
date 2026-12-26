import { Array as Arr, Effect } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import type {
  ItemRank,
  ItemWindowRanks,
  ItemWindowRow,
  MarkUnit,
  SearchScope,
  SearchToken,
  UnitQuery,
} from "@zotlit/db/search";
import {
  hasInsideItems,
  insideItems,
  insideMatch,
  insideUnits,
  itemSetRanks,
  itemWindowRanks,
  itemWindowRows,
  newestPapers as readNewestPapers,
  PAPER_TEXTS,
  papersWithCreators,
  readUnitIndexMeta,
  searchByZoteroKey,
  UNIT_TEXTS,
  unitBuildProgress,
  unitMarks,
  unitMatch,
  unitQuery,
  unitSetRanks,
  unitItemIDsOfPapers,
  unitTermText,
  unitTextLengths,
  unitTokens,
  unitWindowRanks,
  unitWindowRows,
  wholeWordQuery,
} from "@zotlit/db/search";
import type { WordLengths } from "@zotlit/db/search/limits";
import {
  COMMON_WORD_SHARE,
  PAPER_LENGTHS,
  SHORT_WORD,
  TEXT_START,
  textLengths,
  UNIT_WINDOW,
} from "@zotlit/db/search/limits";
import type {
  FoundCitations,
  FoundUnits,
  MarksRequest,
  NewestPapersRequest,
  PaperNamesRequest,
  SearchHit,
  SearchCursor,
  SearchIndexCoverage,
  SearchIndexState,
  SearchKind,
  SearchRequest,
  UnitMarks,
} from "@zotlit/item-query";
import {
  foundNothing,
  noCitations,
  PAGE_KIND,
  SEARCH_KINDS,
} from "@zotlit/item-query";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { failureFacts } from "@zotlit/shared/log-text";

import type { ReadWith } from "./item-scan.ts";
import { papersWithCitationKey } from "./paper-keys.ts";
import { cleanQuery, zoteroKeyOf } from "./query.ts";

const TURN_TERM_CHARACTERS = 100_000;

const TURN_UNITS = 200;

const WINDOW_UNITS_PER_TURN = 250;

const SET_PAPERS_PER_TURN = 100;

const SET_UNITS_PER_TURN = 5000;

const SET_UNIT_SPAN = 80_000;
const SET_PREFIX_UNIT_SPAN = 160_000;

const NO_RANKS: ItemWindowRanks = { more: false, ranks: [] };

const turnOf =
  <E>(readWith: ReadWith<E>): ReadWith<E> =>
  (f) =>
    Effect.andThen(Effect.yieldNow, readWith(f));

function unitSpans(itemIDs: readonly number[], size: number): number[][] {
  const spans: number[][] = [];
  for (const itemID of itemIDs.toSorted((a, b) => a - b)) {
    const last = spans.at(-1);
    if (
      last !== undefined &&
      last.length < SET_UNITS_PER_TURN &&
      itemID - last[0]! < size
    )
      last.push(itemID);
    else spans.push([itemID]);
  }
  return spans;
}

const marksInTurns = Effect.fnUntraced(function* <E>(
  turn: ReadWith<E>,
  units: readonly MarkUnit[],
  query: UnitQuery,
) {
  const lengths = yield* turn((db) => unitTextLengths(db, units));
  const groups: MarkUnit[][] = [];
  let size = 0;
  for (const [index, unit] of units.entries()) {
    const unitSize = lengths[index]! * query.positive.flat().length;
    const last = groups.at(-1);
    if (
      last !== undefined &&
      last.length < TURN_UNITS &&
      size + unitSize <= TURN_TERM_CHARACTERS
    ) {
      last.push(unit);
      size += unitSize;
    } else {
      groups.push([unit]);
      size = unitSize;
    }
  }
  const marks: UnitMarks[] = [];
  for (const group of groups)
    marks.push(...(yield* turn((db) => unitMarks(db, group, query))));
  return marks;
});

export interface FindOptions {
  readonly items: SearchIndexState;
  readonly unitsUpdating: boolean;
  readonly textStart?: number;
  readonly window?: number;
  readonly rowsPerTurn?: number;
  readonly cursor?: SearchCursor;
}

/** The groups of the hits of one kind for a search of one word, in the order of the answer: the word is the key of the paper, the record holds the whole word, its citation key starts with the word, and it holds only a longer word. An annotation, a note or an abstract is in the group of the whole word only for a short word (`isShortWord`). Each other hit is in the last group. */
const HIT_GROUP = { key: 0, wholeWord: 1, keyStart: 2, rest: 3 } as const;

type HitGroup = (typeof HIT_GROUP)[keyof typeof HIT_GROUP];

interface Ranked {
  readonly hit: SearchHit;
  readonly group: HitGroup;
  readonly score: number;
  readonly modified: string;
}

/** The first pass of an index: its hits by whole words and word starts. */
interface Found {
  readonly ranked: readonly Ranked[];
  /** The search is one short word that is common in the texts, so the hits with it come before the order of the kinds. */
  readonly wordFirst: boolean;
  readonly coverage: SearchIndexCoverage;
  readonly next: SearchCursor;
  /** The second pass. Null when no word of the search can match inside a word, and when the index cannot answer it. */
  readonly inside: Effect.Effect<{
    readonly ranked: readonly Ranked[];
    readonly more: boolean;
  }> | null;
}

function isShortWord(terms: SearchRequest["terms"]): boolean {
  const [term, ...others] = terms.flat();
  return (
    term !== undefined &&
    others.length === 0 &&
    !term.quoted &&
    !term.excluded &&
    Array.from(term.text).length <= SHORT_WORD
  );
}

const holdsWord = ({ group }: Ranked): boolean => group <= HIT_GROUP.wholeWord;

const RANKED_LAST = { group: HIT_GROUP.rest, score: 0 } as const;

export const INDEX_UNAVAILABLE: SearchIndexState = {
  _tag: "Unavailable",
  reason: "index",
};

const warnUnread = (error: unknown) =>
  Effect.logWarning("The search index could not be read").pipe(
    Effect.annotateLogs({ failure: failureFacts(error) }),
    withLogCategory("zotero-reads", "search"),
  );

export const indexFailed =
  (kinds: readonly SearchKind[]) =>
  (error: unknown): Effect.Effect<FoundUnits> =>
    Effect.as(warnUnread(error), foundNothing(kinds, INDEX_UNAVAILABLE));

const NO_MARKS: UnitMarks = { pageLabel: null, fields: [] };

export const noMarks = (request: MarksRequest): readonly UnitMarks[] =>
  request.units.map(() => NO_MARKS);

export const marksFailed =
  (request: MarksRequest) =>
  (error: unknown): Effect.Effect<readonly UnitMarks[]> =>
    Effect.as(warnUnread(error), noMarks(request));

export const citationsFailed = (
  error: unknown,
): Effect.Effect<FoundCitations> =>
  Effect.as(warnUnread(error), noCitations(INDEX_UNAVAILABLE));

export const unreadAsNull = (error: unknown): Effect.Effect<null> =>
  Effect.as(warnUnread(error), null);

const unreadIndex = (
  index: SearchIndexCoverage["index"],
  state: SearchIndexState,
): Found => ({
  ranked: [],
  wordFirst: false,
  coverage: { index, state, cut: false },
  next: {},
  inside: null,
});

const failedFor =
  (index: SearchIndexCoverage["index"]) =>
  (error: unknown): Effect.Effect<Found> =>
    Effect.as(warnUnread(error), unreadIndex(index, INDEX_UNAVAILABLE));

const KIND_ORDER: readonly SearchKind[] = SEARCH_KINDS;

const relevance =
  (libraryPlace: ReadonlyMap<number, number>, wordFirst: boolean) =>
  (a: Ranked, b: Ranked): number => {
    if (wordFirst && holdsWord(a) !== holdsWord(b))
      return holdsWord(a) ? -1 : 1;
    if (a.hit.kind !== b.hit.kind)
      return KIND_ORDER.indexOf(a.hit.kind) - KIND_ORDER.indexOf(b.hit.kind);
    if (a.group !== b.group) return a.group - b.group;
    if (a.score !== b.score) return b.score > a.score ? 1 : -1;
    if (a.modified !== b.modified) return a.modified < b.modified ? 1 : -1;
    if (a.hit.key !== b.hit.key) return a.hit.key < b.hit.key ? -1 : 1;
    return (
      libraryPlace.get(a.hit.libraryID)! - libraryPlace.get(b.hit.libraryID)!
    );
  };

interface KeyedPapers {
  readonly key: readonly number[];
  readonly keyStart: readonly number[];
}

const NO_KEYED_PAPERS: KeyedPapers = { key: [], keyStart: [] };

function papersWithKey(
  db: ZoteroDatabase,
  terms: SearchRequest["terms"],
  scope: SearchScope,
): KeyedPapers {
  const [term, ...others] = terms.flat();
  if (term === undefined || others.length > 0 || term.quoted || term.excluded)
    return NO_KEYED_PAPERS;
  const key = zoteroKeyOf(cleanQuery(term.text));
  const named = key === null ? [] : searchByZoteroKey(db, key, scope);
  const { whole = [], start = [] } = Object.groupBy(
    papersWithCitationKey(db, term.text, scope).values(),
    (cited) => (cited.whole ? "whole" : "start"),
  );
  return {
    key: [...named, ...whole.map(({ row }) => row)].map(({ itemID }) => itemID),
    keyStart: start.map(({ row }) => row.itemID),
  };
}

export const findUnits = <E>(
  readWith: ReadWith<E>,
  request: SearchRequest,
  {
    items,
    unitsUpdating,
    textStart = TEXT_START,
    window = UNIT_WINDOW,
    rowsPerTurn = WINDOW_UNITS_PER_TURN,
    cursor,
  }: FindOptions,
): Effect.Effect<FoundUnits> => {
  const turn = turnOf(readWith);
  const libraryIDs = [...new Set(request.libraryIDs)];
  const shortWord = isShortWord(request.terms);
  const unitKinds = request.kinds.filter(
    (kind) => kind !== "item" && kind !== PAGE_KIND,
  );

  const insideHits = (
    within: readonly number[] | undefined,
    strictCount: number,
    read: (limit: number) => Effect.Effect<readonly Ranked[], E>,
  ): NonNullable<Found["inside"]> => {
    const room =
      within === undefined ? window - strictCount : Number.MAX_SAFE_INTEGER - 1;
    return read(room + 1).pipe(
      Effect.map((rows) => ({
        ranked: rows.slice(0, room),
        more: rows.length > room,
      })),
      Effect.catch((error) =>
        Effect.as(warnUnread(error), { ranked: [], more: true }),
      ),
    );
  };

  const itemHits = (tokens: readonly (readonly SearchToken[])[]) =>
    Effect.gen(function* () {
      const query = unitQuery(request.terms, tokens, {
        lengths: PAPER_LENGTHS,
      });
      const within = items._tag === "Ready" ? request.within : undefined;
      const read = (match: string, broad: boolean) =>
        turn((db) =>
          within === undefined
            ? itemWindowRanks(db, {
                match,
                broad,
                window,
                below: cursor?.items,
              })
            : {
                more: false,
                ranks: itemSetRanks(db, { match, broad, itemIDs: within }),
              },
        );
      const asked = query !== null && libraryIDs.length > 0;
      const found =
        asked && (cursor === undefined || cursor.items !== undefined)
          ? yield* read(unitMatch(query), query.broad)
          : { more: false, ranks: [] };
      const whole =
        asked && cursor === undefined ? wholeWordQuery(query) : null;
      const wholeWord =
        whole === null ? [] : (yield* read(unitMatch(whole), false)).ranks;
      const keyed =
        cursor !== undefined || query === null || query.broad
          ? NO_KEYED_PAPERS
          : yield* turn((db) =>
              papersWithKey(db, request.terms, {
                libraryIDs,
                limit: within === undefined ? window : Number.MAX_SAFE_INTEGER,
              }),
            );
      const papers = within && new Set(within);
      const placed = (itemIDs: readonly number[]) =>
        itemIDs
          .filter((itemID) => papers?.has(itemID) ?? true)
          .map((itemID, rank) => ({ itemID, rank }));
      const ranked = new Map<number, ItemRank & Pick<Ranked, "group">>();
      // A paper of two groups stays in the one that comes last here.
      for (const [group, ranks] of [
        ["rest", found.ranks],
        ["keyStart", placed(keyed.keyStart)],
        ["wholeWord", wholeWord],
        ["key", placed(keyed.key)],
      ] as const)
        for (const rank of ranks)
          ranked.set(rank.itemID, { ...rank, group: HIT_GROUP[group] });
      const rows: ItemWindowRow[] = [];
      for (const ranks of Arr.chunksOf([...ranked.values()], rowsPerTurn))
        rows.push(
          ...(yield* turn((db) =>
            itemWindowRows(db, { ranks, libraryIDs, hit: request.hit }),
          )),
        );
      const hitOf = ({
        itemID,
        libraryID,
        key,
      }: Pick<ItemWindowRow, "itemID" | "libraryID" | "key">): SearchHit => ({
        kind: "item",
        key,
        libraryID,
        itemID,
        attachmentID: null,
        parentItemID: itemID,
      });
      const inside = asked ? insideMatch(query, PAPER_TEXTS) : null;
      const match =
        inside && cursor === undefined && !found.more
          ? { ...inside, strict: found.ranks.map(({ itemID }) => itemID) }
          : inside;
      return {
        ranked: rows.map((row) => ({
          hit: hitOf(row),
          group: ranked.get(row.itemID)!.group,
          score: row.score,
          modified: row.modified,
        })),
        wordFirst: false,
        coverage: {
          index: "items",
          state: items,
          cut: (query?.cut ?? false) || found.more,
          ...(query?.longPhrase && { longPhrase: true }),
          ...(query?.droppedTerms && { droppedTerms: true }),
        },
        next: found.more ? { items: found.ranks.at(-1)!.itemID } : {},
        inside:
          match !== null && (yield* turn(hasInsideItems))
            ? insideHits(within, found.ranks.length, (limit) =>
                turn((db) =>
                  insideItems(db, match, {
                    within,
                    libraryIDs,
                    hit: request.hit,
                    limit,
                  })
                    .filter(({ itemID }) => !ranked.has(itemID))
                    .map((row) => ({
                      ...RANKED_LAST,
                      hit: hitOf(row),
                      modified: row.modified,
                    })),
                ),
              )
            : null,
      } satisfies Found;
    }).pipe(Effect.catch(failedFor("items")));

  const setRanks = Effect.fnUntraced(function* (
    query: UnitQuery,
    within: readonly number[],
  ) {
    const match = unitMatch(query);
    const size = query.positive.flat().some(({ prefix }) => prefix)
      ? SET_PREFIX_UNIT_SPAN
      : SET_UNIT_SPAN;
    const itemIDs: number[] = [];
    for (const papers of Arr.chunksOf(within, SET_PAPERS_PER_TURN))
      for (const itemID of yield* turn((db) => unitItemIDsOfPapers(db, papers)))
        itemIDs.push(itemID);
    const ranks: ItemRank[] = [];
    for (const span of unitSpans(itemIDs, size))
      for (const rank of yield* turn((db) =>
        unitSetRanks(db, { match, itemIDs: span }),
      ))
        ranks.push(rank);
    return ranks;
  });

  const unitHits = (tokens: readonly (readonly SearchToken[])[]) =>
    Effect.gen(function* () {
      const meta = yield* turn(readUnitIndexMeta);
      const state: SearchIndexState =
        meta._tag === "ready"
          ? { _tag: "Ready", updating: unitsUpdating }
          : {
              _tag: "Building",
              ...(yield* turn((db) =>
                unitBuildProgress(
                  db,
                  meta._tag === "building" ? meta.cursor : 0,
                ),
              )),
            };
      const query = unitQuery(request.terms, tokens, {
        kinds: unitKinds,
        lengths: textLengths(textStart),
      });
      const asked =
        meta._tag === "outdated" || libraryIDs.length === 0 ? null : query;
      const within = state._tag === "Ready" ? request.within : undefined;
      const read = (
        of: UnitQuery | null,
        below?: number,
      ): Effect.Effect<ItemWindowRanks, E> => {
        if (of === null) return Effect.succeed(NO_RANKS);
        if (within !== undefined)
          return Effect.map(setRanks(of, within), (ranks) => ({
            more: false,
            ranks,
          }));
        return turn((db) =>
          unitWindowRanks(db, { match: unitMatch(of), window, below }),
        );
      };
      const first = cursor === undefined;
      const ranked = yield* read(
        first || cursor.units !== undefined ? asked : null,
        cursor?.units,
      );
      const { ranks: holding } = yield* read(
        shortWord && first && asked !== null ? wholeWordQuery(asked) : null,
      );
      const held = new Set(holding.map(({ itemID }) => itemID));
      const startsMatch = asked?.positive.flat().some(({ prefix }) => prefix);
      const groupOf = ({ itemID }: ItemRank): HitGroup =>
        shortWord && (!startsMatch || held.has(itemID))
          ? HIT_GROUP.wholeWord
          : HIT_GROUP.rest;
      const withWord = ranked.ranks.filter(
        (rank) => groupOf(rank) === HIT_GROUP.wholeWord,
      );
      const rows: Ranked[] = [];
      for (const [group, ranks] of Map.groupBy(
        [...holding, ...ranked.ranks.filter(({ itemID }) => !held.has(itemID))],
        groupOf,
      ))
        for (const chunk of Arr.chunksOf(ranks, rowsPerTurn))
          rows.push(
            ...(yield* turn((db) =>
              unitWindowRows(db, {
                ranks: chunk,
                libraryIDs,
                hit: request.hit,
              }),
            )).map(({ score, modified, ...hit }) => ({
              hit,
              group,
              score,
              modified,
            })),
          );
      const match = asked && insideMatch(asked, UNIT_TEXTS);
      const inside =
        match && first && !ranked.more
          ? { ...match, strict: ranked.ranks.map(({ itemID }) => itemID) }
          : match;
      return {
        ranked: rows,
        wordFirst:
          shortWord &&
          withWord.length >= COMMON_WORD_SHARE * ranked.ranks.length,
        coverage: {
          index: "units",
          state,
          cut: (query?.cut ?? false) || ranked.more,
          ...(query?.longPhrase && { longPhrase: true }),
          ...(query?.droppedTerms && { droppedTerms: true }),
          ...(query?.hasShortWord && { wordStartLetters: textStart }),
        },
        next: ranked.more ? { units: ranked.ranks.at(-1)!.itemID } : {},
        inside:
          inside &&
          insideHits(within, ranked.ranks.length, (limit) =>
            turn((db) =>
              insideUnits(db, inside, {
                kinds: unitKinds,
                within,
                libraryIDs,
                hit: request.hit,
                limit,
              }).map((unit) => ({
                ...RANKED_LAST,
                hit: {
                  kind: unit.kind,
                  key: unit.key,
                  libraryID: unit.libraryID,
                  itemID: unit.itemID,
                  attachmentID: unit.attachmentID,
                  parentItemID: unit.parentItemID,
                },
                modified: unit.modified,
              })),
            ),
          ),
      } satisfies Found;
    }).pipe(Effect.catch(failedFor("units")));

  return Effect.gen(function* () {
    if (request.kinds.length === 0)
      return foundNothing([], { _tag: "Ready", updating: false });
    const tokens = yield* turn((db) =>
      unitTokens(db, request.terms.flat().map(unitTermText)),
    );
    const found: Found[] = [
      ...(request.kinds.includes("item")
        ? [
            items._tag === "Unavailable"
              ? unreadIndex("items", items)
              : yield* itemHits(tokens),
          ]
        : []),
      ...(unitKinds.length > 0 ? [yield* unitHits(tokens)] : []),
    ];
    const next = found.reduce<SearchCursor>(
      (cursor, read) => ({ ...cursor, ...read.next }),
      {},
    );
    const last = Object.keys(next).length === 0;
    const inside: Ranked[] = [];
    const indexes: SearchIndexCoverage[] = [];
    for (const { coverage, inside: secondPass } of found) {
      if (secondPass === null) {
        indexes.push(coverage);
        continue;
      }
      // An inside hit comes after each hit by a whole word or a word start, so the pass waits until no index has a next window.
      const { ranked, more } = last
        ? yield* secondPass
        : { ranked: [], more: true };
      inside.push(...ranked);
      indexes.push({ ...coverage, cut: coverage.cut || more });
    }
    const order = relevance(
      new Map(libraryIDs.map((id, place) => [id, place])),
      found.some(({ wordFirst }) => wordFirst),
    );
    return {
      hits: [
        ...found
          .flatMap(({ ranked }) => ranked)
          .toSorted(order)
          .map(({ hit }) => hit),
        ...inside
          .toSorted(order)
          .map(({ hit }) => ({ ...hit, inside: true as const })),
      ],
      indexes,
      next: last ? null : next,
    };
  }).pipe(Effect.catch(indexFailed(request.kinds)));
};

/** The letters of the scripts that the Item Index can join to the other part of a name: zot_name writes no space after a family name that has none of the scripts that Zotero calls romanesque, and the Search Tokenizer splits only Chinese, Japanese and Korean at each letter. */
const JOINED_SCRIPTS =
  /[\p{L}--[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\p{sc=Hebrew}\p{sc=Arabic}\p{sc=Thai}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]]/v;

export const namedPapers = <E>(
  readWith: ReadWith<E>,
  { libraryID, names }: PaperNamesRequest,
  { items }: Pick<FindOptions, "items">,
): Effect.Effect<readonly number[] | null> => {
  if (
    items._tag !== "Ready" ||
    items.updating ||
    names.some((name) => JOINED_SCRIPTS.test(name))
  )
    return Effect.succeed(null);
  const turn = turnOf(readWith);
  return Effect.gen(function* () {
    const tokens = yield* turn((db) => unitTokens(db, names));
    return yield* turn((db) =>
      papersWithCreators(db, { names: tokens, libraryID, limit: UNIT_WINDOW }),
    );
  }).pipe(Effect.catch((error) => unreadAsNull(error)));
};

export const newestPapers = <E>(
  readWith: ReadWith<E>,
  request: NewestPapersRequest,
  { items }: Pick<FindOptions, "items">,
) =>
  items._tag !== "Ready" || items.updating
    ? Effect.succeed(null)
    : turnOf(readWith)((db) => readNewestPapers(db, request)).pipe(
        Effect.catch((error) => unreadAsNull(error)),
      );

export const markUnits = <E>(
  readWith: ReadWith<E>,
  request: MarksRequest,
  { textStart }: Pick<FindOptions, "textStart"> = {},
): Effect.Effect<readonly UnitMarks[]> => {
  const turn = turnOf(readWith);
  return Effect.gen(function* () {
    if (request.units.length === 0) return [];
    const tokens = yield* turn((db) =>
      unitTokens(db, request.terms.flat().map(unitTermText)),
    );
    const marksOf = (units: readonly MarkUnit[], lengths: WordLengths) => {
      const query = unitQuery(request.terms, tokens, { lengths });
      return query === null || units.length === 0
        ? Effect.succeed(units.map(() => NO_MARKS))
        : marksInTurns(turn, units, query);
    };
    const { papers = [], units = [] } = Object.groupBy(
      request.units,
      ({ kind }) => (kind === "item" ? "papers" : "units"),
    );
    const paperMarks = (yield* marksOf(papers, PAPER_LENGTHS)).values();
    const ownMarks = (yield* marksOf(units, textLengths(textStart))).values();
    return request.units.map(
      ({ kind }) =>
        (kind === "item" ? paperMarks : ownMarks).next().value ?? NO_MARKS,
    );
  }).pipe(Effect.catch(marksFailed(request)));
};
