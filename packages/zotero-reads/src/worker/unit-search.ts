import { Array as Arr, Effect } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import type {
  ItemRank,
  ItemWindowRow,
  MarkUnit,
  SearchScope,
  SearchToken,
  UnitQuery,
  UnitRank,
  UnitRow,
  UnitWindowRanks,
} from "@zotlit/db/search";
import {
  itemSetRanks,
  itemWindowRanks,
  itemWindowRows,
  newestPapers as readNewestPapers,
  papersWithCreators,
  readUnitIndexMeta,
  searchByZoteroKey,
  unitBuildProgress,
  unitMarks,
  unitMatch,
  unitQuery,
  unitSetRanks,
  unitsOfPapers,
  unitTermText,
  unitTextLengths,
  unitTokens,
  unitWindowRanks,
  unitWindowRows,
  wholeWordMatch,
} from "@zotlit/db/search";
import { PAPER_START, TEXT_START, UNIT_WINDOW } from "@zotlit/db/search/limits";
import type {
  FoundCitations,
  FoundUnits,
  MarksRequest,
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

/** The span of the unit IDs of one turn: SQLite also reads the matches of other papers between them. A prefix costs the same in each turn, so it gets fewer turns. */
const SET_UNIT_SPAN = 80_000;
const SET_PREFIX_UNIT_SPAN = 160_000;

const NO_RANKS: UnitWindowRanks = { more: false, ranks: [] };

const turnOf =
  <E>(readWith: ReadWith<E>): ReadWith<E> =>
  (f) =>
    Effect.andThen(Effect.yieldNow, readWith(f));

function unitSpans(unitIDs: readonly number[], size: number): number[][] {
  const spans: number[][] = [];
  for (const unitID of unitIDs.toSorted((a, b) => a - b)) {
    const last = spans.at(-1);
    if (
      last !== undefined &&
      last.length < SET_UNITS_PER_TURN &&
      unitID - last[0]! < size
    )
      last.push(unitID);
    else spans.push([unitID]);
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

/** The groups of the papers of a search of one word, in the order of the answer: the word is the key of the paper, the paper holds the whole word, its citation key starts with the word, and it holds only a longer word. Each other hit is in the last group. */
const PAPER_GROUP = { key: 0, wholeWord: 1, keyStart: 2, rest: 3 } as const;

type PaperGroup = (typeof PAPER_GROUP)[keyof typeof PAPER_GROUP];

interface Ranked {
  readonly hit: SearchHit;
  readonly group: PaperGroup;
  readonly score: number;
  readonly modified: string;
}

interface Found {
  readonly ranked: readonly Ranked[];
  readonly indexes: readonly SearchIndexCoverage[];
  readonly next: SearchCursor;
}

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

const failedFor =
  (kinds: readonly SearchKind[]) =>
  (error: unknown): Effect.Effect<Found> =>
    Effect.map(indexFailed(kinds)(error), ({ indexes }) => ({
      ranked: [],
      indexes,
      next: {},
    }));

const KIND_ORDER: readonly SearchKind[] = SEARCH_KINDS;

const relevance =
  (libraryPlace: ReadonlyMap<number, number>) =>
  (a: Ranked, b: Ranked): number => {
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
  const unitKinds = request.kinds.filter(
    (kind) => kind !== "item" && kind !== PAGE_KIND,
  );

  const itemHits = (tokens: readonly (readonly SearchToken[])[]) =>
    Effect.gen(function* () {
      const query = unitQuery(request.terms, tokens);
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
      const found = asked
        ? yield* read(unitMatch(query), query.broad)
        : { more: false, ranks: [] };
      const whole =
        asked && cursor === undefined ? wholeWordMatch(query) : null;
      const wholeWord = whole === null ? [] : (yield* read(whole, false)).ranks;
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
          ranked.set(rank.itemID, { ...rank, group: PAPER_GROUP[group] });
      const rows: ItemWindowRow[] = [];
      for (const ranks of Arr.chunksOf([...ranked.values()], rowsPerTurn))
        rows.push(
          ...(yield* turn((db) =>
            itemWindowRows(db, { ranks, libraryIDs, hit: request.hit }),
          )),
        );
      return {
        ranked: rows.map(({ itemID, libraryID, key, modified, score }) => ({
          hit: {
            kind: "item",
            key,
            libraryID,
            itemID,
            attachmentID: null,
            parentItemID: itemID,
          },
          group: ranked.get(itemID)!.group,
          score,
          modified,
        })),
        indexes: [
          {
            index: "items",
            state: items,
            cut: (query?.cut ?? false) || found.more,
            ...(query?.longPhrase && { longPhrase: true }),
            ...(query?.droppedTerms && { droppedTerms: true }),
          },
        ],
        next: found.more ? { items: found.ranks.at(-1)!.itemID } : {},
      } satisfies Found;
    }).pipe(Effect.catch(failedFor(["item"])));

  const setRanks = Effect.fnUntraced(function* (
    query: UnitQuery,
    within: readonly number[],
  ) {
    const match = unitMatch(query);
    const size = query.positive.flat().some(({ prefix }) => prefix)
      ? SET_PREFIX_UNIT_SPAN
      : SET_UNIT_SPAN;
    const unitIDs: number[] = [];
    for (const papers of Arr.chunksOf(within, SET_PAPERS_PER_TURN))
      for (const unitID of yield* turn((db) => unitsOfPapers(db, papers)))
        unitIDs.push(unitID);
    const ranks: UnitRank[] = [];
    for (const span of unitSpans(unitIDs, size))
      for (const rank of yield* turn((db) =>
        unitSetRanks(db, { match, unitIDs: span }),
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
        start: textStart,
      });
      const match =
        meta._tag === "outdated" || query === null || libraryIDs.length === 0
          ? null
          : unitMatch(query);
      const read = (range: {
        readonly below?: number | undefined;
        readonly above?: number;
      }) =>
        match === null
          ? Effect.succeed(NO_RANKS)
          : turn((db) => unitWindowRanks(db, { match, window, ...range }));
      const units = cursor?.units;
      const ranked =
        request.within !== undefined &&
        query !== null &&
        match !== null &&
        state._tag === "Ready"
          ? { more: false, ranks: yield* setRanks(query, request.within) }
          : yield* read({ below: units?.below });
      const moved =
        units === undefined || ranked.more
          ? NO_RANKS
          : yield* read({ above: units.top });
      const rows: UnitRow[] = [];
      for (const ranks of Arr.chunksOf(
        [...ranked.ranks, ...moved.ranks],
        rowsPerTurn,
      ))
        rows.push(
          ...(yield* turn((db) =>
            unitWindowRows(db, { ranks, libraryIDs, hit: request.hit }),
          )),
        );
      return {
        ranked: rows.map(({ score, modified, ...hit }) => ({
          hit,
          group: PAPER_GROUP.rest,
          score,
          modified,
        })),
        indexes: [
          {
            index: "units",
            state,
            cut: (query?.cut ?? false) || ranked.more || moved.more,
            ...(query?.longPhrase && { longPhrase: true }),
            ...(query?.droppedTerms && { droppedTerms: true }),
            ...(query?.hasShortWord && { wordStartLetters: textStart }),
          },
        ],
        next: ranked.more
          ? {
              units: {
                below: ranked.ranks.at(-1)!.unitID,
                top: units?.top ?? ranked.ranks[0]!.unitID,
              },
            }
          : {},
      } satisfies Found;
    }).pipe(Effect.catch(failedFor(unitKinds)));

  return Effect.gen(function* () {
    if (request.kinds.length === 0)
      return foundNothing([], { _tag: "Ready", updating: false });
    const tokens = yield* turn((db) =>
      unitTokens(db, request.terms.flat().map(unitTermText)),
    );
    const reads = (index: keyof SearchCursor) =>
      cursor === undefined || cursor[index] !== undefined;
    const found: Found[] = [
      ...(request.kinds.includes("item") && reads("items")
        ? [
            items._tag === "Unavailable"
              ? ({
                  ranked: [],
                  indexes: [{ index: "items", state: items, cut: false }],
                  next: {},
                } satisfies Found)
              : yield* itemHits(tokens),
          ]
        : []),
      ...(unitKinds.length > 0 && reads("units")
        ? [yield* unitHits(tokens)]
        : []),
    ];
    const libraryPlace = new Map(libraryIDs.map((id, place) => [id, place]));
    const next = found.reduce<SearchCursor>(
      (cursor, read) => ({ ...cursor, ...read.next }),
      {},
    );
    return {
      hits: found
        .flatMap(({ ranked }) => ranked)
        .toSorted(relevance(libraryPlace))
        .map(({ hit }) => hit),
      indexes: found.flatMap(({ indexes }) => indexes),
      next: Object.keys(next).length === 0 ? null : next,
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
  limit: number,
  { items }: Pick<FindOptions, "items">,
) =>
  items._tag !== "Ready" || items.updating
    ? Effect.succeed(null)
    : turnOf(readWith)((db) => readNewestPapers(db, limit)).pipe(
        Effect.catch((error) => unreadAsNull(error)),
      );

export const markUnits = <E>(
  readWith: ReadWith<E>,
  request: MarksRequest,
  { textStart = TEXT_START }: Pick<FindOptions, "textStart"> = {},
): Effect.Effect<readonly UnitMarks[]> => {
  const turn = turnOf(readWith);
  return Effect.gen(function* () {
    if (request.units.length === 0) return [];
    const tokens = yield* turn((db) =>
      unitTokens(db, request.terms.flat().map(unitTermText)),
    );
    const marksOf = (units: readonly MarkUnit[], start: number) => {
      const query = unitQuery(request.terms, tokens, { start });
      return query === null || units.length === 0
        ? Effect.succeed(units.map(() => NO_MARKS))
        : marksInTurns(turn, units, query);
    };
    const { papers = [], units = [] } = Object.groupBy(
      request.units,
      ({ kind }) => (kind === "item" ? "papers" : "units"),
    );
    const paperMarks = (yield* marksOf(papers, PAPER_START)).values();
    const ownMarks = (yield* marksOf(units, textStart)).values();
    return request.units.map(
      ({ kind }) =>
        (kind === "item" ? paperMarks : ownMarks).next().value ?? NO_MARKS,
    );
  }).pipe(Effect.catch(marksFailed(request)));
};
