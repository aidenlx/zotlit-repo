import type { ReplicaDriver } from "#worker/replica-driver.ts";
import {
  REPLICA_CACHE_BYTES,
  REPLICA_PAGE_SIZE,
} from "#worker/replica-driver.ts";
import type { Readable } from "#worker/replica-store.ts";
import { it } from "@effect/vitest";
import { Clock, Context, Effect, Layer, SubscriptionRef, DateTime } from "effect";
import { createHook } from "node:async_hooks";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect } from "vitest";

import { fetchAnnotationSources, fetchNoteSource, getAnnotationParentKeys, getAnnotationsByKey, getAttachmentsByKey, getIndexedItemIDsByCollection, getItemsByKey, getLibraries, getNoteItemIDsByCollection, getNotesByKey } from "@zotlit/db";
import publicGroup from "@zotlit/zotero-api/fixtures/web-api-public-group.json" with { type: "json" };
import { checkDatabaseLayout, ItemQueryDatabase } from "@zotlit/db/item-query";
import { WAVE_SIZE } from "@zotlit/db/replica";
import { collectQuery, consumeQuery, ITEMS } from "@zotlit/item-query";
import {
  crossOriginFetch,
  FakeZoteroApi,
} from "@zotlit/web-library/fake-zotero-api";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import {
  changeSeededItems,
  seedCollectionTree,
  seedItemKey,
  seedLibrary,
} from "@zotlit/web-library/fake-zotero-api/seed";

import type { CountProbe, OperationCounts } from "./replica-count-meter.ts";
import { operationMeter } from "./replica-count-meter.ts";
import {
  FAKE_API_URL,
  memoryWebApiSource,
  webApiConfig,
} from "./web-api.ts";

import { Connection, read } from "#worker/connection.ts";
import { searchItemHits } from "#worker/item-search.ts";
import { makeReplicaStore } from "#worker/replica-store.ts";
import { REPLICA_POOL_CAPACITY } from "#worker/serve-web.ts";

const epochMillis = (iso: string) =>
  DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

export const UPDATE_COUNT_BASELINES_ENV = "ZOTLIT_UPDATE_COUNT_BASELINES";
const COUNT_BUDGET = 32 * 1024 ** 2;
const OPEN_STATEMENTS = 4;
const REBUILD_FILES_AT_ONCE = 6;
const REBUILD_BYTES_OF_SERVED = 2.1;
const REBUILD_MISSES_OF_PAGES = 0.05;
const REBUILD = "seed 1000 / language rebuild";
type Counts = OperationCounts & {
  deferred?: number;
  swapStatements?: number;
};
type Metric = keyof Counts;
type Baseline = Record<string, Counts>;
type Setup = CountProbe & { driver: ReplicaDriver; close(): void };
const SCOPE_COLLECTION = "CSCPE222";
const SCOPE_SUBCOLLECTION = "CSCPE333";
const LIBRARY_PAGE_LIMIT = 500;
const LIBRARY_PAGE_USES = 50;
const KEYED_READS = [
  "annotation sources",
  "annotation parents",
  "attachment by key",
  "note by key",
  "collection items",
  "collection notes",
] as const;

export function countOutside(field: Metric, actual: number, baseline: number) {
  const margin = [
    "misses",
    "writes",
    "fileBytes",
    "logBytes",
    "peakFileBytes",
    "peakLogBytes",
  ].includes(field)
    ? 0.05
    : 0;
  return actual > baseline * (1 + margin);
}

function childKeys(index: number) {
  const suffix = seedItemKey(index).slice(1);
  return {
    attachment: `F${suffix}`,
    annotation: `H${suffix}`,
    note: `N${suffix}`,
  };
}

