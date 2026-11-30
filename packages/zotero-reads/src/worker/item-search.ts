import type {
  ChangeEvent,
  ReadsConfig,
  SearchHit,
  SearchIndexState,
  ZoteroReads,
} from "#contract/rpc.ts";
import { Context, Effect, Layer, Stream } from "effect";
import type { Rpc, RpcGroup } from "effect/rpc";

import { getItemsByKey } from "@zotlit/db";
import type { GroupIDMemo, Item, ZoteroDatabase } from "@zotlit/db";

import { Connection, read } from "./connection.ts";
import type { FullTextHit } from "./full-text.ts";
import { fullTextSearch } from "./full-text.ts";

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
    readonly search: (
      request: ItemSearchRequest,
    ) => Effect.Effect<
      readonly SearchHit[],
      | DbUnavailable
      | SearchIndexBuilding
      | SearchIndexIncomplete
      | SearchComponentMissing
    >;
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
  const memo: GroupIDMemo = new Map();
  const found = new Map<number, Item>();
  for (const [libraryID, group] of Map.groupBy(hits, (hit) => hit.libraryID))
    for (const item of getItemsByKey(
      client,
      group.map((hit) => hit.key),
      { libraryID, memo },
    ))
      found.set(item.itemID, item);
  return hits.flatMap((hit) => {
    const item = found.get(hit.itemID);
    return item ? [{ item, matches: hit.matches }] : [];
  });
}

export interface FullTextOptions {
  readonly slipTerms: number;
}

export const unanswered = (state: SearchIndexState) => {
  switch (state._tag) {
    case "Building":
      return new SearchIndexBuilding({ done: state.done, total: state.total });
    case "Incomplete":
      return new SearchIndexIncomplete({
        message: `The search index is not complete: ${state.problem}`,
      });
    case "ComponentMissing":
      return new SearchComponentMissing({ component: state.component });
    case "Unavailable":
      return new DbUnavailable({ message: state.problem });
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
      return ItemSearch.of({
        search: Effect.fn("ItemSearch.fullText.search")(function* (
          request: ItemSearchRequest,
        ) {
          return yield* Effect.scoped(
            Effect.gen(function* () {
              const client = yield* connection.borrow;
              const refused = unanswered(yield* state);
              if (refused !== null) return yield* refused;
              return yield* read(client, (c) =>
                hitsWithItems(
                  c,
                  fullTextSearch(c, {
                    ...request,
                    slipTerms: options.slipTerms,
                  }),
                ),
              );
            }),
          );
        }),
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

export const layerAbsentItemSearch: Layer.Layer<ItemSearch> = Layer.succeed(
  ItemSearch,
)(
  ItemSearch.of({
    search: Effect.fn("ItemSearch.absent.search")(function* () {
      return yield* new SearchComponentMissing({
        component: "search-tokenizer",
      });
    }),
    configure: Effect.fn("ItemSearch.absent.configure")(function* () {}),
    status: Effect.succeed<SearchIndexState>({
      _tag: "ComponentMissing",
      component: "search-tokenizer",
    }),
  }),
);
