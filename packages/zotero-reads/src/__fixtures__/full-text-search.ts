import type { DatabaseSync } from "node:sqlite";
import { Effect, Layer } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import { ensureSearchIndex } from "@zotlit/db/search";
import { fullTextSearch, writePendingDocuments } from "@zotlit/item-lookup";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { loadSearchTokenizer } from "#desktop/search-tokenizer.ts";
import { Connection, read } from "#worker/connection.ts";
import { hitsWithItems, ItemSearch } from "#worker/item-search.ts";
import type { ItemSearchRequest } from "#worker/item-search.ts";

const TOKENIZER_VERSION = 1;
const SLIP_TERMS = 8;
const BATCH_ROWS = 500;

export const FIXTURE_LIBRARY = hostLibrary();

export function withSearchTokenizer(sqlite: DatabaseSync): void {
  if (FIXTURE_LIBRARY !== null) loadSearchTokenizer(sqlite, FIXTURE_LIBRARY);
}

function indexed(db: ZoteroDatabase): ZoteroDatabase {
  ensureSearchIndex(db, TOKENIZER_VERSION);
  for (const _ of writePendingDocuments(db, BATCH_ROWS));
  return db;
}

export const layerFixtureItemSearch: Layer.Layer<
  ItemSearch,
  never,
  Connection
> = Layer.effect(ItemSearch)(
  Effect.map(Effect.service(Connection), (connection) =>
    ItemSearch.of({
      search: (request: ItemSearchRequest) =>
        Effect.scoped(
          Effect.flatMap(connection.borrow, (client) =>
            read(client, (c) =>
              hitsWithItems(
                c,
                fullTextSearch(indexed(c), {
                  ...request,
                  slipTerms: SLIP_TERMS,
                }),
              ),
            ),
          ),
        ),
      configure: () => Effect.void,
      status: Effect.succeed({
        kind: "ready",
        version: String(TOKENIZER_VERSION),
      }),
    }),
  ),
);