function library(items: number, rich: boolean) {
  const api = new FakeZoteroApi({
    userID: 42,
    username: "reader",
    baseUrl: FAKE_API_URL,
  });
  seedLibrary(api.user, { items });
  seedCollectionTree(api.user, { width: WAVE_SIZE });
  if (!rich) {
    api.user.putCollection({
      key: SCOPE_COLLECTION,
      name: "Scope collection",
      parentCollection: false,
      relations: {},
    });
    api.user.putCollection({
      key: SCOPE_SUBCOLLECTION,
      name: "Scope subcollection",
      parentCollection: SCOPE_COLLECTION,
      relations: {},
    });
    for (let i = 0; i < 20; i++)
      api.user.updateItem(seedItemKey(i), {
        collections: [i < 10 ? SCOPE_COLLECTION : SCOPE_SUBCOLLECTION],
      });
    for (let i = 0; i < items; i += 10) {
      const parentItem = seedItemKey(i);
      const { attachment, annotation, note } = childKeys(i);
      api.user.putItem({
        key: attachment,
        itemType: "attachment",
        parentItem,
        linkMode: "imported_file",
        contentType: "application/pdf",
        filename: `study-${i}.pdf`,
        tags: [],
        relations: {},
      });
      api.user.putItem({
        key: annotation,
        itemType: "annotation",
        parentItem: attachment,
        annotationType: "highlight",
        annotationText: `Highlight of study ${i}`,
        annotationColor: "#ffd400",
        annotationSortIndex: "00000|000000|00000",
        annotationPosition: '{"pageIndex":0,"rects":[[0,0,1,1]]}',
        tags: [],
        relations: {},
      });
      api.user.putItem({
        key: note,
        itemType: "note",
        parentItem,
        note: `<p>Note of study ${i}</p>`,
        tags: [],
        relations: {},
      });
    }
  }
  if (rich) {
    for (let i = 0; i < items; i++) {
      const parentItem = seedItemKey(i);
      api.user.updateItem(parentItem, {
        creators: [{ creatorType: "author", firstName: "明", lastName: "陳" }],
      });
      api.user.putItem({
        key: `A${parentItem.slice(1)}`,
        itemType: "note",
        parentItem,
        note: `<p>${"研究ノート。".repeat(512)}</p>`,
        tags: [],
        relations: {},
      });
    }
  }
  const key = newApiKey();
  api.addKey(key, READ_ALL_ACCESS);
  const listed = new Set<string>();
  let deferred = 0;
  const fetch = crossOriginFetch((url, init) => {
    const request = new Request(url, init);
    const query = new URL(request.url).searchParams;
    for (const [param, parentOf] of [
      [
        "collectionKey",
        (key: string) => {
          const parent = api.user.collections.get(key)?.data.parentCollection;
          return typeof parent === "string" && parent !== "" ? parent : undefined;
        },
      ],
      ["itemKey", (key: string) => api.user.items.get(key)?.data.parentItem],
    ] as const) {
      const batch = query.get(param)?.split(",") ?? [];
      for (const key of batch) {
        const parent = parentOf(key);
        if (
          typeof parent === "string" &&
          parent !== "" &&
          !listed.has(parent) &&
          !batch.includes(parent)
        )
          deferred++;
      }
      for (const key of batch) listed.add(key);
    }
    return api.handle(request);
  });
  return { api, key, fetch, deferred: () => deferred };
}

