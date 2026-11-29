import type { ReadsConfig, SearchHit } from "#contract/rpc.ts";
import type {
  ChangeEvent,
  SearchIndexBuilding,
  SearchIndexIncomplete,
} from "#contract/rpc.ts";
import type { Stream } from "effect";
import { Context, Effect, Layer } from "effect";

import { getItemsByKey } from "@zotlit/db";
import type { GroupIDMemo, Item, ZoteroDatabase } from "@zotlit/db";
import { fullTextSearch } from "@zotlit/item-lookup";
import type { FullTextHit } from "@zotlit/item-lookup";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";

import { Connection, read } from "./connection.ts";

import { DbUnavailable } from "#contract/rpc.ts";

export interface ItemSearchRequest {
  readonly libraryIDs: readonly number[];
  readonly query: string;
  readonly limit: number;
  readonly uses?: Readonly<Record<string, number>>;
  readonly cited?: readonly string[];
}

export class ItemSearch extends Context.Service<
  ItemSearch,
  {
    readonly search: (
      request: ItemSearchRequest,
    ) => Effect.Effect<
      readonly SearchHit[],
      DbUnavailable | SearchIndexBuilding | SearchIndexIncomplete
    >;
    readonly configure: (config: ReadsConfig) => Effect.Effect<void>;
    readonly status: Effect.Effect<PackBinaryStatus>;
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
  readonly tokenizerVersion: number;
}

export const layerFullTextItemSearch = (
  options: FullTextOptions,
): Layer.Layer<ItemSearch, never, Connection> =>
  Layer.effect(ItemSearch)(
    Effect.gen(function* () {
      const connection = yield* Connection;
      const ready = connection.searchReady ?? Effect.void;
      return ItemSearch.of({
        search: Effect.fn("ItemSearch.fullText.search")(function* (
          request: ItemSearchRequest,
        ) {
          yield* ready;
          return yield* Effect.scoped(
            Effect.flatMap(connection.borrow, (client) =>
              read(client, (c) =>
                hitsWithItems(
                  c,
                  fullTextSearch(c, {
                    ...request,
                    slipTerms: options.slipTerms,
                  }),
                ),
              ),
            ),
          );
        }),
        configure: Effect.fn("ItemSearch.fullText.configure")(function* () {}),
        status: Effect.map(Effect.result(ready), (built): PackBinaryStatus =>
          built._tag === "Success"
            ? { kind: "ready", version: String(options.tokenizerVersion) }
            : { kind: "failed", detail: built.failure.message },
        ).pipe(Effect.withSpan("ItemSearch.fullText.status")),
      });
    }),
  );

export const NO_SEARCH_TOKENIZER =
  "Search needs the search component of ZotLit Resource Pack";

const absentStatus = Effect.succeed<PackBinaryStatus>({ kind: "pack-absent" });

export const layerAbsentItemSearch = (
  message: string,
): Layer.Layer<ItemSearch> =>
  Layer.succeed(ItemSearch)(
    ItemSearch.of({
      search: Effect.fn("ItemSearch.absent.search")(function* () {
        return yield* new DbUnavailable({ message });
      }),
      configure: Effect.fn("ItemSearch.absent.configure")(function* () {}),
      status: absentStatus,
    }),
  );
