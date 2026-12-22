import type { QueryViewRequest } from "#worker/item-query/query-view.ts";
import type { QueryTypedJob } from "#worker/item-query/worker-protocol.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import type { FileSystem, Scope } from "effect";
import { Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import type { QuerySearch, SearchKind } from "@zotlit/item-query";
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
  SearchIndexState,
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
const FENNEL_PAPERS = 300;
const ABSTRACT_FIELD = 20;
const KEY_CHARACTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const EDITED = "QCMNT222";

const fennelKey = (index: number) =>
  `FN${Array.from({ length: 6 }, (_, place) => KEY_CHARACTERS[Math.floor(index / KEY_CHARACTERS.length ** place) % KEY_CHARACTERS.length]).join("")}`;

const FENNEL = Array.from({ length: FENNEL_PAPERS }, (_, index) => ({
  itemID: 1000 + index,
  valueID: 20000 + index,
  key: fennelKey(index),
}));

const SEED = `${unitLibrarySeed()}
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    ${FENNEL.map(({ itemID, key }) => `(${itemID}, 1, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 1, '${key}')`).join(",\n    ")};
  insert into itemDataValues (valueID, value) values
    ${FENNEL.map(({ valueID }, index) => `(${valueID}, 'Notes on fennel ${index}')`).join(",\n    ")};
  insert into itemData (itemID, fieldID, valueID) values
    ${FENNEL.map(({ itemID, valueID }) => `(${itemID}, ${ABSTRACT_FIELD}, ${valueID})`).join(",\n    ")};
`;

const directory = mkdtempSync(join(tmpdir(), "zotlit-search-live-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

interface SourceOptions {
  readonly holdUnits?: Effect.Effect<void>;
}

interface OpenedSource {
  readonly itemSearch: Layer.Layer<ItemSearch, never, Connection>;
  readonly connection: Layer.Layer<Connection | FileSystem.FileSystem>;
  readonly editComment: (comment: string) => void;
}

interface LiveSource {
  readonly name: string;
  readonly holdsUnitBuild: boolean;
  readonly open: (options: SourceOptions) => OpenedSource;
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

const replicaOptions = ({ holdUnits }: SourceOptions) =>
  holdUnits === undefined
    ? {}
    : {
        syncOnOpen: false,
        slicing: { sliceMillis: 60_000 },
        betweenSlices: holdUnits,
      };

const onlineEdit =
  (seeded: ReturnType<typeof seededApi>) => (comment: string) =>
    seeded.api
      .library({ type: "user", id: ACCOUNT.userID })
      .updateItem(EDITED, { annotationComment: comment });

const SOURCES: readonly LiveSource[] = [
  {
    name: "the local Zotero database",
    holdsUnitBuild: false,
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
    holdsUnitBuild: true,
    open: (options) => {
      const seeded = seededApi(SEED, ACCOUNT);
      return {
        itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
        connection: Layer.merge(
          nodeWebApiSource(seeded, {
            directory: mkdtempSync(join(directory, "node-")),
            searchTokenizer: { library: FIXTURE_LIBRARY!, version: 1 },
            ...replicaOptions(options),
          }),
          layerAbsentFileSystem,
        ),
        editComment: onlineEdit(seeded),
      };
    },
  },
  {
    name: "the online library on the SQLite Engine",
    holdsUnitBuild: true,
    open: (options) => {
      const seeded = seededApi(SEED, ACCOUNT);
      return {
        itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
        connection: Layer.merge(
          mobileWebApiSource(seeded, replicaOptions(options)),
          layerAbsentFileSystem,
        ),
        editComment: onlineEdit(seeded),
      };
    },
  },
];

const openReads = (
  source: LiveSource,
  options: SourceOptions = {},
): Effect.Effect<
  {
    readonly reads: ZoteroReadsClient;
    readonly editComment: (comment: string) => void;
  },
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const { itemSearch, connection, editComment } = source.open(options);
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

const fennelPapers = (reads: ZoteroReadsClient) =>
  Effect.map(
    viewAnswer(reads, {
      from: "items",
      search: "fennel",
      fields: ["title"],
      limit: null,
    }),
    ({ rows, search }) => ({ papers: rows.length, search }),
  );

const searchBuilt = (reads: ZoteroReadsClient) =>
  unitsBuilt(
    reads,
    Effect.map(
      comments(reads, "marigold"),
      ({ search }) => search?.indexes ?? [],
    ),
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

const updating = (state: SearchIndexState) =>
  state._tag === "Ready" && state.updating;

const unitBuildEnd = (reads: ZoteroReadsClient) =>
  Effect.gen(function* () {
    const seen: SearchIndexState[] = [];
    const ended = yield* subscribed(reads.Changes(), (events) =>
      events.pipe(
        Stream.filter((event) => event._tag === "search-index"),
        Stream.map((event) => event.state),
        Stream.tap((state) => Effect.sync(() => seen.push(state))),
        Stream.takeUntil(
          (state) =>
            state._tag === "Ready" && !state.updating && seen.some(updating),
        ),
        Stream.runDrain,
      ),
    );
    return {
      seen,
      ended: Fiber.join(ended).pipe(
        Effect.timeoutOrElse({
          duration: "20 seconds",
          orElse: () =>
            cannotFail("A search-index event ends the unit build", seen),
        }),
        TestClock.withLive,
      ),
    };
  });

const MARIGOLD: QuerySearch["terms"] = [
  [{ text: "marigold", quoted: false, excluded: false }],
];

const READY = { _tag: "Ready", updating: false } as const;

for (const source of SOURCES)
  describe.skipIf(FIXTURE_LIBRARY === null)(
    `a held search of a Query View on ${source.name}${skip}`,
    () => {
      it.effect(
        "gives the new answer when the job runs again after an edit of a comment, which the change feed reports as changed",
        () =>
          Effect.gen(function* () {
            const { reads, editComment } = yield* openReads(source);
            yield* searchBuilt(reads);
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
            const search = (annotation: number) => ({
              terms: MARIGOLD,
              conditions: [],
              filter: null,
              rest: "marigold",
              hints: [],
              indexes: [{ index: "units", state: READY, cut: false }],
              found: { annotation: { count: annotation, atLeast: false } },
            });
            expect({ before, after }).toEqual({
              before: { comments: [], search: search(0) },
              after: { comments: ["marigold notes"], search: search(1) },
            });
          }).pipe(Effect.scoped),
        60_000,
      );

      it.effect(
        "answers a search while the units build with the state of the build, and reports the end of the build, so that the job run again answers from every unit",
        () =>
          Effect.gen(function* () {
            const held = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            const { reads } = yield* openReads(
              source,
              source.holdsUnitBuild
                ? {
                    holdUnits: Effect.andThen(
                      Deferred.succeed(held, undefined),
                      Deferred.await(release),
                    ),
                  }
                : {},
            );
            const build = yield* unitBuildEnd(reads);
            if (source.holdsUnitBuild) {
              yield* reads
                .Refresh()
                .pipe(Effect.forkChild({ startImmediately: true }));
              yield* Deferred.await(held);
            }
            const building = yield* fennelPapers(reads);
            const startedBefore = build.seen.some(updating);
            yield* Deferred.succeed(release, undefined);
            yield* build.ended;
            const ready = yield* fennelPapers(reads);
            const states = Object.fromEntries(
              (building.search?.indexes ?? []).map(({ index, state }) => [
                index,
                state._tag,
              ]),
            );
            if (source.holdsUnitBuild)
              expect({
                states,
                startedBefore,
                some: building.papers > 0 && building.papers < FENNEL_PAPERS,
              }).toEqual({
                states: { items: "Ready", units: "Building" },
                startedBefore: true,
                some: true,
              });
            else expect(states.items).toBe("Building");
            expect(ready).toEqual({
              papers: FENNEL_PAPERS,
              search: {
                terms: [[{ text: "fennel", quoted: false, excluded: false }]],
                conditions: [],
                filter: null,
                rest: "fennel",
                hints: [],
                indexes: [
                  { index: "items", state: READY, cut: false },
                  { index: "units", state: READY, cut: false },
                ],
                found: {
                  item: { count: 0, atLeast: false },
                  annotation: { count: 0, atLeast: false },
                  note: { count: 0, atLeast: false },
                  abstract: { count: FENNEL_PAPERS, atLeast: false },
                },
              },
            });
          }).pipe(Effect.scoped),
        60_000,
      );

      it.effect(
        "reads the units of the kinds that a Query View asks for, and gives the number of matches of each kind",
        () =>
          Effect.gen(function* () {
            const { reads } = yield* openReads(source);
            yield* searchBuilt(reads);
            const quillon = (searchKinds?: readonly SearchKind[]) =>
              Effect.map(
                viewAnswer(reads, {
                  from: "items",
                  search: "quillon",
                  fields: [],
                  limit: null,
                  ...(searchKinds && { searchKinds }),
                }),
                ({ rows, search }) => ({
                  papers: rows.map((row) => row.indexedKey),
                  found: search?.found,
                }),
              );
            expect({
              all: yield* quillon(),
              annotations: yield* quillon(["annotation"]),
              abstracts: yield* quillon(["abstract"]),
            }).toEqual({
              all: {
                papers: ["GAZZZZZY", "GAZZZZZ2"],
                found: {
                  item: { count: 0, atLeast: false },
                  annotation: { count: 2, atLeast: false },
                  note: { count: 0, atLeast: false },
                  abstract: { count: 1, atLeast: false },
                },
              },
              annotations: {
                papers: ["GAZZZZZY"],
                found: { annotation: { count: 2, atLeast: false } },
              },
              abstracts: {
                papers: ["GAZZZZZ2"],
                found: { abstract: { count: 1, atLeast: false } },
              },
            });
          }).pipe(Effect.scoped),
        60_000,
      );
    },
  );