function measureLibrary(
  setup: Setup,
  {
    items,
    rich,
    served,
  }: { items: number; rich: boolean; served: { bytes: number } },
  measured: Baseline,
) {
  return Effect.gen(function* () {
    const seed = library(items, rich);
    const label = rich ? "long notes and CJK" : "seed";
    const meter = operationMeter(setup);
    const boundaries = createHook({ after: meter.yielded });
    boundaries.enable();
    yield* Effect.addFinalizer(() => Effect.sync(() => boundaries.disable()));
    const record = <A, E, R>(operation: string, task: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        meter.begin();
        const value = yield* task;
        const row = meter.end();
        expect(row.statements).toBeGreaterThan(0);
        expect(row).toMatchObject({
          pageSize: REPLICA_PAGE_SIZE,
          cacheBytes: REPLICA_CACHE_BYTES,
        });
        measured[`${label} ${items} / ${operation}`] = row;
        return value;
      });
    let openedAt = 0;
    const driver = {
      ...setup.driver,
      open(file: string) {
        const handle = setup.driver.open(file);
        openedAt = setup.counters().statements;
        return {
          ...handle,
          get db() {
            return handle.db;
          },
          changes: () => setup.counters().changes,
        };
      },
      close: () => {},
    };
    const stageCosts = new Set<number>();
    let firstSync = true;
    let zoteroLocale = "en-US";
    let swapStatements: number | null = null;
    const config = () =>
      webApiConfig(seed.key, { consentedUserID: 42, zoteroLocale });
    const sourceLayer = () =>
      memoryWebApiSource(seed, {
        driver: Effect.succeed(driver),
        budgetBytes: COUNT_BUDGET,
        initial: config(),
        observer: {
          staged: (w) => {
            if (firstSync) stageCosts.add(w.statements);
          },
          applied: () => {},
          swapped: (w) => {
            swapStatements = w.statements;
          },
        },
      });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* record(
          "first sync",
          Effect.gen(function* () {
            const ctx = yield* Layer.build(sourceLayer());
            const source = Context.get(ctx, Connection);
            yield* source.refresh;
            expect((yield* source.searchIndex!.state)._tag).toBe("Ready");
            return source;
          }),
        );
        firstSync = false;
        measured[`${label} ${items} / first sync`]!.deferred = seed.deferred();
        if (items === 1000) {
          changeSeededItems(seed.api.user, { items: 1, round: 1 });
          yield* record("later sync", connection.refresh);
        }
      }),
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        const store = yield* makeReplicaStore({
          driver: Effect.succeed(driver),
          readable: yield* SubscriptionRef.make<Readable>({
            state: "ready",
            error: null,
          }),
        });
        const client = yield* record(
          "open and first answer",
          Effect.gen(function* () {
            yield* store.open;
            expect(setup.counters().statements - openedAt).toBeLessThanOrEqual(
              OPEN_STATEMENTS,
            );
            const db = yield* store.borrow;
            // A client reads its layout once. Count it here, not in the first Item Query below.
            checkDatabaseLayout(db);
            expect(getLibraries(db)).toHaveLength(1);
            return db;
          }),
        );
        if (items === 1000) {
          const service = { client, budgetBytes: COUNT_BUDGET };
          const request = {
            libraries: [{ libraryID: 1, groupID: null, name: null }],
            fields: ["title"],
          };
          const result = yield* record(
            "query",
            collectQuery(ITEMS, { ...request, limit: 50 }).pipe(
              Effect.provideService(ItemQueryDatabase, service),
            ),
          );
          expect(result.returnedCount).toBe(50);
          const hits = yield* record(
            "search",
            searchItemHits((f) => read(client, f), {
              libraryIDs: [1],
              query: "seeded",
              slipTerms: 8,
              limit: 10,
            }),
          );
          expect(hits).toHaveLength(10);
          let rows = 0;
          yield* record(
            "export",
            consumeQuery(ITEMS, { ...request, limit: null }, () =>
              Effect.succeed({
                write: (chunk) =>
                  Effect.sync(() => {
                    rows += chunk.length;
                  }),
                end: Effect.void,
              }),
            ).pipe(Effect.provideService(ItemQueryDatabase, service)),
          );
          expect(rows).toBe(items);
        }
        const [noted] = getItemsByKey(client, [seedItemKey(0)], { libraryID: 1 });
        client.run("pragma shrink_memory");
        const source = yield* record(
          "note source",
          Effect.sync(() => fetchNoteSource(client, noted!, { username: null })),
        );
        expect(source.collectionsByItemID.get(noted!.itemID)).toHaveLength(1);
        if (!rich) {
          const { attachment, annotation, note } = childKeys(0);
          const scope = { libraryID: 1, collectionKey: SCOPE_COLLECTION };
          const reads = {
            "annotation sources": () =>
              fetchAnnotationSources(
                client,
                getAnnotationsByKey(client, [annotation], 1),
                { username: null },
              ).annotations,
            "annotation parents": () =>
              getAnnotationParentKeys(client, [annotation], 1),
            "attachment by key": () =>
              getAttachmentsByKey(client, 1, [attachment]),
            "note by key": () => getNotesByKey(client, 1, [note]),
            "collection items": () =>
              getIndexedItemIDsByCollection(client, scope),
            "collection notes": () => getNoteItemIDsByCollection(client, scope),
          } satisfies Record<
            (typeof KEYED_READS)[number],
            () => readonly unknown[]
          >;
          const answers: Record<string, number> = {};
          for (const op of KEYED_READS) {
            client.run("pragma shrink_memory");
            const read: () => readonly unknown[] = reads[op];
            answers[op] = (yield* record(op, Effect.sync(read))).length;
          }
          expect(answers).toEqual({
            "annotation sources": 1,
            "annotation parents": 1,
            "attachment by key": 1,
            "note by key": 1,
            "collection items": 20,
            "collection notes": 2,
          });
          const step = Math.floor(items / LIBRARY_PAGE_USES);
          const uses = Object.fromEntries(
            Array.from({ length: LIBRARY_PAGE_USES }, (_, n) => [
              seedItemKey(n * step + 7),
              n % 2 === 0
                ? epochMillis("2030-01-01T00:00:00Z") + n * 1000
                : epochMillis("2001-01-01T00:00:00Z") + n,
            ]),
          );
          client.run("pragma shrink_memory");
          const libraryPage = yield* record(
            "library page",
            collectQuery(ITEMS, {
              libraries: [{ libraryID: 1, groupID: null }],
              fields: ["title", "lastActivity", "lastActivitySource"],
              sort: [{ field: "lastActivity", direction: "desc" }],
              limit: LIBRARY_PAGE_LIMIT,
              uses,
            }).pipe(
              Effect.provideService(ItemQueryDatabase, {
                client,
                budgetBytes: COUNT_BUDGET,
                recentRows: true,
              }),
            ),
          );
          expect(libraryPage).toMatchObject({
            returnedCount: LIBRARY_PAGE_LIMIT,
            truncated: true,
          });
        }
      }),
    );
    if (items === 1000)
      yield* Effect.scoped(
        Effect.gen(function* () {
          const ctx = yield* Layer.build(sourceLayer());
          const connection = Context.get(ctx, Connection);
          changeSeededItems(seed.api.user, { items, round: 2 });
          yield* connection.refresh;
          changeSeededItems(seed.api.user, { items, round: 3 });
          yield* record("later sync of every item", connection.refresh);
          seedLibrary(seed.api.addGroup(publicGroup.group), { items });
          yield* record("later sync of a new library", connection.refresh);
          if (!rich) {
            seed.api.leaveGroup(publicGroup.group.id);
            yield* connection.refresh;
            served.bytes = setup.storage(false).fileBytes;
            zoteroLocale = "en-GB";
            yield* record(
              "language rebuild",
              Effect.andThen(
                connection.configure(config()),
                connection.refresh,
              ),
            );
            expect(swapStatements).not.toBeNull();
            measured[REBUILD] = {
              ...measured[REBUILD]!,
              swapStatements: swapStatements!,
            };
          }
        }),
      );
    return [...stageCosts].sort((a, b) => a - b);
  });
}

