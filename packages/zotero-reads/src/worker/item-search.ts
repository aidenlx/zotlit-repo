import type {
  ChangeEvent,
  ReadsConfig,
  SearchHit,
  SearchIndexState,
  ZoteroReads,
} from "#contract/rpc.ts";
import type { Scope } from "effect";
import { Array as Arr, Context, Effect, Layer, Stream } from "effect";
import type { Rpc, RpcGroup } from "effect/rpc";

import { getSearchHitItems } from "@zotlit/db";
import type { ZoteroDatabase } from "@zotlit/db";
import { foundNothing } from "@zotlit/item-query";
import type {
  FoundUnits,
  MarksRequest,
  NewestPapersRequest,
  PaperNamesRequest,
  SearchCursor,
  SearchHit as UnitSearchHit,
  SearchIndexState as IndexCoverageState,
  SearchRequest,
  UnitMarks,
} from "@zotlit/item-query";

import { Connection, read } from "./connection.ts";
import type { FullTextHit, FullTextRequest, NewestPaths } from "./full-text.ts";
import { fullTextSearch } from "./full-text.ts";
import type { ReadWith } from "./item-scan.ts";
import { withItemQueryScheduler } from "./item-scan.ts";
import {
  findUnits,
  indexFailed,
  markUnits,
  marksFailed,
  namedPapers,
  unreadAsNull,
  newestPapers,
  noMarks,
} from "./unit-search.ts";

import {
  DbUnavailable,
  READY,
  SearchComponentMissing,
  SearchIndexBuilding,
  SearchIndexIncomplete,
} from "#contract/rpc.ts";

export type ItemSearchRequest = Rpc.Payload<
  Rpc.ExtractTag<RpcGroup.Rpcs<typeof ZoteroReads>, "SearchItems">
>;

export class ItemSearch extends Context.Service<
  ItemSearch,
  {
    /** Counts a search from its message until the scope closes: the build of the index takes no step in that time. */
    readonly countRequest: Effect.Effect<void, never, Scope.Scope>;
    readonly search: (
      request: ItemSearchRequest,
    ) => Effect.Effect<
      readonly SearchHit[],
      | DbUnavailable
      | SearchIndexBuilding
      | SearchIndexIncomplete
      | SearchComponentMissing
    >;
    readonly find: (request: SearchRequest) => Effect.Effect<FoundUnits>;
    readonly findNext: (
      request: SearchRequest,
      cursor: SearchCursor,
    ) => Effect.Effect<FoundUnits>;
    readonly namedPapers: (
      request: PaperNamesRequest,
    ) => Effect.Effect<readonly number[] | null>;
    readonly newestPapers: (
      request: NewestPapersRequest,
    ) => Effect.Effect<
      readonly Pick<UnitSearchHit, "itemID" | "libraryID">[] | null
    >;
    readonly marks: (
      request: MarksRequest,
    ) => Effect.Effect<readonly UnitMarks[]>;
    readonly configure: (config: ReadsConfig) => Effect.Effect<void>;
    readonly status: Effect.Effect<SearchIndexState>;
    readonly changes?: Stream.Stream<SearchIndexEvent>;
  }
>()("zotlit/zotero-reads/ItemSearch") {}

export type SearchIndexEvent = Extract<
  ChangeEvent,
  { readonly _tag: "search-index" }
>;

export function hitsWithItems(
  client: ZoteroDatabase,
  hits: readonly FullTextHit[],
): SearchHit[] {
  const found = new Map(
    getSearchHitItems(
      client,
      hits.map((hit) => hit.itemID),
    ).map((item) => [item.itemID, item]),
  );
  return hits.flatMap((hit) => {
    const item = found.get(hit.itemID);
    if (!item) return [];
    const citationKey = item.fields.citationKey;
    return [
      {
        item,
        matches: hit.matches,
        fieldMatches:
          hit.citationKeyPrefix > 0 && citationKey
            ? [
                ...hit.fieldMatches,
                {
                  field: "citationKey" as const,
                  text: citationKey,
                  ranges: [
                    [
                      0,
                      Math.min(hit.citationKeyPrefix, citationKey.length),
                    ] as [number, number],
                  ],
                },
              ]
            : hit.fieldMatches,
      },
    ];
  });
}

const ITEM_READ_HITS = 50;

export const searchItemHits = Effect.fnUntraced(function* <E>(
  readWith: ReadWith<E>,
  request: FullTextRequest,
) {
  const turn: ReadWith<E> = (f) => Effect.andThen(Effect.yieldNow, readWith(f));
  const hits = yield* fullTextSearch(turn, request);
  const found: SearchHit[] = [];
  for (const chunk of Arr.chunksOf(hits, ITEM_READ_HITS))
    found.push(...(yield* turn((c) => hitsWithItems(c, chunk))));
  return found;
});

export interface FullTextOptions {
  readonly slipTerms: number;
  /** The fewest letters of a word that also matches the start of a longer word in a text. A host with little memory gives a longer one than the default. */
  readonly textStart?: number;
  readonly rankWindow?: number;
  readonly newestPaths?: NewestPaths;
  readonly unitWindow?: number;
}

const itemIndexCoverage = (state: SearchIndexState): IndexCoverageState => {
  switch (state._tag) {
    case "Idle":
    case "Ready":
      return { _tag: "Ready", updating: false };
    case "Building":
      return { _tag: "Building", done: state.done, total: state.total };
    case "Incomplete":
    case "Unavailable":
      return { _tag: "Unavailable", reason: "index" };
    case "ComponentMissing":
      return { _tag: "Unavailable", reason: state.component };
  }
};

