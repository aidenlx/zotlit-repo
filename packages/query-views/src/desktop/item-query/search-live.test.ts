import type { QueryViewRequest } from "#worker/item-query/query-view.ts";
import type { QueryTypedJob } from "#worker/item-query/worker-protocol.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import type { FileSystem, Scope } from "effect";
import { Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import type { QuerySearch } from "@zotlit/item-query";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { FIXTURE_LIBRARY } from "@zotlit/zotero-reads/__fixtures__/full-text-search.ts";
import { fileConfig } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import {
  unitLibrarySeed,
  unitsBuilt,
} from "@zotlit/zotero-reads/__fixtures__/unit-library.ts";
import {
  mobileWebApiSource,
  nodeWebApiSource,
  seededApi,
} from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type {
  ChangeEvent,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerLocalItemSearch } from "@zotlit/zotero-reads/desktop/local-search.ts";
import { snapshotRevision } from "@zotlit/zotero-reads/desktop/snapshot-revision.ts";
import { layerSource } from "@zotlit/zotero-reads/desktop/source.ts";
import type { Connection } from "@zotlit/zotero-reads/worker/connection.ts";
import { makeInProcessClient } from "@zotlit/zotero-reads/worker/in-process.ts";
import type { ItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";
import { layerFullTextItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";
import { layerAbsentFileSystem } from "@zotlit/zotero-reads/worker/serve-web-api.ts";

import { QUERY_COMMAND } from "#worker/item-query/contract.ts";
import { makeQueryJobRunner } from "#worker/item-query/job.ts";

const ACCOUNT = { userID: 42, username: "reader" } as const;
const EDITED = "QCMNT222";
const SEED = unitLibrarySeed();

const directory = mkdtempSync(join(tmpdir(), "zotlit-search-live-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

interface OpenedSource {
  readonly itemSearch: Layer.Layer<ItemSearch, never, Connection>;
  readonly connection: Layer.Layer<Connection | FileSystem.FileSystem>;
  readonly editComment: (comment: string) => void;
}

interface LiveSource {
  readonly name: string;
  readonly open: () => OpenedSource;
}

function localFile() {
  const databasePath = join(
    mkdtempSync(join(directory, "zotero-")),
    "zotero.sqlite",
  );
  using db = new DatabaseSync(databasePath);
  createFixtureSchema(db);
  db.exec(SEED);
  return {
    ...fileConfig(databasePath, null),
    searchIndex: {
      library: FIXTURE_LIBRARY!,
      version: 1,
      path: join(databasePath, "..", "search.sqlite"),
    },
  };
}

const onlineEdit =
  (seeded: ReturnType<typeof seededApi>) => (comment: string) =>
    seeded.api
      .library({ type: "user", id: ACCOUNT.userID })
      .updateItem(EDITED, { annotationComment: comment });

const SOURCES: readonly LiveSource[] = [
  {
    name: "the local Zotero database",
    open: () => {
      const config = localFile();
      return {
        itemSearch: layerLocalItemSearch(config),
        connection: layerSource({ initial: config }).pipe(
          Layer.provideMerge(NodeFileSystem.layer),
        ),
        editComment: (comment) => {
          using db = new DatabaseSync(config.databasePath);
          db.prepare(
            "update itemAnnotations set comment = ? where itemID = (select itemID from items where key = ?)",
          ).run(comment, EDITED);
          db.prepare(
            "update libraries set clientVersion = clientVersion + 1 where libraryID = 1",
          ).run();
          db.prepare(
            `update items set clientDateModified = '2002-01-01 00:00:00', synced = 0,
              clientVersion = (select clientVersion from libraries where libraryID = 1) where key = ?`,
          ).run(EDITED);
        },
      };
    },
  },
  {
    name: "the online library on node:sqlite",
    open: () => {
      const seeded = seededApi(SEED, ACCOUNT);
      return {
        itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
        connection: Layer.merge(
          nodeWebApiSource(seeded, {
            directory: mkdtempSync(join(directory, "node-")),
            searchTokenizer: { library: FIXTURE_LIBRARY!, version: 1 },
          }),
          layerAbsentFileSystem,
        ),
        editComment: onlineEdit(seeded),
      };
    },
  },
  {
    name: "the online library on the SQLite Engine",
    open: () => {
      const seeded = seededApi(SEED, ACCOUNT);
      return {
        itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
        connection: Layer.merge(
          mobileWebApiSource(seeded),
          layerAbsentFileSystem,
        ),
        editComment: onlineEdit(seeded),
      };
    },
  },
];

const openReads = (
  source: LiveSource,
): Effect.Effect<
  {
    readonly reads: ZoteroReadsClient;
    readonly editComment: (comment: string) => void;
  },
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const { itemSearch, connection, editComment } = source.open();
    const services = yield* Layer.build(connection);
    const reads = yield* makeInProcessClient({
      snapshotRevision,
      itemSearch,
      queryJobs: makeQueryJobRunner({ meter: {} }),
    }).pipe(Effect.provideContext(services));
    return { reads, editComment };
  });

const viewJob = (view: QueryViewRequest): QueryTypedJob => ({
  command: QUERY_COMMAND,
  schema: false,
  view,
  id: "search-view",
  vault: { name: "Research", path: "/vaults/research" },
  scope: MY_LIBRARY_SCOPE,
  attachmentPaths: { dataDir: "/zotero", baseAttachmentPath: null },
});

const viewAnswer = (reads: ZoteroReadsClient, view: QueryViewRequest) =>
  Effect.flatMap(reads.ItemQuery({ job: viewJob(view) }), (answer) => {
    if (answer.view?.kind !== "result")
      return cannotFail("The view job answers with rows", answer);
    const { rows = [], search } = answer.view.result;
    return Effect.succeed({ rows, search });
  });

const comments = (reads: ZoteroReadsClient, search: string) =>
  Effect.map(
    viewAnswer(reads, {
      from: "annotations",
      search,
      fields: ["comment"],
      limit: null,
    }),
    ({ rows, search }) => ({
      comments: rows.map((row) => row.values.comment),
      search,
    }),
  );

const subscribed = <A, E>(
  events: Stream.Stream<ChangeEvent, E>,
  consume: (events: Stream.Stream<ChangeEvent, E>) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const fiber = yield* consume(
      events.pipe(Stream.tap(() => Deferred.succeed(ready, undefined))),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(ready);
    return fiber;
  });

const MARIGOLD: QuerySearch["terms"] = [
  { text: "marigold", quoted: false, excluded: false },
];

const READY = { _tag: "Ready" } as const;

for (const source of SOURCES)
  describe.skipIf(FIXTURE_LIBRARY === null)(
    `a held search of a Query View on ${source.name}${skip}`,
    () => {
      it.effect(
        "gives the new answer when the job runs again after an edit of a comment, which the change feed reports as changed",
        () =>
          Effect.gen(function* () {
            const { reads, editComment } = yield* openReads(source);
            yield* unitsBuilt(reads);
            const before = yield* comments(reads, "marigold");
            const changed = yield* subscribed(reads.Changes(), (events) =>
              events.pipe(
                Stream.filter((event) => event._tag === "changed"),
                Stream.runHead,
              ),
            );
            editComment("marigold notes");
            yield* reads.Refresh();
            yield* Fiber.join(changed);
            const after = yield* comments(reads, "marigold");
            const indexes = [{ index: "units", state: READY, cut: false }];
            expect({ before, after }).toEqual({
              before: { comments: [], search: { terms: MARIGOLD, indexes } },
              after: {
                comments: ["marigold notes"],
                search: { terms: MARIGOLD, indexes },
              },
            });
          }).pipe(Effect.scoped),
        60_000,
      );
    },
  );