export function describeReplicaCounts(
  name: string,
  suite: { baseline: URL; setup(): Promise<Setup>; skip?: boolean },
) {
  const updating = process.env[UPDATE_COUNT_BASELINES_ENV] === "1";
  describe.skipIf(suite.skip ?? false)(`Replica counts on ${name}`, () => {
    it.effect(
      "holds each data path operation to its ceiling",
      () =>
        Effect.gen(function* () {
          const measured: Baseline = {};
          const served = { bytes: 0 };
          const batches: number[][] = [];
          for (const [items, rich] of [
            [1000, false],
            [2000, false],
            [1000, true],
            [2000, true],
          ] as const) {
            const clock = yield* Clock.Clock;
            let tick = 0n;
            const costs = yield* Effect.scoped(
                Effect.gen(function* () {
                  const setup = yield* Effect.acquireRelease(
                    Effect.promise(() => suite.setup()),
                    (s) => Effect.sync(() => s.close()),
                  );
                  return yield* measureLibrary(
                    setup,
                    { items, rich, served },
                    measured,
                  );
                }),
              ).pipe(
                Effect.provideService(Clock.Clock, {
                  currentTimeMillisUnsafe: () =>
                    clock.currentTimeMillisUnsafe(),
                  currentTimeMillis: clock.currentTimeMillis,
                  currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
                  currentTimeNanos: clock.currentTimeNanos,
                  monotonicTimeNanos: Effect.sync(() => (tick += 1000000n)),
                  sleep: (d) => clock.sleep(d),
                  monotonicTimeNanosUnsafe: () => (tick += 1000000n),
                }),
              );
            batches.push(costs);
          }
          const issues: string[] = [];
          const scale = (
            key: string,
            [a, b]: [number, number],
            {
              constant,
              most = 2.1,
            }: { constant: boolean; most?: number },
          ) => {
            if (constant ? a !== b : b > most * a)
              issues.push(`${key}: ${a} -> ${b}`);
          };
          const [smallBatches, largeBatches] = batches.map((costs) =>
            costs.join(", "),
          );
          if (smallBatches !== largeBatches)
            issues.push(
              `statements per staging batch: [${smallBatches!}] -> [${largeBatches!}]`,
            );
          for (const op of [
            "first sync",
            "open and first answer",
            "note source",
          ]) {
            const a = measured[`seed 1000 / ${op}`]!,
              b = measured[`seed 2000 / ${op}`]!;
            const read = op === "note source";
            for (const k of Object.keys(a) as Metric[]) {
              if (op === "first sync" && k === "misses") continue;
              scale(`${op} ${k}`, [a[k]!, b[k]!], {
                constant:
                  k === "compiled" ||
                  k === "longestRun" ||
                  ((read || op.startsWith("open")) && k === "statements") ||
                  (read && k === "misses"),
              });
            }
          }
          // A miss is a page that SQLite reads from the file because the page cache
          // does not hold it. The file of 1,000 seeded papers fits in the 2 MiB of
          // cache of a unit build step, so its misses say nothing about growth. The
          // files with long notes are 7 and 14 times that cache. There, two times the
          // papers gave 2.06 times the misses. Tuning of the build (128 to 512 items a
          // step, 1 to 3 MiB of cache, a merge of 8 to 32 segments) gave 1.91 to 2.33
          // times. A build that read each note again in each step gave 2.72 times, and
          // 2.44 times with 512 items a step.
          scale(
            "long notes first sync misses",
            [
              measured["long notes and CJK 1000 / first sync"]!.misses,
              measured["long notes and CJK 2000 / first sync"]!.misses,
            ],
            { constant: false, most: 2.4 },
          );
          {
            const a = measured["seed 1000 / library page"]!,
              b = measured["seed 2000 / library page"]!;
            for (const k of ["statements", "longestRun"] as const)
              scale(`library page ${k}`, [a[k], b[k]], { constant: true });
            scale("library page misses", [a.misses, b.misses], {
              constant: false,
            });
          }
          for (const op of KEYED_READS) {
            const a = measured[`seed 1000 / ${op}`]!,
              b = measured[`seed 2000 / ${op}`]!;
            for (const k of [
              "statements",
              "compiled",
              "longestRun",
              "misses",
            ] as const)
              scale(`${op} ${k}`, [a[k], b[k]], { constant: true });
          }
          {
            const rebuild = measured[REBUILD]!;
            const first = measured["seed 1000 / first sync"]!;
            for (const k of ["statements", "compiled", "writes"] as const)
              if (countOutside(k, rebuild[k], first[k]))
                issues.push(
                  `language rebuild ${k}: ${rebuild[k]} against ${first[k]} of the first sync`,
                );
            // The file of a rebuild is as large as the page cache of a unit build
            // step, so a few pages can miss that did not miss in the first sync
            // (11 on Node, 0 on the SQLite Engine). To read the file one more time
            // would be all of its pages.
            const pages = rebuild.fileBytes / rebuild.pageSize;
            if (rebuild.misses - first.misses > REBUILD_MISSES_OF_PAGES * pages)
              issues.push(
                `language rebuild misses: ${rebuild.misses} against ${first.misses} of the first sync, for a file of ${pages} pages`,
              );
            if ((rebuild.filesOpenAtOnce ?? 0) > REBUILD_FILES_AT_ONCE)
              issues.push(
                `language rebuild: SQLite opens ${rebuild.filesOpenAtOnce} files at one time, more than ${REBUILD_FILES_AT_ONCE}`,
              );
            if (rebuild.peakFileBytes > REBUILD_BYTES_OF_SERVED * served.bytes)
              issues.push(
                `language rebuild: ${rebuild.peakFileBytes} bytes of database files at the high water, the served file has ${served.bytes}`,
              );
          }
          for (const [op, row] of Object.entries(measured))
            if ((row.filesOpenAtOnce ?? 0) > REPLICA_POOL_CAPACITY)
              issues.push(
                `${op}: SQLite opens ${row.filesOpenAtOnce} files at one time, the pool holds ${REPLICA_POOL_CAPACITY}`,
              );
          expect(issues, name).toEqual([]);
          if (updating)
            writeFileSync(
              suite.baseline,
              `${JSON.stringify(measured, null, 2)}\n`,
            );
          else {
            const baseline = JSON.parse(
              readFileSync(suite.baseline, "utf8"),
            ) as Baseline;
            expect(Object.keys(measured).sort()).toEqual(
              Object.keys(baseline).sort(),
            );
            for (const [op, row] of Object.entries(measured)) {
              expect(Object.keys(row).sort(), op).toEqual(
                Object.keys(baseline[op]!).sort(),
              );
              if (row.swapStatements !== undefined)
                expect(row.swapStatements, `${op} swapStatements`).toBe(
                  baseline[op]!.swapStatements,
                );
              for (const k of Object.keys(row) as Metric[]) {
                expect(baseline[op]![k]).toBeTypeOf("number");
                expect(
                  countOutside(k, row[k]!, baseline[op]![k]!),
                  `${op} ${k}: ${row[k]} vs ${baseline[op]![k]}`,
                ).toBe(false);
              }
            }
          }
        }),
      600000,
    );
  });
}
