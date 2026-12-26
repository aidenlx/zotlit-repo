import { Effect, Layer } from "effect";
import { DatabaseSync } from "node:sqlite";

import type { ZoteroDatabase, ZoteroWriteDatabase } from "@zotlit/db";
import { readDatabaseLayout } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { connectClient } from "@zotlit/db/client/node";
import type { LocalSearchSource } from "@zotlit/db/search";
import { followLocalSearchIndex, writeLocalSearchStep, writeLocalUnitStep } from "@zotlit/db/search";
import type { SearchCursor, SearchRequest } from "@zotlit/item-query";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { loadSearchTokenizer } from "#desktop/search-tokenizer.ts";
import { Connection, read } from "#worker/connection.ts";
import { fullTextSearch } from "#worker/full-text.ts";
import { hitsWithItems, ItemSearch } from "#worker/item-search.ts";
import type { ItemSearchRequest } from "#worker/item-search.ts";
import type { ReadWith } from "#worker/item-scan.ts";
import type { DbUnavailable } from "#contract/rpc.ts";
import {
  findUnits,
  indexFailed,
  markUnits,
  marksFailed,
  namedPapers,
  unreadAsNull,
  newestPapers,
} from "#worker/unit-search.ts";

const TOKENIZER_VERSION = 1;
const SLIP_TERMS = 8;
const BATCH_ROWS = 500;

export const FIXTURE_LIBRARY = hostLibrary();

export function withSearchTokenizer(sqlite: DatabaseSync): void {
  if (FIXTURE_LIBRARY !== null) loadSearchTokenizer(sqlite, FIXTURE_LIBRARY);
}

export const searchSource = (db: ZoteroDatabase): LocalSearchSource => ({
  tokenizerVersion: TOKENIZER_VERSION,
  directory: "fixture",
  file: "fixture",
  layout: readDatabaseLayout(db),
});

function indexed(client: ZoteroDatabase): ZoteroDatabase {
  // the fixture builds the search index on the client of its test database
  const db = client as ZoteroWriteDatabase;
  const follow = followLocalSearchIndex(db, searchSource(db));
  while (writeLocalSearchStep(db, follow, BATCH_ROWS) > 0);
  return db;
}

function unitsIndexed(client: ZoteroDatabase): ZoteroDatabase {
  const db = indexed(client) as ZoteroWriteDatabase;
  while (writeLocalUnitStep(db) > 0);
  return db;
}

export function indexedFile(seed: string) {
  const sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  withSearchTokenizer(sqlite);
  createFixtureSchema(sqlite);
  sqlite.exec(seed);
  const db = connectClient(sqlite);
  unitsIndexed(db);
  return { sqlite, db, [Symbol.dispose]: () => sqlite.close() };
}

export const layerFixtureItemSearch: Layer.Layer<
  ItemSearch,
  never,
  Connection
> = Layer.effect(ItemSearch)(
  Effect.map(Effect.service(Connection), (connection) => {
    const onUnits = <A, E>(
      use: (readWith: ReadWith<DbUnavailable>) => Effect.Effect<A, E>,
    ) =>
      Effect.scoped(
        Effect.flatMap(connection.borrow, (client) =>
          Effect.flatMap(read(client, unitsIndexed), (index) =>
            use((f) => read(index, f)),
          ),
        ),
      );
    const findFrom = (request: SearchRequest, cursor?: SearchCursor) =>
      onUnits((readWith) =>
        findUnits(readWith, request, {
          items: { _tag: "Ready", updating: false },
          unitsUpdating: false,
          ...(cursor !== undefined && { cursor }),
        }),
      ).pipe(Effect.catch(indexFailed(request.kinds)));
    return ItemSearch.of({
      countRequest: Effect.void,
      search: (request: ItemSearchRequest) =>
        Effect.scoped(
          Effect.flatMap(connection.borrow, (client) =>
            Effect.gen(function* () {
              const index = yield* read(client, indexed);
              const hits = yield* fullTextSearch((f) => read(index, f), {
                ...request,
                slipTerms: SLIP_TERMS,
              });
              return yield* read(client, (c) => hitsWithItems(c, hits));
            }),
          ),
        ),
      find: (request) => findFrom(request),
      findNext: (request, cursor) => findFrom(request, cursor),
      namedPapers: (request) =>
        onUnits((readWith) =>
          namedPapers(readWith, request, {
            items: { _tag: "Ready", updating: false },
          }),
        ).pipe(Effect.catch((error) => unreadAsNull(error))),
      newestPapers: (request) =>
        onUnits((readWith) =>
          newestPapers(readWith, request, {
            items: { _tag: "Ready", updating: false },
          }),
        ).pipe(Effect.catch((error) => unreadAsNull(error))),
      marks: (request) =>
        onUnits((readWith) => markUnits(readWith, request)).pipe(
          Effect.catch(marksFailed(request)),
        ),
      configure: () => Effect.void,
      status: Effect.succeed({ _tag: "Ready", updating: false }),
    });
  }),
);