export const unanswered = (state: SearchIndexState) => {
  switch (state._tag) {
    case "Building":
      return SearchIndexBuilding.make({ done: state.done, total: state.total });
    case "Incomplete":
      return SearchIndexIncomplete.make({
        message: `The search index is not complete: ${state.problem}`,
      });
    case "ComponentMissing":
      return SearchComponentMissing.make({ component: state.component });
    case "Unavailable":
      return DbUnavailable.make({ message: state.problem });
    default:
      return null;
  }
};

export const searchIndexEvent = (
  state: SearchIndexState,
): SearchIndexEvent => ({
  _tag: "search-index",
  state,
});

export const layerFullTextItemSearch = (
  options: FullTextOptions,
): Layer.Layer<ItemSearch, never, Connection> =>
  Layer.effect(ItemSearch)(
    Effect.gen(function* () {
      const connection = yield* Connection;
      const index = connection.searchIndex;
      const state = index?.state ?? Effect.succeed(READY);
      const onIndex = <A>(
        unavailable: (items: IndexCoverageState) => A,
        use: (
          readWith: ReadWith<DbUnavailable>,
          items: IndexCoverageState,
          unitsUpdating: boolean,
        ) => Effect.Effect<A>,
        failed: (error: unknown) => Effect.Effect<A>,
      ) =>
        Effect.gen(function* () {
          const now = yield* state;
          const items = itemIndexCoverage(now);
          const incomplete = now._tag === "Incomplete";
          if (items._tag === "Unavailable" && !incomplete)
            return unavailable(items);
          return yield* Effect.scoped(
            Effect.flatMap(connection.borrow, (client) =>
              use((f) => read(client, f), items, incomplete),
            ),
          );
        }).pipe(Effect.catch((error) => failed(error)));
      const findFrom = (request: SearchRequest, cursor?: SearchCursor) =>
        onIndex(
          (items) => foundNothing(request.kinds, items),
          (readWith, items, unitsUpdating) =>
            findUnits(readWith, request, {
              items,
              unitsUpdating,
              textStart: options.textStart,
              window: options.unitWindow,
              ...(cursor !== undefined && { cursor }),
            }),
          indexFailed(request.kinds),
        );
      return ItemSearch.of({
        countRequest: index?.countRequest ?? Effect.void,
        search: Effect.fn("ItemSearch.fullText.search")(function* (
          request: ItemSearchRequest,
        ) {
          return yield* Effect.scoped(
            Effect.gen(function* () {
              const client = yield* connection.borrow;
              const stateResult = yield* state;
              const refused = unanswered(stateResult);
              if (refused !== null) return yield* refused;
              return yield* searchItemHits((f) => read(client, f), {
                ...request,
                ...options,
              });
            }),
          ).pipe(withItemQueryScheduler);
        }),
        find: Effect.fn("ItemSearch.fullText.find")((request: SearchRequest) =>
          findFrom(request),
        ),
        findNext: Effect.fn("ItemSearch.fullText.findNext")(
          (request: SearchRequest, cursor: SearchCursor) =>
            findFrom(request, cursor),
        ),
        namedPapers: Effect.fn("ItemSearch.fullText.namedPapers")(
          (request: PaperNamesRequest) =>
            onIndex<readonly number[] | null>(
              () => null,
              (readWith, items) => namedPapers(readWith, request, { items }),
              unreadAsNull,
            ),
        ),
        newestPapers: Effect.fn("ItemSearch.fullText.newestPapers")(
          (request: NewestPapersRequest) =>
            onIndex(
              () => null,
              (readWith, items) => newestPapers(readWith, request, { items }),
              unreadAsNull,
            ),
        ),
        marks: Effect.fn("ItemSearch.fullText.marks")((request: MarksRequest) =>
          onIndex(
            () => noMarks(request),
            (readWith) => markUnits(readWith, request, options),
            marksFailed(request),
          ),
        ),
        configure: Effect.fn("ItemSearch.fullText.configure")(function* () {}),
        status: state.pipe(Effect.withSpan("ItemSearch.fullText.status")),
        ...(index && {
          changes: Stream.map(index.changes, (state) =>
            searchIndexEvent(state),
          ),
        }),
      });
    }),
  );

const NO_TOKENIZER: IndexCoverageState = {
  _tag: "Unavailable",
  reason: "search-tokenizer",
};

export const layerAbsentItemSearch: Layer.Layer<ItemSearch> = Layer.succeed(
  ItemSearch,
)(
  ItemSearch.of({
    countRequest: Effect.void,
    search: Effect.fn("ItemSearch.absent.search")(function* () {
      return yield* SearchComponentMissing.make({
        component: "search-tokenizer",
      });
    }),
    find: Effect.fn("ItemSearch.absent.find")((request: SearchRequest) =>
      Effect.succeed(foundNothing(request.kinds, NO_TOKENIZER)),
    ),
    findNext: Effect.fn("ItemSearch.absent.findNext")(
      (request: SearchRequest) =>
        Effect.succeed(foundNothing(request.kinds, NO_TOKENIZER)),
    ),
    namedPapers: Effect.fn("ItemSearch.absent.namedPapers")(() =>
      Effect.succeed(null),
    ),
    newestPapers: Effect.fn("ItemSearch.absent.newestPapers")(() =>
      Effect.succeed(null),
    ),
    marks: Effect.fn("ItemSearch.absent.marks")((request: MarksRequest) =>
      Effect.succeed(noMarks(request)),
    ),
    configure: Effect.fn("ItemSearch.absent.configure")(function* () {}),
    status: Effect.succeed<SearchIndexState>({
      _tag: "ComponentMissing",
      component: "search-tokenizer",
    }),
  }),
);
