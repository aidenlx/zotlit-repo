import type { ZoteroReads } from "#contract/rpc.ts";
import type {
  UnitHit,
  UnitIndexState,
  UnitSearchAnswer,
} from "#contract/unit-search.ts";
import { Array as Arr, Effect } from "effect";
import type { Rpc, RpcGroup } from "effect/rpc";

import type {
  ItemWindowRow,
  MarkUnit,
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
  papersWithCreators,
  readUnitIndexMeta,
  UNIT_RANKED_PER_HIT,
  unitBuildProgress,
  unitMarks,
  unitMatch,
  unitQuery,
  unitSetRanks,
  unitsOfPapers,
  unitTermText,
  unitTextLengths,
  unitTokens,
  unitWindow,
  unitWindowRanks,
  unitWindowRows,
} from "@zotlit/db/search";
import { UNIT_WINDOW } from "@zotlit/db/search/limits";
import type {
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
import { foundNothing, SEARCH_KINDS } from "@zotlit/item-query";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";

import type { ReadWith } from "./item-scan.ts";

import { UNIT_KINDS } from "#contract/unit-search.ts";

export type UnitSearchRequest = Rpc.Payload<
  Rpc.ExtractTag<RpcGroup.Rpcs<typeof ZoteroReads>, "SearchUnits">
>;

export interface UnitSearchOptions {
  readonly window?: number;
}

const TURN_TERM_CHARACTERS = 100_000;

const TURN_UNITS = 200;

const WINDOW_UNITS_PER_TURN = 250;

const SET_PAPERS_PER_TURN = 100;

const SET_UNITS_PER_TURN = 5000;

/** The span of the unit IDs of one turn: SQLite also reads the matches of other papers between them. The longest turn for a word in most of 650,000 units is 14 ms with the first span and 17 ms with the second. A prefix costs the same in each turn, so it gets fewer turns. */
const SET_UNIT_SPAN = 80_000;
const SET_PREFIX_UNIT_SPAN = 160_000;

const READY: UnitIndexState = { _tag: "Ready" };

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

const readUnitIndexState = Effect.fnUntraced(function* <E>(turn: ReadWith<E>) {
  const meta = yield* turn(readUnitIndexMeta);
  const state: UnitIndexState =
    meta._tag === "ready"
      ? READY
      : {
          _tag: "Building",
          ...(yield* turn((db) =>
            unitBuildProgress(db, meta._tag === "building" ? meta.cursor : 0),
          )),
        };
  return { meta, state };
});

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

export const searchUnits = Effect.fnUntraced(function* <E>(
  readWith: ReadWith<E>,
  request: UnitSearchRequest,
  { window = UNIT_WINDOW }: UnitSearchOptions = {},
) {
  const turn = turnOf(readWith);
  const { meta, state } = yield* readUnitIndexState(turn);
  const answer = (
    hits: readonly UnitHit[],
    cut: boolean,
  ): UnitSearchAnswer => ({
    hits,
    state,
    cut,
  });
  const libraryIDs = [...new Set(request.libraryIDs)];
  if (meta._tag === "outdated" || request.limit <= 0 || libraryIDs.length === 0)
    return answer([], false);
  const tokens = yield* turn((db) =>
    unitTokens(db, request.terms.flat().map(unitTermText)),
  );
  const query = unitQuery(request.terms, tokens, request.kinds);
  if (query === null) return answer([], false);
  const match = unitMatch(query);
  const read = (take: number) =>
    turn((db) =>
      unitWindow(db, { match, libraryIDs, limit: request.limit, window, take }),
    );
  const first = yield* read(
    Math.min(window, request.limit * UNIT_RANKED_PER_HIT),
  );
  const found =
    first.rows.length < request.limit && first.ranked < first.seen
      ? yield* read(window)
      : first;
  const marks = yield* marksInTurns(turn, found.rows, query);
  const hits = found.rows.map((row, index): UnitHit => ({
    ...row,
    ranges: Object.fromEntries(
      marks[index]!.fields.flatMap(({ field, ranges }) =>
        ranges.length === 0 ? [] : [[field, ranges]],
      ),
    ),
  }));
  return answer(hits, query.cut || found.more);
});

export interface FindOptions {
  readonly items: SearchIndexState;
  readonly unitsUpdating: boolean;
  readonly window?: number;
  readonly rowsPerTurn?: number;
  readonly cursor?: SearchCursor;
}

interface Ranked {
  readonly hit: SearchHit;
  readonly score: number;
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
    Effect.annotateLogs({
      problem: error instanceof Error ? error.message : String(error),
    }),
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

export const namesFailed = (error: unknown): Effect.Effect<null> =>
  Effect.as(warnUnread(error), null);

const failedFor =
  (kinds: readonly SearchKind[]) =>
  (error: unknown): Effect.Effect<Found> =>
    Effect.map(indexFailed(kinds)(error), ({ indexes }) => ({
      ranked: [],
      indexes,
      next: {},
    }));

const relevance =
  (libraryPlace: ReadonlyMap<number, number>) =>
  (a: Ranked, b: Ranked): number => {
    if (a.hit.kind !== b.hit.kind)
      return (
        SEARCH_KINDS.indexOf(a.hit.kind) - SEARCH_KINDS.indexOf(b.hit.kind)
      );
    if (a.score !== b.score) return b.score - a.score;
    if (a.hit.key !== b.hit.key) return a.hit.key < b.hit.key ? -1 : 1;
    return (
      libraryPlace.get(a.hit.libraryID)! - libraryPlace.get(b.hit.libraryID)!
    );
  };

export const findUnits = <E>(
  readWith: ReadWith<E>,
  request: SearchRequest,
  {
    items,
    unitsUpdating,
    window = UNIT_WINDOW,
    rowsPerTurn = WINDOW_UNITS_PER_TURN,
    cursor,
  }: FindOptions,
): Effect.Effect<FoundUnits> => {
  const turn = turnOf(readWith);
  const libraryIDs = [...new Set(request.libraryIDs)];
  const unitKinds = UNIT_KINDS.filter((kind) => request.kinds.includes(kind));

  const itemHits = (tokens: readonly (readonly SearchToken[])[]) =>
    Effect.gen(function* () {
      const query = unitQuery(request.terms, tokens);
      const within = items._tag === "Ready" ? request.within : undefined;
      const found =
        query === null || libraryIDs.length === 0
          ? { more: false, ranks: [] }
          : yield* turn((db) =>
              within === undefined
                ? itemWindowRanks(db, {
                    match: unitMatch(query),
                    window,
                    below: cursor?.items,
                  })
                : {
                    more: false,
                    ranks: itemSetRanks(db, {
                      match: unitMatch(query),
                      itemIDs: within,
                    }),
                  },
            );
      const rows: ItemWindowRow[] = [];
      for (const ranks of Arr.chunksOf(found.ranks, rowsPerTurn))
        rows.push(
          ...(yield* turn((db) =>
            itemWindowRows(db, { ranks, libraryIDs, hit: request.hit }),
          )),
        );
      return {
        ranked: rows.map(({ itemID, libraryID, key, score }) => ({
          hit: {
            kind: "item",
            key,
            libraryID,
            itemID,
            attachmentID: null,
            parentItemID: itemID,
          },
          score,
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
    const size = query.prefix ? SET_PREFIX_UNIT_SPAN : SET_UNIT_SPAN;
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
      const { meta, state } = yield* readUnitIndexState(turn);
      const query = unitQuery(request.terms, tokens, unitKinds);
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
        ranked: rows.map(({ score, ...hit }) => ({ hit, score })),
        indexes: [
          {
            index: "units",
            state:
              state._tag === "Ready"
                ? { _tag: "Ready", updating: unitsUpdating }
                : state,
            cut: (query?.cut ?? false) || ranked.more || moved.more,
            ...(query?.longPhrase && { longPhrase: true }),
            ...(query?.droppedTerms && { droppedTerms: true }),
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
  }).pipe(Effect.catch((error) => namesFailed(error)));
};

export const markUnits = <E>(
  readWith: ReadWith<E>,
  request: MarksRequest,
): Effect.Effect<readonly UnitMarks[]> => {
  const turn = turnOf(readWith);
  return Effect.gen(function* () {
    if (request.units.length === 0) return [];
    const tokens = yield* turn((db) =>
      unitTokens(db, request.terms.flat().map(unitTermText)),
    );
    const query = unitQuery(request.terms, tokens);
    if (query === null) return noMarks(request);
    return yield* marksInTurns(turn, request.units, query);
  }).pipe(Effect.catch(marksFailed(request)));
};
