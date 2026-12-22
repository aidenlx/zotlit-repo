import { it } from "@effect/vitest";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Logger,
  Redacted,
  References,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { readFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { describe, expect, vi } from "vitest";

import { getAttachmentFile, getLibraries } from "@zotlit/db";
import {
  closeState,
  createReplica,
  readReplicaCommit,
} from "@zotlit/db/replica";
import { replicaViolations } from "@zotlit/db/replica/invariants";
import { openNodeReplica, PARITY_USER } from "@zotlit/db/replica/parity-pair";
import type { ReplicaClient } from "@zotlit/db/replica/parity-pair";
import { installStatementMeter } from "@zotlit/db/replica/statement-meter";
import type { LibraryLogRecord } from "@zotlit/shared/logging";
import { setLibraryLogSink } from "@zotlit/shared/logging";
import { sql } from "@zotlit/sqlite";
import { loadSqliteWasm } from "@zotlit/sqlite/wasm";
import { Md5 } from "@zotlit/zotero-api";
import type { ItemData as WebApiItemData } from "@zotlit/zotero-api";
import zoteroSchema from "@zotlit/zotero-types/schema.json" with { type: "json" };

import type {
  FakeRequest,
  FakeStoredFile,
  WebApiFetch,
} from "./__fixtures__/fake-zotero-api.ts";
import { crossOriginFetch } from "./__fixtures__/fake-zotero-api.ts";
import type { SyncHarness } from "./__fixtures__/harness.ts";
import {
  applyDownloaded,
  downloadTo,
  isBuilding,
  libraryVersions,
  runClose,
  syncAndApply,
  syncHarness,
} from "./__fixtures__/harness.ts";
import { readerView } from "./__fixtures__/reader-view.ts";
import { replicaRows } from "./__fixtures__/replica-rows.ts";
import { newApiKey, READ_ALL_ACCESS } from "./__fixtures__/scenario.ts";
import { generateAccount } from "./__fixtures__/workload-library.ts";
import { PROFILES } from "./__fixtures__/workload-profiles.ts";
import { listKeyLibraries, verifyKey } from "./index.ts";

const isParentKey = (parent: string | false | undefined): parent is string =>
  typeof parent === "string" && parent !== "";

installStatementMeter({ runs: false });
const USER = `/users/${PARITY_USER.userID}`;
const GROUP_ID = 4815;
const GROUP = `/groups/${GROUP_ID}`;

function data(view: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(view, (key, value: unknown) =>
      key === "version" ? undefined : value,
    ),
  ) as Record<string, unknown>;
}

function fetchedKeys(requests: readonly FakeRequest[]): string[] {
  return requests.flatMap((request) =>
    (request.query.itemKey ?? request.query.collectionKey ?? "")
      .split(",")
      .filter(Boolean),
  );
}

const inLibrary = (prefix: string) => (request: FakeRequest) =>
  request.path.startsWith(`${prefix}/`) && request.path !== `${USER}/groups`;

const waitFor = (
  harness: SyncHarness,
  predicate: (requests: FakeRequest[]) => boolean,
) => Effect.promise(() => harness.api.until((api) => predicate(api.requests)));

const FIXED_DATES = {
  dateAdded: "2024-01-01T00:00:00Z",
  dateModified: "2024-01-01T00:00:00Z",
};

const stagedAtLeast = Effect.fnUntraced(function* (
  harness: SyncHarness,
  count: number,
) {
  const staged = () =>
    Number(
      harness.replica.db.get<{ n: number }>(
        sql`select (select count(*) from items where libraryID = 1) + (select count(*) from replicaPending where libraryID = 1 and objectType = 'item') as n`,
      )!.n,
    );
  const reached = Deferred.makeUnsafe<void>();
  const check = () => {
    if (
      harness.progress.some(
        (event) =>
          event.library.type === "user" &&
          event.phase === "items" &&
          event.done >= count,
      )
    )
      Deferred.doneUnsafe(reached, Effect.void);
  };
  const push = harness.progress.push.bind(harness.progress);
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      vi.spyOn(harness.progress, "push").mockImplementation((...events) => {
        const length = push(...events);
        check();
        return length;
      }),
    ),
    (spy) => Effect.sync(() => spy.mockRestore()),
  );
  check();
  yield* Deferred.await(reached);
  expect(staged()).toBeGreaterThanOrEqual(count);
});

function logSignals(onMessage: (line: string) => void = () => {}) {
  const seen: string[] = [];
  const waiters = new Set<{
    text: string;
    count: number;
    resolve: () => void;
  }>();
  const count = (text: string) =>
    seen.filter((line) => line.includes(text)).length;
  const logger = Logger.make(({ message }) => {
    const line = [message].flat().map(String).join(" ");
    onMessage(line);
    seen.push(line);
    for (const waiter of waiters) {
      if (count(waiter.text) >= waiter.count) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    }
  });
  return {
    provide: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(References.MinimumLogLevel, "Debug"),
      ),
    until: (text: string, times: number) =>
      Effect.promise(() =>
        count(text) >= times
          ? Promise.resolve()
          : new Promise<void>((resolve) =>
              waiters.add({ text, count: times, resolve }),
            ),
      ),
  };
}

const stampedFetch = Effect.fnUntraced(function* () {
  const clock = yield* Clock.clockWith((current) => Effect.succeed(current));
  const sent: number[] = [];
  const marks: {
    readonly line: string;
    readonly sent: number;
    readonly at: number;
  }[] = [];
  const fetch: WebApiFetch = (url, init) => {
    sent.push(clock.currentTimeMillisUnsafe());
    return globalThis.fetch(url, init);
  };
  const mark = (line: string) => {
    marks.push({
      line,
      sent: sent.length,
      at: clock.currentTimeMillisUnsafe(),
    });
  };
  const waitsExactly = Effect.fnUntraced(function* (
    signal: string,
    times: number,
    seconds: number,
  ) {
    const signalled = marks.filter(({ line }) => line.includes(signal))[
      times - 1
    ]!;
    yield* TestClock.adjust(
      Duration.millis(
        signalled.at + seconds * 1000 - clock.currentTimeMillisUnsafe(),
      ),
    );
    expect(sent[signalled.sent]).toBe(signalled.at + seconds * 1000);
  });
  return { fetch, mark, waitsExactly };
});

const driven = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const sleep = clock.sleep.bind(clock);
      const changes = yield* SubscriptionRef.make(0);
      const bump = SubscriptionRef.update(changes, (value) => value + 1);
      const deadlines: number[] = [];
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi.spyOn(clock, "sleep").mockImplementation((duration) =>
            Effect.suspend(() => {
              const end =
                clock.currentTimeMillisUnsafe() + Duration.toMillis(duration);
              deadlines.push(end);
              return Effect.andThen(bump, sleep(duration)).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    deadlines.splice(deadlines.indexOf(end), 1);
                  }),
                ),
              );
            }),
          ),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );
      let done = false;
      const next = () =>
        Math.min(
          ...deadlines.filter((end) => end > clock.currentTimeMillisUnsafe()),
        );
      const fiber = yield* Effect.forkChild(
        effect.pipe(
          Effect.ensuring(
            Effect.andThen(
              Effect.sync(() => {
                done = true;
              }),
              bump,
            ),
          ),
        ),
        { startImmediately: true },
      );
      for (;;) {
        yield* SubscriptionRef.changes(changes).pipe(
          Stream.filter(() => done || Number.isFinite(next())),
          Stream.take(1),
          Stream.runDrain,
        );
        if (done) return yield* Fiber.join(fiber);
        yield* TestClock.adjust(
          Duration.millis(next() - clock.currentTimeMillisUnsafe()),
        );
      }
    }),
  );

type ItemView = { key: string; fields: { title?: string } };

function itemsIn(harness: SyncHarness, library: string): ItemView[] {
  const view = readerView(harness.replica.db) as Record<
    string,
    { items: ItemView[] }
  >;
  return view[library]?.items ?? [];
}

function expireDeletionLog(harness: SyncHarness) {
  harness.api.inject({
    match: (request) => request.path === `${USER}/deleted`,
    answer: { status: 409 },
  });
}

function titleIn(harness: SyncHarness, library: string, key: string) {
  return itemsIn(harness, library).find((item) => item.key === key)?.fields
    .title;
}

function firstItem(harness: SyncHarness, library: "user" | "group") {
  const records = harness.pair.records.find((record) =>
    library === "user" ? record.group === null : record.group?.id === GROUP_ID,
  )!;
  return records.items.find(
    (item) =>
      !isParentKey(item.data.parentItem) && item.data.itemType !== "note",
  )!;
}

describe("downloadReplica", () => {
  it.effect.each([32, 64, 128])(
    "builds the same personal and group library records at %i MiB",
    (mib) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness({ budgetBytes: mib * 1024 ** 2 });
          const { report, applied } = yield* syncAndApply(harness);

          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "staged",
            "staged",
          ]);
          expect(applied.every((library) => library.pending.length === 0)).toBe(
            true,
          );
          expect(data(readerView(harness.replica.db))).toEqual(
            data(readerView(harness.pair.replica.db)),
          );
          expect(
            harness.replica.db.all(
              sql`select key, value from settings where setting = 'account' and key in ('userID', 'username') order by key`,
            ),
          ).toEqual([
            { key: "userID", value: PARITY_USER.userID },
            { key: "username", value: PARITY_USER.username },
          ]);
          expect(libraryVersions(harness.replica.db)).toEqual({
            user: harness.api.user.version,
            [`group:${GROUP_ID}`]: harness.api.library({
              type: "group",
              id: GROUP_ID,
            }).version,
          });
          expect(
            readReplicaCommit(harness.replica.db).libraries.map((status) => ({
              state: status.state,
              committed: status.committedVersion,
              synced: status.lastSync !== null,
            })),
          ).toEqual([
            {
              state: "idle",
              committed: harness.api.user.version,
              synced: true,
            },
            {
              state: "idle",
              committed: harness.api.library({ type: "group", id: GROUP_ID })
                .version,
              synced: true,
            },
          ]);
        }),
      ),
  );

  it.effect(
    "reports the objects done of the total for each library of the first build",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* harness.download();
          const userItems = harness.progress.filter(
            (event) => event.library.type === "user" && event.phase === "items",
          );
          expect(userItems[0]).toEqual({
            library: { type: "user", id: PARITY_USER.userID },
            phase: "items",
            done: 0,
            total: harness.api.user.items.size,
          });
          expect(userItems.at(-1)!.done).toBe(harness.api.user.items.size);
          expect(
            userItems.every(
              (event, index) =>
                index === 0 || event.done >= userItems[index - 1]!.done,
            ),
          ).toBe(true);
          expect(
            new Set(
              harness.progress.map(
                (event) => `${event.library.type}:${event.phase}`,
              ),
            ),
          ).toEqual(
            new Set([
              "user:collections",
              "user:items",
              "group:collections",
              "group:items",
            ]),
          );
        }),
      ),
  );

  it.effect(
    "brings an incremental change, a deletion and the trash to the readers",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          const changed = firstItem(harness, "user");
          const trashed = harness.pair.records
            .find((record) => record.group === null)!
            .items.find(
              (item) =>
                !isParentKey(item.data.parentItem) &&
                item.data.itemType !== "note" &&
                item.key !== changed.key,
            )!;
          const deleted = firstItem(harness, "group");
          harness.api.user.updateItem(changed.key, {
            title: "A changed title",
          });
          harness.api.user.trashItem(trashed.key);
          harness.api
            .library({ type: "group", id: GROUP_ID })
            .deleteItem(deleted.key);
          harness.api.clearRequests();

          yield* syncAndApply(harness);

          expect(fetchedKeys(harness.api.requests).sort()).toEqual(
            [changed.key, trashed.key].sort(),
          );
          expect(titleIn(harness, "user", changed.key)).toBe("A changed title");
          expect(
            itemsIn(harness, "user").some((item) => item.key === trashed.key),
          ).toBe(false);
          expect(
            itemsIn(harness, `group:${GROUP_ID}`).some(
              (item) => item.key === deleted.key,
            ),
          ).toBe(false);
          expect(
            harness.replica.db.all(
              sql`select i.key from items i join groups g using (libraryID) where g.groupID = ${GROUP_ID} and i.key = ${deleted.key}`,
            ),
          ).toEqual([]);
          expect(
            harness.replica.db.all(
              sql`select i.key from deletedItems d join items i using (itemID) where i.libraryID = 1 and i.key = ${trashed.key}`,
            ),
          ).toEqual([{ key: trashed.key }]);
          expect(libraryVersions(harness.replica.db).user).toBe(
            harness.api.user.version,
          );

          harness.api.user.restoreItem(trashed.key);
          yield* syncAndApply(harness);
          expect(
            itemsIn(harness, "user").some((item) => item.key === trashed.key),
          ).toBe(true);
        }),
      ),
  );

  it.effect(
    "brings a collection that the client moved to the trash, which the server lists with deleted: true among the other collections, to the replica's trash and back out of it on restore",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          harness.api.user.putCollection({
            key: "TRASHCOL",
            name: "Collection to trash",
            parentCollection: false,
          });
          yield* syncAndApply(harness);
          const trashedCollections = () =>
            harness.replica.db.all(
              sql`select c.key from deletedCollections d join collections c using (collectionID) where c.libraryID = 1 and c.key = 'TRASHCOL'`,
            );
          expect(trashedCollections()).toEqual([]);
          harness.api.user.putCollection({
            key: "TRASHCOL",
            name: "Collection to trash",
            parentCollection: false,
            deleted: true,
          });
          harness.api.clearRequests();

          yield* syncAndApply(harness);

          expect(fetchedKeys(harness.api.requests)).toEqual(["TRASHCOL"]);
          expect(trashedCollections()).toEqual([{ key: "TRASHCOL" }]);
          expect(libraryVersions(harness.replica.db).user).toBe(
            harness.api.user.version,
          );

          harness.api.user.putCollection({
            key: "TRASHCOL",
            name: "Collection to trash",
            parentCollection: false,
          });
          yield* syncAndApply(harness);
          expect(trashedCollections()).toEqual([]);
          expect(
            harness.replica.db.all(
              sql`select key from collections where libraryID = 1 and key = 'TRASHCOL'`,
            ),
          ).toEqual([{ key: "TRASHCOL" }]);
        }),
      ),
  );

  it.effect(
    "stores a linked-file attachment of the personal library with the path that the server sends in place of a filename, md5 and mtime",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          const parent = firstItem(harness, "user");
          harness.api.user.putItem({
            key: "LINKFILE",
            ...FIXED_DATES,
            itemType: "attachment",
            parentItem: parent.key,
            linkMode: "linked_file",
            title: "Linked PDF",
            accessDate: "",
            url: "",
            note: "",
            contentType: "application/pdf",
            charset: "",
            path: "/Users/researcher/Papers/Linked paper.pdf",
            tags: [],
            relations: {},
          });

          yield* syncAndApply(harness);

          expect(
            harness.replica.db.all(
              sql`select a.linkMode, a.contentType, a.path, p.key as parent from itemAttachments a join items i using (itemID) join items p on p.itemID = a.parentItemID where i.libraryID = 1 and i.key = 'LINKFILE'`,
            ),
          ).toEqual([
            {
              linkMode: 2,
              contentType: "application/pdf",
              path: "/Users/researcher/Papers/Linked paper.pdf",
              parent: parent.key,
            },
          ]);
        }),
      ),
  );

  it.effect(
    "syncs through a browser fetch that shows only the response headers the real API exposes to another origin",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const browserFetch: WebApiFetch = crossOriginFetch((url, init) =>
            globalThis.fetch(url, init),
          );
          yield* harness.download(harness.key, browserFetch);
          harness.apply();
          expect(data(readerView(harness.replica.db))).toEqual(
            data(readerView(harness.pair.replica.db)),
          );
        }),
      ),
  );

  it.effect(
    "stores the read time of a group attachment from the personal library's synced setting, as the client does, from the first build on",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const setting = `lastRead_g${GROUP_ID}_PDF2GRUP`;
          const lastRead = () =>
            harness.replica.db.get<{ lastRead: number | null }>(
              sql`select a.lastRead from itemAttachments a join items i using (itemID)
                join groups g using (libraryID) where g.groupID = ${GROUP_ID} and i.key = 'PDF2GRUP'`,
            )?.lastRead ?? null;

          harness.api.user.putSetting(setting, 1700000000);
          yield* syncAndApply(harness);
          expect(lastRead()).toBe(1700000000);

          harness.api.user.putSetting(setting, 1700000100);
          yield* syncAndApply(harness);
          expect(lastRead()).toBe(1700000100);

          harness.api
            .library({ type: "group", id: GROUP_ID })
            .updateItem("PDF2GRUP", {
              title: "Renamed",
            });
          yield* syncAndApply(harness);
          expect(lastRead()).toBe(1700000100);

          harness.api.user.deleteSetting(setting);
          yield* syncAndApply(harness);
          expect(lastRead()).toBeNull();
        }),
      ),
  );

  it.effect(
    "clears the read time of a group attachment whose setting is gone when an expired deletion log makes a full comparison",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const setting = `lastRead_g${GROUP_ID}_PDF2GRUP`;
          const lastRead = () =>
            harness.replica.db.get<{ lastRead: number | null }>(
              sql`select a.lastRead from itemAttachments a join items i using (itemID)
                join groups g using (libraryID) where g.groupID = ${GROUP_ID} and i.key = 'PDF2GRUP'`,
            )?.lastRead ?? null;
          yield* syncAndApply(harness);
          harness.api.user.putSetting(setting, 1700000100);
          yield* syncAndApply(harness);
          expect(lastRead()).toBe(1700000100);

          harness.api.user.deleteSetting(setting);
          expireDeletionLog(harness);
          yield* syncAndApply(harness);
          expect(
            harness.api.requests.some(
              (request) =>
                request.path === `${USER}/deleted` && request.status === 409,
            ),
          ).toBe(true);
          expect(lastRead()).toBeNull();
        }),
      ),
  );

  it.effect(
    "keeps an item whose key a collection of the same library also has, when an expired deletion log makes a full comparison",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          harness.api.user.putCollection({
            key: "SAMEKEY1",
            name: "Same key collection",
            parentCollection: false,
            relations: {},
          });
          harness.api.user.putItem({
            key: "SAMEKEY1",
            itemType: "book",
            title: "Same key item",
          });
          yield* syncAndApply(harness);
          expect(titleIn(harness, "user", "SAMEKEY1")).toBe("Same key item");

          harness.api.user.updateItem(firstItem(harness, "user").key, {
            title: "A changed title",
          });
          expireDeletionLog(harness);
          yield* syncAndApply(harness);
          expect(
            harness.api.requests.some(
              (request) =>
                request.path === `${USER}/deleted` && request.status === 409,
            ),
          ).toBe(true);
          expect(titleIn(harness, "user", "SAMEKEY1")).toBe("Same key item");
          expect(
            harness.replica.db.all(
              sql`select collectionName from collections where key = 'SAMEKEY1'`,
            ),
          ).toEqual([{ collectionName: "Same key collection" }]);
        }),
      ),
  );

  it.effect(
    "stages a later sync of 450 records in inbox rows of at most 200 records",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          for (let n = 0; n < 450; n++)
            harness.api.user.putItem({
              key: `MANY${String(n).padStart(4, "0")}`,
              itemType: "book",
              title: `Book ${n}`,
            });
          yield* harness.download();
          const rows = harness.replica.db.all<{ records: number }>(
            sql`select json_array_length(json) as records from replicaInbox`,
          );
          expect(rows.reduce((sum, row) => sum + Number(row.records), 0)).toBe(
            450,
          );
          expect(Math.max(...rows.map((row) => Number(row.records)))).toBe(200);
          harness.apply();
          expect(
            itemsIn(harness, "user").filter((item) =>
              item.key.startsWith("MANY"),
            ),
          ).toHaveLength(450);
        }),
      ),
  );

  it.effect(
    "builds a library of 450 items with statements of at most 200 records each",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          for (let n = 0; n < 450; n++)
            harness.api.user.putItem({
              key: `BULK${String(n).padStart(4, "0")}`,
              itemType: "book",
              title: `Book ${n}`,
              tags: [{ tag: `tag ${n}` }],
            });
          yield* syncAndApply(harness);
          expect(
            itemsIn(harness, "user").filter((item) =>
              item.key.startsWith("BULK"),
            ),
          ).toHaveLength(450);
        }),
      ),
  );

  it.effect(
    "removes a deleted parent and its 300 child notes with statements of at most 200 rows each",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const { user } = harness.api;
          user.putItem({ key: "BIGPAREN", itemType: "book", title: "Big" });
          for (let n = 0; n < 300; n++)
            user.putItem({
              key: `NOTE${String(n).padStart(4, "0")}`,
              itemType: "note",
              note: `<p>${n}</p>`,
              parentItem: "BIGPAREN",
            });
          yield* syncAndApply(harness);
          user.deleteItem("BIGPAREN");
          yield* syncAndApply(harness);
          expect(
            itemsIn(harness, "user").filter(
              (item) => item.key === "BIGPAREN" || item.key.startsWith("NOTE"),
            ),
          ).toEqual([]);
        }),
      ),
  );

  it.effect(
    "stages a later deletion list of 450 keys in inbox rows of at most 200 keys, one row for each staging",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const keys = Array.from(
            { length: 450 },
            (_, n) => `GONE${String(n).padStart(4, "0")}`,
          );
          for (const key of keys)
            harness.api.user.putItem({ key, itemType: "book", title: key });
          yield* syncAndApply(harness);
          for (const key of keys) harness.api.user.deleteItem(key);
          yield* harness.download();
          const rows = harness.replica.db.all<{ records: number }>(
            sql`select json_array_length(json) as records from replicaInbox where list = 'deletedItems'`,
          );
          expect(rows.map((row) => Number(row.records))).toEqual([
            200, 200, 50,
          ]);
          harness.apply();
          expect(
            itemsIn(harness, "user").filter((item) =>
              item.key.startsWith("GONE"),
            ),
          ).toEqual([]);
        }),
      ),
  );

  it.effect(
    "downloads no record again in a full comparison whose newer version the replica refused",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          harness.api.user.putItem({
            key: "REFUSED1",
            itemType: "book",
            title: "Known type",
          });
          yield* syncAndApply(harness);
          harness.api.user.putItem({
            key: "REFUSED1",
            itemType: "spaceship",
            title: "Unknown type",
          });
          yield* syncAndApply(harness);
          harness.api.user.putItem({
            key: "LATER001",
            itemType: "book",
            title: "Later",
          });
          expireDeletionLog(harness);
          const asked: string[] = [];
          yield* harness.download(harness.key, (url, init) => {
            asked.push(String(url));
            return globalThis.fetch(url, init);
          });
          harness.apply();
          expect(asked.some((url) => url.includes("LATER001"))).toBe(true);
          expect(asked.filter((url) => url.includes("REFUSED1"))).toEqual([]);
        }),
      ),
  );

  it.effect(
    "downloads again the annotation of an attachment that waited for a new parent when the old parent is deleted",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const { user } = harness.api;
          user.putItem({ key: "OLDPAREN", itemType: "book", title: "Old" });
          user.putItem({
            key: "MOVEDPDF",
            itemType: "attachment",
            linkMode: "imported_url",
            title: "Moved",
            url: "https://example.org/a.pdf",
            contentType: "application/pdf",
            filename: "a.pdf",
            parentItem: "OLDPAREN",
          });
          user.putItem({
            key: "KEPTANNO",
            itemType: "annotation",
            parentItem: "MOVEDPDF",
            annotationType: "highlight",
            annotationText: "Kept",
            annotationComment: "",
            annotationColor: "#ffd400",
            annotationPageLabel: "1",
            annotationSortIndex: "00000|000000|00000",
            annotationPosition: JSON.stringify({
              pageIndex: 0,
              rects: [[1, 2, 3, 4]],
            }),
          });
          yield* syncAndApply(harness);
          const annotation = () =>
            harness.replica.db.all(
              sql`select i.key, p.key as parent from itemAnnotations a join items i using (itemID)
                join items p on p.itemID = a.parentItemID where i.key = 'KEPTANNO'`,
            );
          expect(annotation()).toEqual([
            { key: "KEPTANNO", parent: "MOVEDPDF" },
          ]);

          user.putItem({
            key: "NEWPAREN",
            itemType: "spaceship",
            title: "New",
          });
          user.updateItem("MOVEDPDF", { parentItem: "NEWPAREN" });
          yield* syncAndApply(harness);
          user.deleteItem("OLDPAREN");
          yield* syncAndApply(harness);
          expect(annotation()).toEqual([]);
          expect(
            harness.replica.db.all(
              sql`select key from replicaSyncMeta where key like 'compareInFull:%'`,
            ),
          ).toEqual([{ key: "compareInFull:1" }]);

          user.updateItem("NEWPAREN", { itemType: "book" });
          yield* syncAndApply(harness);
          expect(annotation()).toEqual([
            { key: "KEPTANNO", parent: "MOVEDPDF" },
          ]);
          expect(
            harness.replica.db.all(
              sql`select key from replicaSyncMeta where key like 'compareInFull:%'`,
            ),
          ).toEqual([]);
        }),
      ),
  );

  it.effect(
    "in an incremental pass replaces a read time staged by a failed pass, so a setting that is now invalid keeps the stored read time",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const setting = `lastRead_g${GROUP_ID}_PDF2GRUP`;
          const lastRead = () =>
            harness.replica.db.get<{ lastRead: number | null }>(
              sql`select a.lastRead from itemAttachments a join items i using (itemID)
                join groups g using (libraryID) where g.groupID = ${GROUP_ID} and i.key = 'PDF2GRUP'`,
            )?.lastRead ?? null;
          yield* syncAndApply(harness);
          harness.api.user.putSetting(setting, 21);
          yield* syncAndApply(harness);
          expect(lastRead()).toBe(21);

          harness.api.user.putSetting(setting, 42);
          harness.api.inject({
            match: (request) =>
              request.path === `${USER}/items` &&
              request.query.format === "versions",
            answer: { status: 400, body: "Bad request" },
          });
          const failed = yield* syncAndApply(harness);
          expect(failed.report.libraries[0]).toMatchObject({
            outcome: "failed",
          });
          expect(lastRead()).toBe(21);

          harness.api.user.putSetting(setting, "not a time");
          yield* syncAndApply(harness);
          expect(
            harness.api.requests.some(
              (request) =>
                request.path === `${USER}/deleted` && request.status === 409,
            ),
          ).toBe(false);
          expect(lastRead()).toBe(21);
        }),
      ),
  );

  it.effect(
    "in a full comparison drops a read time staged by a failed pass, and keeps a stored read time whose setting has an invalid value",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const setting = `lastRead_g${GROUP_ID}_PDF2GRUP`;
          const lastRead = () =>
            harness.replica.db.get<{ lastRead: number | null }>(
              sql`select a.lastRead from itemAttachments a join items i using (itemID)
                join groups g using (libraryID) where g.groupID = ${GROUP_ID} and i.key = 'PDF2GRUP'`,
            )?.lastRead ?? null;
          yield* syncAndApply(harness);

          harness.api.user.putSetting(setting, 1700000100);
          harness.api.inject({
            match: (request) =>
              request.path === `${USER}/items` &&
              request.query.format === "versions",
            answer: { status: 400, body: "Bad request" },
          });
          const failed = yield* syncAndApply(harness);
          expect(failed.report.libraries[0]).toMatchObject({
            outcome: "failed",
          });
          expect(lastRead()).toBeNull();
          harness.api.user.deleteSetting(setting);
          expireDeletionLog(harness);
          yield* syncAndApply(harness);
          expect(lastRead()).toBeNull();

          harness.api.user.putSetting(setting, 1700000200);
          yield* syncAndApply(harness);
          expect(lastRead()).toBe(1700000200);
          harness.api.user.putSetting(setting, "not a time");
          yield* syncAndApply(harness);
          expect(lastRead()).toBe(1700000200);
          harness.api.user.putSetting("lastPageIndex_u_ABCD2345", 3);
          expireDeletionLog(harness);
          yield* syncAndApply(harness);
          expect(
            harness.api.requests.filter(
              (request) =>
                request.path === `${USER}/deleted` && request.status === 409,
            ).length,
          ).toBe(2);
          expect(lastRead()).toBe(1700000200);
        }),
      ),
  );

  it.effect("costs one conditional request for an unchanged library", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        yield* syncAndApply(harness);
        harness.api.clearRequests();

        const report = yield* harness.download();

        for (const prefix of [USER, GROUP]) {
          const requests = harness.api.requests.filter(inLibrary(prefix));
          expect(requests).toHaveLength(1);
          expect(requests[0]).toMatchObject({
            path: `${prefix}/settings`,
            status: 304,
          });
          expect(requests[0]!.ifModifiedSinceVersion).toBeGreaterThan(0);
        }
        expect(
          harness.api.requests.map((request) => request.path).sort(),
        ).toEqual(
          [
            "/keys/current",
            `${USER}/groups`,
            `${GROUP}/settings`,
            `${USER}/settings`,
          ].sort(),
        );
        expect(report.libraries.map((library) => library.outcome)).toEqual([
          "unchanged",
          "unchanged",
        ]);
        expect(report.needsApply).toBe(false);
      }),
    ),
  );

  it.effect(
    "asks for an apply of a new account name when no library changed, and the apply stores it",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          harness.api.addKey(harness.key, READ_ALL_ACCESS, {
            ...PARITY_USER,
            username: "renamed reader",
          });

          const report = yield* harness.download();

          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "unchanged",
            "unchanged",
          ]);
          expect(report.needsApply).toBe(true);
          harness.apply();
          expect(
            harness.replica.db.get(
              sql`select value from settings where setting = 'account' and key = 'username'`,
            ),
          ).toEqual({ value: "renamed reader" });
        }),
      ),
  );

  it.effect(
    "sends the version of the vendored Zotero schema with each request",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);

          expect(harness.api.requests.length).toBeGreaterThan(0);
          expect(
            new Set(
              harness.api.requests.map(
                (request) => request.headers["zotero-schema-version"],
              ),
            ),
          ).toEqual(new Set([String(zoteroSchema.version)]));
        }),
      ),
  );

  it.effect("starts the pass again when the library changes during it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        yield* syncAndApply(harness);
        const item = firstItem(harness, "user");
        harness.api.user.updateItem(item.key, { title: "Before the pass" });
        harness.api.inject({
          match: (request) =>
            request.path === `${USER}/items` &&
            request.query.format === "versions",
          before: (api) =>
            api.user.updateItem(item.key, { title: "During the pass" }),
        });
        harness.api.clearRequests();

        const { report } = yield* driven(syncAndApply(harness));

        expect(
          harness.api.requests.filter(
            (request) => request.path === `${USER}/settings`,
          ),
        ).toHaveLength(2);
        expect(report.libraries[0]).toMatchObject({
          outcome: "staged",
          version: harness.api.user.version,
        });
        expect(titleIn(harness, "user", item.key)).toBe("During the pass");
      }),
    ),
  );

  it.effect(
    "keeps the stored version and the readable data after a failed pass",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          const before = readerView(harness.replica.db);
          const versions = libraryVersions(harness.replica.db);
          const item = firstItem(harness, "user");
          harness.api.user.updateItem(item.key, { title: "Never applied" });
          harness.api
            .library({ type: "group", id: GROUP_ID })
            .updateItem(firstItem(harness, "group").key, { title: "Applied" });
          harness.api.inject({
            match: (request) => request.path === `${USER}/deleted`,
            times: 3,
            answer: { status: 500, body: "Internal error" },
          });

          const { report, applied } = yield* driven(syncAndApply(harness));

          expect(report.libraries[0]).toMatchObject({
            outcome: "failed",
            error: {
              _tag: "WebApiProtocolError",
              reason: "status",
              status: 500,
            },
          });
          expect(applied.map((library) => library.library.type)).toEqual([
            "group",
          ]);
          const after = readerView(harness.replica.db);
          expect(libraryVersions(harness.replica.db).user).toBe(versions.user);
          expect(after.user).toEqual(before.user);
          expect(titleIn(harness, "user", item.key)).not.toBe("Never applied");
        }),
      ),
  );

  it.effect(
    "continues an interrupted first build from its written waves without fetching stored objects again",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          for (let index = 0; index < 450; index++) {
            harness.api.user.putItem({
              key: `BULK${String(index).padStart(4, "0")}`,
              itemType: "book",
              title: `Bulk book ${index}`,
            });
          }
          const isItemBatch = (request: FakeRequest) =>
            request.path === `${USER}/items` &&
            request.query.itemKey !== undefined;
          const release = harness.api.hold(
            (request) =>
              isItemBatch(request) &&
              harness.api.requests.filter(
                (entry) => isItemBatch(entry) && entry.status !== null,
              ).length >= 4,
          );
          const fiber = yield* Effect.forkChild(harness.download(), {
            startImmediately: true,
          });
          yield* waitFor(
            harness,
            (requests) =>
              requests.filter(
                (entry) => isItemBatch(entry) && entry.status === 200,
              ).length >= 4,
          );
          yield* stagedAtLeast(harness, 4 * 50);
          yield* Fiber.interrupt(fiber);
          release();
          const firstRun = harness.api.requests.filter(
            (request) => isItemBatch(request) && request.status === 200,
          );
          expect(firstRun.length).toBeGreaterThanOrEqual(4);
          expect(libraryVersions(harness.replica.db).user).toBe(0);
          harness.api.clearRequests();

          yield* syncAndApply(harness);

          const again = new Set(
            fetchedKeys(harness.api.requests.filter(isItemBatch)),
          );
          expect(fetchedKeys(firstRun).filter((key) => again.has(key))).toEqual(
            [],
          );
          expect(libraryVersions(harness.replica.db).user).toBe(
            harness.api.user.version,
          );
          const view = readerView(harness.replica.db) as Record<
            string,
            { items: unknown[] }
          >;
          expect(view.user!.items.length).toBeGreaterThan(450);
        }),
      ),
  );

  it.effect(
    "runs at most four requests at a time and fetches 50 keys with an explicit limit",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          for (let index = 0; index < 400; index++) {
            harness.api.user.putItem({
              key: `MANY${String(index).padStart(4, "0")}`,
              itemType: "journalArticle",
              title: `Article ${index}`,
            });
          }
          const isItemBatch = (request: FakeRequest) =>
            request.path === `${USER}/items` &&
            request.query.itemKey !== undefined;
          const release = harness.api.hold(isItemBatch);
          const fiber = yield* Effect.forkChild(harness.download(), {
            startImmediately: true,
          });
          yield* Effect.promise(() =>
            harness.api.until((api) => api.inFlight === 4),
          );
          release();
          yield* Fiber.join(fiber);

          expect(harness.api.maxInFlight).toBe(4);
          const batches = harness.api.requests.filter(isItemBatch);
          expect(batches.length).toBeGreaterThanOrEqual(9);
          for (const batch of batches) {
            const keys = batch.query.itemKey!.split(",");
            expect(keys.length).toBeLessThanOrEqual(50);
            expect(batch.query.limit).toBe(String(keys.length));
            expect(batch.query.includeTrashed).toBe("1");
          }
        }),
      ),
  );

  it.effect.each([
    { objectsPerRequest: 20, mib: 64, most: 20 },
    { objectsPerRequest: 100, mib: 64, most: 100 },
    { objectsPerRequest: 250, mib: 64, most: 100 },
    { objectsPerRequest: 100, mib: 32, most: 64 },
  ])(
    "fetches $most keys in one request for objectsPerRequest $objectsPerRequest at $mib MiB",
    ({ objectsPerRequest, mib, most }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness({
            objectsPerRequest,
            budgetBytes: mib * 1024 ** 2,
          });
          const added = Array.from(
            { length: 400 },
            (_, index) => `MANY${String(index).padStart(4, "0")}`,
          );
          for (const key of added)
            harness.api.user.putItem({ key, itemType: "journalArticle" });
          yield* harness.download();

          const batches = harness.api.requests
            .filter(
              (request) =>
                request.path === `${USER}/items` &&
                request.query.itemKey !== undefined,
            )
            .map((request) => request.query.itemKey!.split(","));
          expect(Math.max(...batches.map((keys) => keys.length))).toBe(most);
          expect(batches.flat()).toEqual(expect.arrayContaining(added));
        }),
      ),
  );

  it.effect(
    "asks again for the keys of an answer that holds fewer objects than Total-Results",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          harness.api.inject({
            match: (request) =>
              request.path === `${USER}/items` &&
              request.query.itemKey !== undefined,
            truncate: 3,
          });
          yield* syncAndApply(harness);
          expect(data(readerView(harness.replica.db))).toEqual(
            data(readerView(harness.pair.replica.db)),
          );
          const batches = harness.api.requests.filter(
            (request) =>
              request.path === `${USER}/items` &&
              request.query.itemKey !== undefined,
          );
          const [first, retry] = batches.map((request) =>
            request.query.itemKey!.split(","),
          );
          expect(retry).toHaveLength(first!.length - 3);
          expect(first).toEqual(expect.arrayContaining(retry!));
        }),
      ),
  );

  it.effect.each([
    [429, { "Retry-After": "0" }],
    [503, { "Retry-After": "0" }],
    [429, { "Retry-After": "0", Backoff: "0" }],
    [503, { "Retry-After": "0", Backoff: "0" }],
  ] as const)(
    "spaces all five attempts after a %i with %j",
    ([status, headers]) =>
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        const path = `${USER}/settings`;
        harness.api.inject({
          match: (request) => request.path === path,
          times: 5,
          answer: { status, headers },
        });
        const clock = yield* Clock.Clock;
        const attempts: number[] = [];
        const report = yield* driven(
          harness.download(harness.key, (url, init) => {
            if (url.pathname === path)
              attempts.push(clock.currentTimeMillisUnsafe());
            return globalThis.fetch(url, init);
          }),
        );
        expect(attempts).toEqual([0, 10_000, 20_000, 30_000, 40_000]);
        expect(report.libraries[0]).toMatchObject({
          outcome: "failed",
          error: { _tag: "WebApiRateLimited", attempts: 5 },
        });
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    [0, 10],
    [30, 30],
  ] as const)(
    "pauses every request for Backoff of %i seconds",
    ([backoff, wait]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const isTarget = (request: FakeRequest) =>
            request.path === `${USER}/collections` &&
            request.query.format === "versions";
          harness.api.inject({ match: isTarget, backoff });
          const stamped = yield* stampedFetch();
          const signals = logSignals(stamped.mark);
          const fiber = yield* Effect.forkChild(
            signals.provide(harness.download(harness.key, stamped.fetch)),
            { startImmediately: true },
          );
          yield* signals.until("asked for a pause", 1);
          yield* stamped.waitsExactly("asked for a pause", 1, wait);
          const report = yield* Fiber.join(fiber);
          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "staged",
            "staged",
          ]);
        }),
      ),
  );

  it.effect("waits for Retry-After on a 429 and retries the request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        const isTarget = (request: FakeRequest) =>
          request.path === `${USER}/settings`;
        harness.api.inject({
          match: isTarget,
          answer: { status: 429, headers: { "Retry-After": "7" } },
        });
        const stamped = yield* stampedFetch();
        const signals = logSignals(stamped.mark);
        const fiber = yield* Effect.forkChild(
          signals.provide(harness.download(harness.key, stamped.fetch)),
          { startImmediately: true },
        );
        yield* signals.until("limited the request rate", 1);
        yield* stamped.waitsExactly("limited the request rate", 1, 10);
        const report = yield* Fiber.join(fiber);
        expect(
          harness.api.requests
            .filter(isTarget)
            .map((request) => request.status),
        ).toEqual([429, 200]);
        expect(report.libraries[0]).toMatchObject({ outcome: "staged" });
      }),
    ),
  );

  it.effect(
    "waits 30, 60 and 300 seconds on a 429 without Retry-After, fails the library as rate limited after five, and keeps the wait of the fifth for the next request",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const isTarget = (request: FakeRequest) =>
            request.path === `${USER}/settings`;
          harness.api.inject({
            match: isTarget,
            times: 5,
            answer: { status: 429 },
          });
          const stamped = yield* stampedFetch();
          const signals = logSignals(stamped.mark);
          const fiber = yield* Effect.forkChild(
            signals.provide(harness.download(harness.key, stamped.fetch)),
            { startImmediately: true },
          );
          for (const [index, seconds] of [30, 60, 300, 300, 300].entries()) {
            yield* signals.until("limited the request rate", index + 1);
            yield* stamped.waitsExactly(
              "limited the request rate",
              index + 1,
              seconds,
            );
          }
          const report = yield* Fiber.join(fiber);
          expect(report.libraries[0]).toMatchObject({
            outcome: "failed",
            error: { _tag: "WebApiRateLimited", attempts: 5 },
          });
        }),
      ),
    30_000,
  );

  it.effect(
    "takes one step of the wait for a burst of 429 answers, the next step for the next burst, and the first step again after a success",
    ({ annotate }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            annotate(
              "https://github.com/aidenlx/zotlit-repo/issues/325",
              "issue",
            ),
          );
          const harness = yield* syncHarness();
          for (let index = 0; index < 400; index++) {
            harness.api.user.putItem({
              key: `MANY${String(index).padStart(4, "0")}`,
              itemType: "journalArticle",
              title: `Article ${index}`,
            });
          }
          const isItemBatch = (request: FakeRequest) =>
            request.path === `${USER}/items` &&
            request.query.itemKey !== undefined;
          const clock = yield* Clock.clockWith((current) =>
            Effect.succeed(current),
          );
          const sentAt: number[] = [];
          const fetch: WebApiFetch = (url, init) => {
            if (
              url.href.includes(`${USER}/items?`) &&
              url.href.includes("itemKey=")
            )
              sentAt.push(clock.currentTimeMillisUnsafe());
            return globalThis.fetch(url, init);
          };
          const signals = logSignals();
          const batches = () => harness.api.requests.filter(isItemBatch);
          const held = (succeeded: number) =>
            Effect.promise(() =>
              harness.api.until(
                (api) =>
                  api.inFlight === 4 &&
                  batches().filter((request) => request.status === 200)
                    .length >= succeeded,
              ),
            );

          let release = harness.api.hold(isItemBatch);
          const fiber = yield* Effect.forkChild(
            signals.provide(harness.download(harness.key, fetch)),
            { startImmediately: true },
          );
          const releaseRound = (last: boolean) => {
            const next = last ? () => {} : harness.api.hold(isItemBatch);
            release();
            release = next;
          };
          const burst = Effect.fnUntraced(function* (
            succeeded: number,
            refusals: number,
            last: boolean = false,
          ) {
            yield* held(succeeded);
            harness.api.inject({
              match: isItemBatch,
              times: 4,
              answer: { status: 429 },
            });
            const before = sentAt.length;
            const refusedAt = clock.currentTimeMillisUnsafe();
            releaseRound(last);
            yield* signals.until("limited the request rate", refusals);
            return { before, refusedAt };
          });
          const retriesAfter = Effect.fnUntraced(function* (
            { before, refusedAt }: { before: number; refusedAt: number },
            seconds: number,
          ) {
            yield* TestClock.adjust(
              Duration.millis(
                refusedAt + seconds * 1000 - clock.currentTimeMillisUnsafe(),
              ),
            );
            yield* Effect.promise(() =>
              harness.api.until(() => batches().length >= before + 4),
            );
            return sentAt
              .slice(before, before + 4)
              .map((at) => (at - refusedAt) / 1000);
          });

          const first = yield* burst(0, 4);
          const firstRetries = yield* retriesAfter(first, 30);
          expect(firstRetries).toEqual([30, 30, 30, 30]);

          const second = yield* burst(0, 8);
          const secondRetries = yield* retriesAfter(second, 60);
          expect(secondRetries).toEqual([60, 60, 60, 60]);

          yield* held(0);
          releaseRound(false);
          const afterSuccess = yield* burst(4, 12, true);
          const retriesAfterSuccess = yield* retriesAfter(afterSuccess, 30);
          expect(retriesAfterSuccess).toEqual([30, 30, 30, 30]);

          const report = yield* driven(Fiber.join(fiber));
          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "staged",
            "staged",
          ]);
        }),
      ),
    30_000,
  );

  it.effect(
    "gives a typed error for a wrong key and for a key that reads no library",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const wrong = yield* Effect.flip(harness.download(newApiKey()));
          expect(wrong._tag).toBe("WebApiKeyInvalid");

          const blind = newApiKey();
          harness.api.addKey(blind, { user: { library: false }, groups: {} });
          const none = yield* Effect.flip(harness.download(blind));
          expect(none._tag).toBe("WebApiNoAccess");
          expect(libraryVersions(harness.replica.db)).toEqual({ user: 0 });
        }),
      ),
  );

  it.effect(
    "counts a group permission as a readable library only when the account is in a group",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const member = newApiKey();
          harness.api.addKey(member, {
            user: { library: false },
            groups: { all: { library: true } },
          });
          const verify = (key: string) =>
            verifyKey({
              apiKey: Redacted.make(key),
              baseUrl: harness.server.url,
            }).pipe(Effect.provide(FetchHttpClient.layer));
          const libraries = (key: string) =>
            Effect.flatMap(verify(key), (verified) =>
              listKeyLibraries(verified),
            );
          expect((yield* libraries(member)).readsLibraries).toBe(true);
          harness.api.leaveGroup(GROUP_ID);
          expect((yield* libraries(member)).readsLibraries).toBe(false);
        }),
      ),
  );

  it.effect(
    "compares the personal library in full when the key's note permission changes with no change in the library, and fetches only the notes it gains",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const withoutNotes = {
            user: { library: true, notes: false },
            groups: { all: { library: true, write: false } },
          };
          const harness = yield* syncHarness({ access: withoutNotes });
          const expected = harness.pair.records
            .find((record) => record.group === null)!
            .items.filter((item) => item.data.itemType === "note")
            .map((item) => item.key)
            .sort();
          expect(expected.length).toBeGreaterThan(0);
          const notes = () =>
            harness.replica.db
              .all<{ key: string }>(
                sql`select key from items where libraryID = 1
                  and itemID in (select itemID from itemNotes)
                  and itemID not in (select itemID from itemAttachments) order by key`,
              )
              .map((row) => row.key);
          yield* syncAndApply(harness);
          expect(notes()).toEqual([]);

          harness.api.addKey(harness.key, READ_ALL_ACCESS);
          const before = harness.api.requests.length;
          yield* syncAndApply(harness);

          expect(notes()).toEqual(expected);
          expect(
            fetchedKeys(
              harness.api.requests.slice(before).filter(inLibrary(USER)),
            ).sort(),
          ).toEqual(expected);
          const settled = harness.api.requests.length;
          yield* syncAndApply(harness);
          expect(
            harness.api.requests
              .slice(settled)
              .filter(inLibrary(USER))
              .map((request) => request.path),
          ).toEqual([`${USER}/settings`]);

          harness.api.addKey(harness.key, withoutNotes);
          yield* syncAndApply(harness);

          expect(notes()).toEqual([]);
        }),
      ),
  );

  it.effect(
    "keeps a key that is deleted and created again between two syncs, because the server drops it from the deletion log when it is saved",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          harness.api.user.putItem({
            key: "AGAIN001",
            itemType: "book",
            title: "Created",
          });
          yield* syncAndApply(harness);
          harness.api.user.deleteItem("AGAIN001");
          harness.api.user.putItem({
            key: "AGAIN001",
            itemType: "book",
            title: "Created again",
          });

          yield* syncAndApply(harness);

          expect(titleIn(harness, "user", "AGAIN001")).toBe("Created again");
        }),
      ),
  );

  it.effect(
    "deletes a key that both the version map and the deletion list name, as the desktop client does",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          harness.api.user.putItem({
            key: "AGAIN001",
            itemType: "book",
            title: "Created",
          });
          yield* syncAndApply(harness);
          const { user } = harness.api;
          user.deleteItem("AGAIN001");
          user.putItem({
            key: "AGAIN001",
            itemType: "book",
            title: "Created again",
          });
          user.deletions.push({
            objectType: "item",
            key: "AGAIN001",
            version: user.version,
          });

          yield* syncAndApply(harness);

          expect(titleIn(harness, "user", "AGAIN001")).toBeUndefined();
        }),
      ),
  );

  it.effect(
    "discards a staged pass made under another note permission before it reuses the staging, so a key without note access never applies staged notes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const notes = () =>
            harness.replica.db
              .all<{ key: string }>(
                sql`select key from items where libraryID = 1
                  and itemID in (select itemID from itemNotes)
                  and itemID not in (select itemID from itemAttachments)`,
              )
              .map((row) => row.key);
          const staged = yield* harness.download();
          expect(staged.needsApply).toBe(true);
          harness.api.addKey(harness.key, {
            user: { library: true, notes: false },
            groups: { all: { library: true, write: false } },
          });

          yield* syncAndApply(harness);

          expect(notes()).toEqual([]);
          expect(itemsIn(harness, "user").length).toBeGreaterThan(0);
        }),
      ),
  );

  it.effect(
    "stages a build in another language only in its own file, so the next incremental sync of the served replica applies no pass when every library fails",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          const before = libraryVersions(harness.replica.db);
          harness.api.user.updateItem(firstItem(harness, "user").key, {
            title: "Changed for the rebuild",
          });
          harness.api.inject({
            match: (request) => request.path === `${GROUP}/settings`,
            answer: { status: 400, body: "Bad request" },
          });
          const beside = harness.openReplica();
          const rebuilt = yield* downloadTo(beside.db, {
            apiKey: Redacted.make(harness.key),
            baseUrl: harness.server.url,
            writer: { locale: "en-GB" },
          }).pipe(
            Effect.provide(FetchHttpClient.layer),
            Effect.ensuring(Effect.sync(() => beside.close())),
          );
          expect(rebuilt.libraries.map((library) => library.outcome)).toEqual([
            "staged",
            "failed",
          ]);
          for (const path of [`${USER}/settings`, `${GROUP}/settings`])
            harness.api.inject({
              match: (request) => request.path === path,
              answer: { status: 400, body: "Bad request" },
            });

          const report = yield* harness.download();

          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "failed",
            "failed",
          ]);
          expect(report.needsApply).toBe(false);
          harness.apply();
          expect(libraryVersions(harness.replica.db)).toEqual(before);
        }),
      ),
  );

  it.effect(
    "builds a replica in another language beside the served one row for row as a fresh build in that language makes it, after many server changes and an item whose new type the vocabulary lacks, and leaves the served replica as it was",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const now = Temporal.Instant.from("2026-11-27T12:00:00Z");
          const download = (db: ReplicaClient["db"], locale = "en-US") =>
            downloadTo(db, {
              apiKey: Redacted.make(harness.key),
              baseUrl: harness.server.url,
              writer: { now, locale },
            }).pipe(Effect.provide(FetchHttpClient.layer));
          yield* download(harness.replica.db);
          applyDownloaded(harness.replica.db, { now, locale: "en-US" });
          const user = harness.api.user;
          const records = harness.pair.records.find(
            (record) => record.group === null,
          )!.items;
          const parent = records.find(
            (item) =>
              !isParentKey(item.data.parentItem) &&
              records.some((child) => child.data.parentItem === item.key),
          )!;
          const others = records.filter(
            (item) =>
              !isParentKey(item.data.parentItem) &&
              item.key !== parent.key &&
              item.data.itemType !== "note" &&
              item.data.itemType !== "attachment",
          );
          user.updateItem(parent.key, {
            itemType: "unknownFutureType",
            date: "01/02/2020",
          });
          user.updateItem(others[0]!.key, { date: "03/04/2021" });
          user.updateItem(others[1]!.key, { title: "Renamed on the web" });
          user.trashItem(others[2]!.key);
          user.deleteItem(others[3]!.key);
          user.putItem({
            key: "NEWBK222",
            itemType: "book",
            title: "Added",
            date: "05/06/2022",
          });
          user.putItem({
            key: "NEWNT222",
            itemType: "note",
            note: "<p>New note</p>",
            parentItem: "NEWBK222",
          });
          harness.api
            .library({ type: "group", id: GROUP_ID })
            .updateItem(firstItem(harness, "group").key, {
              date: "07/08/2019",
            });

          const served = replicaRows(harness.replica.db);
          const beside = harness.openReplica();
          yield* download(beside.db, "en-GB");
          applyDownloaded(beside.db, { now, locale: "en-GB" });
          expect(replicaRows(harness.replica.db)).toEqual(served);
          harness.replaceReplica(beside);
          const fresh = openNodeReplica();
          try {
            createReplica(fresh.db);
            yield* download(fresh.db, "en-GB");
            applyDownloaded(fresh.db, { now, locale: "en-GB" });

            expect(replicaRows(harness.replica.db)).toEqual(
              replicaRows(fresh.db),
            );
            expect(
              harness.replica.db.get(
                sql`select 1 as stored from items where libraryID = 1 and key = ${parent.key}`,
              ),
            ).toBeUndefined();
          } finally {
            fresh.close();
          }
        }),
      ),
  );

  it.effect(
    "keeps a rebuilt replica row for row equal to a fresh build of the same server after each step: a parent of a note gets a type the vocabulary lacks, an incremental sync skips it, a rebuild beside the replica leaves it out, the parent returns",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const now = Temporal.Instant.from("2026-11-27T12:00:00Z");
          const download = (db: ReplicaClient["db"], locale = "en-US") =>
            downloadTo(db, {
              apiKey: Redacted.make(harness.key),
              baseUrl: harness.server.url,
              writer: { now, locale },
            }).pipe(Effect.provide(FetchHttpClient.layer));
          const sameAsFresh = (locale: string) =>
            Effect.gen(function* () {
              const fresh = openNodeReplica();
              try {
                createReplica(fresh.db);
                yield* download(fresh.db, locale);
                applyDownloaded(fresh.db, { now, locale });
                expect(replicaRows(harness.replica.db)).toEqual(
                  replicaRows(fresh.db),
                );
              } finally {
                fresh.close();
              }
            });
          const user = harness.api.user;
          user.putItem({
            key: "PARENT01",
            itemType: "book",
            title: "A parent",
            date: "01/02/2020",
          });
          user.putItem({
            key: "CHILD001",
            itemType: "note",
            note: "<p>A child note</p>",
            parentItem: "PARENT01",
          });
          user.putSetting(`lastRead_g${GROUP_ID}_PDF2GRUP`, 1700000400);
          const groupReadTime = () =>
            harness.replica.db.get<{ lastRead: number | null }>(
              sql`select a.lastRead from itemAttachments a join items i using (itemID)
                join groups g using (libraryID) where g.groupID = ${GROUP_ID} and i.key = 'PDF2GRUP'`,
            )?.lastRead;
          yield* download(harness.replica.db);
          applyDownloaded(harness.replica.db, { now, locale: "en-US" });

          user.updateItem("PARENT01", { itemType: "unknownFutureType" });
          yield* download(harness.replica.db);
          applyDownloaded(harness.replica.db, { now, locale: "en-US" });
          expect(titleIn(harness, "user", "PARENT01")).toBe("A parent");

          const beside = harness.openReplica();
          yield* download(beside.db, "en-GB");
          applyDownloaded(beside.db, { now, locale: "en-GB" });
          harness.replaceReplica(beside);
          yield* sameAsFresh("en-GB");
          expect(titleIn(harness, "user", "PARENT01")).toBeUndefined();
          expect(groupReadTime()).toBe(1700000400);

          user.updateItem("PARENT01", { itemType: "book" });
          yield* download(harness.replica.db);
          applyDownloaded(harness.replica.db, { now, locale: "en-GB" });
          yield* sameAsFresh("en-GB");
          expect(titleIn(harness, "user", "PARENT01")).toBe("A parent");
        }),
      ),
  );

  it.effect(
    "applies only the passes that the present sync confirmed: a pass that an earlier sync completed waits while its library fails",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          const before = libraryVersions(harness.replica.db);
          const item = firstItem(harness, "user").key;
          harness.api.user.updateItem(item, { title: "Staged, not applied" });
          expect((yield* harness.download()).needsApply).toBe(true);
          harness.api.user.deleteItem(item);
          harness.api.inject({
            match: (request) => request.path === `${USER}/settings`,
            answer: { status: 400, body: "Bad request" },
          });

          const report = yield* harness.download();

          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "failed",
            "unchanged",
          ]);
          expect(report.needsApply).toBe(false);
          harness.apply();
          expect(libraryVersions(harness.replica.db)).toEqual(before);

          yield* syncAndApply(harness);
          expect(titleIn(harness, "user", item)).toBeUndefined();
        }),
      ),
  );

  it.effect(
    "stores the read time of a group attachment that arrives after the personal setting that names it: in a first build, a rebuild in another language, and when the key reads the group later",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const personalOnly = {
            user: { library: true, notes: true },
            groups: {},
          };
          const harness = yield* syncHarness({ access: personalOnly });
          const now = Temporal.Instant.from("2026-11-27T12:00:00Z");
          const setting = `lastRead_g${GROUP_ID}_PDF2GRUP`;
          harness.api.user.putSetting(setting, 1700000200);
          const lastRead = () =>
            harness.replica.db.get<{ lastRead: number | null }>(
              sql`select a.lastRead from itemAttachments a join items i using (itemID)
                join groups g using (libraryID) where g.groupID = ${GROUP_ID} and i.key = 'PDF2GRUP'`,
            )?.lastRead ?? null;
          yield* syncAndApply(harness);
          expect(lastRead()).toBeNull();

          harness.api.addKey(harness.key, READ_ALL_ACCESS);
          yield* syncAndApply(harness);
          expect(lastRead()).toBe(1700000200);

          const beside = harness.openReplica();
          yield* downloadTo(beside.db, {
            apiKey: Redacted.make(harness.key),
            baseUrl: harness.server.url,
            writer: { now, locale: "en-GB" },
          }).pipe(Effect.provide(FetchHttpClient.layer));
          applyDownloaded(beside.db, { now, locale: "en-GB" });
          harness.replaceReplica(beside);
          expect(lastRead()).toBe(1700000200);

          const fresh = openNodeReplica();
          try {
            createReplica(fresh.db);
            yield* downloadTo(fresh.db, {
              apiKey: Redacted.make(harness.key),
              baseUrl: harness.server.url,
              writer: { now, locale: "en-GB" },
            }).pipe(Effect.provide(FetchHttpClient.layer));
            applyDownloaded(fresh.db, { now, locale: "en-GB" });
            expect(
              fresh.db.get<{ lastRead: number | null }>(
                sql`select a.lastRead from itemAttachments a join items i using (itemID)
                  join groups g using (libraryID) where g.groupID = ${GROUP_ID} and i.key = 'PDF2GRUP'`,
              )?.lastRead,
            ).toBe(1700000200);
          } finally {
            fresh.close();
          }
        }),
      ),
  );

  it.effect("syncs only the libraries that the key reads", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness({
          access: { user: { library: true }, groups: {} },
        });
        const { report } = yield* syncAndApply(harness);
        expect(report.libraries.map((library) => library.library)).toEqual([
          { type: "user", id: PARITY_USER.userID },
        ]);
        expect(Object.keys(readerView(harness.replica.db))).toEqual(["user"]);
        expect(
          harness.api.requests.some((request) =>
            request.path.startsWith("/groups"),
          ),
        ).toBe(false);
      }),
    ),
  );

  it.effect(
    "discards the staged pass of a group that the key no longer reads before it is applied",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const personalOnly = {
            user: { library: true, notes: true },
            groups: {},
          };
          const harness = yield* syncHarness({ access: personalOnly });
          yield* syncAndApply(harness);
          harness.api.addKey(harness.key, READ_ALL_ACCESS);
          const granted = yield* harness.download();
          expect(granted.libraries).toContainEqual(
            expect.objectContaining({
              library: { type: "group", id: GROUP_ID },
              outcome: "staged",
            }),
          );
          harness.api.addKey(harness.key, personalOnly);

          const report = yield* harness.download();

          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "unchanged",
          ]);
          expect(report.needsApply).toBe(false);
          harness.apply();
          expect(Object.keys(readerView(harness.replica.db))).toEqual(["user"]);
        }),
      ),
  );

  it.effect(
    "cancels the staged removal of a group that the key reads again",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          harness.api.addKey(harness.key, {
            user: { library: true, notes: true },
            groups: {},
          });
          const revoked = yield* harness.download();
          expect(revoked.libraries).toContainEqual({
            library: { type: "group", id: GROUP_ID },
            outcome: "removed",
          });
          harness.api.addKey(harness.key, READ_ALL_ACCESS);

          const report = yield* harness.download();

          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "unchanged",
            "unchanged",
          ]);
          expect(report.needsApply).toBe(false);
          harness.apply();
          expect(Object.keys(readerView(harness.replica.db)).sort()).toEqual(
            ["group:4815", "user"].sort(),
          );
        }),
      ),
  );

  it.effect(
    "fails the sync on a group list shorter than its Total-Results, and keeps the group and its staged pass",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          const changed = firstItem(harness, "group");
          harness.api
            .library({ type: "group", id: GROUP_ID })
            .updateItem(changed.key, { title: "A staged group title" });
          yield* harness.download();
          const staging = () =>
            harness.replica.db.all(
              sql`select libraryType, remoteID, state, targetVersion from replicaSyncLibraries
                order by libraryType, remoteID`,
            );
          const staged = staging();
          expect(staged).toContainEqual(
            expect.objectContaining({
              libraryType: "group",
              remoteID: GROUP_ID,
              state: "downloading",
            }),
          );
          harness.api.inject({
            match: (request) => request.path === `${USER}/groups`,
            answer: {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Total-Results": "1",
              },
              body: "{}",
            },
          });

          const error = yield* Effect.flip(harness.download());

          expect(error).toMatchObject({
            _tag: "WebApiProtocolError",
            path: `${USER}/groups`,
            reason: "truncated",
          });
          expect(staging()).toEqual(staged);
          expect(Object.keys(readerView(harness.replica.db))).toContain(
            `group:${GROUP_ID}`,
          );
          harness.apply();
          expect(titleIn(harness, `group:${GROUP_ID}`, changed.key)).toBe(
            "A staged group title",
          );
        }),
      ),
  );

  it.effect(
    "fails the sync with a body error on a group list whose key is not a group ID, and keeps the group",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          harness.api.inject({
            match: (request) => request.path === `${USER}/groups`,
            answer: {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Total-Results": "1",
              },
              body: JSON.stringify({ abc: 5 }),
            },
          });

          const exit = yield* Effect.exit(harness.download());

          expect(exit).toMatchObject({
            _tag: "Failure",
            cause: {
              reasons: [
                {
                  _tag: "Fail",
                  error: {
                    _tag: "WebApiProtocolError",
                    path: `${USER}/groups`,
                    reason: "body",
                  },
                },
              ],
            },
          });
          expect(Object.keys(readerView(harness.replica.db))).toContain(
            `group:${GROUP_ID}`,
          );
        }),
      ),
  );

  it.effect("removes a group library that the key no longer reads", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        yield* syncAndApply(harness);
        const libraryID = Number(
          harness.replica.db.get<{ libraryID: number }>(
            sql`select libraryID from groups where groupID = ${GROUP_ID}`,
          )!.libraryID,
        );
        harness.api.leaveGroup(GROUP_ID);

        const { report, applied } = yield* syncAndApply(harness);

        expect(report.libraries).toContainEqual({
          library: { type: "group", id: GROUP_ID },
          outcome: "removed",
        });
        expect(
          applied.find((library) => library.outcome === "removed")?.removed,
        ).toBeGreaterThan(0);
        expect(Object.keys(readerView(harness.replica.db))).toEqual(["user"]);
        for (const table of ["items", "collections"] as const) {
          expect(
            harness.replica.db.all(
              sql`select 1 from ${sql.identifier(table)} where libraryID = ${libraryID}`,
            ),
          ).toEqual([]);
        }
        expect(replicaViolations(harness.replica.db)).toEqual([]);
        expect(
          harness.replica.db.all(
            sql`select value from itemDataValues where valueID not in (select valueID from itemData)`,
          ),
        ).toEqual([]);
      }),
    ),
  );

  it.effect(
    "removes the personal library's items, collections, tags and read times when the key of the same account reads only groups, and downloads them again in full when it reads the personal library again",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const setting = `lastRead_g${GROUP_ID}_PDF2GRUP`;
          yield* syncAndApply(harness);
          harness.api.user.putSetting(setting, 1700000100);
          yield* syncAndApply(harness);
          const lastRead = () =>
            harness.replica.db.get<{ lastRead: number | null }>(
              sql`select a.lastRead from itemAttachments a join items i using (itemID)
                join groups g using (libraryID) where g.groupID = ${GROUP_ID} and i.key = 'PDF2GRUP'`,
            )?.lastRead ?? null;
          expect(lastRead()).toBe(1700000100);
          const full = readerView(harness.replica.db) as Record<
            string,
            { items: unknown[]; collections: unknown[]; tags: unknown[] }
          >;
          expect(full.user!.items.length).toBeGreaterThan(0);
          expect(full.user!.tags.length).toBeGreaterThan(0);
          const groupItems = itemsIn(harness, `group:${GROUP_ID}`);
          harness.api.addKey(harness.key, {
            groups: { all: { library: true, write: false } },
          });

          const { report, applied } = yield* syncAndApply(harness);

          expect(report.libraries).toContainEqual({
            library: { type: "user", id: PARITY_USER.userID },
            outcome: "removed",
          });
          expect(
            applied.find((library) => library.library.type === "user"),
          ).toMatchObject({ outcome: "removed" });
          const view = readerView(harness.replica.db) as typeof full;
          expect(view.user).toMatchObject({
            items: [],
            collections: [],
            tags: [],
            notes: [],
          });
          expect(itemsIn(harness, `group:${GROUP_ID}`).length).toBe(
            groupItems.length,
          );
          expect(lastRead()).toBeNull();
          expect(
            readReplicaCommit(harness.replica.db).libraries.map(
              (library) => library.library.type,
            ),
          ).toEqual(["group"]);
          expect(replicaViolations(harness.replica.db)).toEqual([]);
          expect(
            harness.replica.db.all(
              sql`select value from itemDataValues where valueID not in (select valueID from itemData)`,
            ),
          ).toEqual([]);

          harness.api.addKey(harness.key, READ_ALL_ACCESS);
          yield* syncAndApply(harness);

          expect(data(readerView(harness.replica.db))).toEqual(data(full));
          expect(lastRead()).toBe(1700000100);
        }),
      ),
  );

  it.effect(
    "keeps the API key out of each log line, error text and request record",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const reversed = harness.key.split("").reverse().join("");
          const lines: string[] = [];
          const libraryLines: string[] = [];
          setLibraryLogSink((record) =>
            libraryLines.push(JSON.stringify(record)),
          );
          const capture = Logger.layer([
            Logger.map(Logger.formatJson, (line) => {
              lines.push(line);
            }),
          ]);
          const texts: string[] = [];
          const run = (effect: ReturnType<SyncHarness["download"]>) =>
            Effect.gen(function* () {
              const exit = yield* driven(Effect.exit(effect));
              texts.push(JSON.stringify(exit));
              if (Exit.isFailure(exit)) texts.push(Cause.pretty(exit.cause));
              else texts.push(JSON.stringify(exit.value));
            }).pipe(
              Effect.provide(capture),
              Effect.provideService(References.MinimumLogLevel, "Trace"),
            );

          harness.api.inject({
            match: (request) => request.path === `${USER}/settings`,
            answer: {
              status: 429,
              headers: { "Retry-After": "0", Backoff: "0" },
            },
          });
          harness.api.inject({
            match: (request) => request.path === `${GROUP}/collections`,
            times: 3,
            answer: { status: 500, body: "Internal error" },
          });
          yield* run(harness.download());
          yield* run(harness.download(reversed));
          const revoked = harness.key;
          harness.api.revokeKey(revoked);
          yield* run(harness.download(revoked));
          harness.api.addKey(revoked, { user: { library: true } });
          yield* Effect.promise(() => harness.server.close());
          yield* run(harness.download(revoked));
          setLibraryLogSink(undefined);

          expect(lines.length).toBeGreaterThan(0);
          expect(
            texts.some((text) => text.includes("WebApiNetworkError")),
          ).toBe(true);
          expect(texts.some((text) => text.includes("WebApiKeyInvalid"))).toBe(
            true,
          );
          const everything = [
            ...lines,
            ...libraryLines,
            ...texts,
            JSON.stringify(harness.api.requests),
          ].join("\n");
          expect(everything.includes(revoked)).toBe(false);
          expect(everything.includes(reversed)).toBe(false);
        }),
      ),
  );
});

const require = createRequire(import.meta.url);
const sqliteWasm = await loadSqliteWasm({
  wasm: readFileSync(require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm")),
  storage: "memory",
});
let wasmFiles = 0;
const openWasmReplica = (): ReplicaClient => {
  const database = sqliteWasm.open({
    file: `/sync-${++wasmFiles}.sqlite`,
  });
  return { db: database.db, close: () => database.close() };
};

describe("downloadReplica on the sqlite-wasm driver", () => {
  it.effect(
    "builds the replica and brings an incremental change to the readers",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness({ openReplica: openWasmReplica });
          yield* syncAndApply(harness);
          expect(data(readerView(harness.replica.db))).toEqual(
            data(readerView(harness.pair.replica.db)),
          );
          const item = firstItem(harness, "group");
          harness.api
            .library({ type: "group", id: GROUP_ID })
            .updateItem(item.key, {
              title: "Changed on the web",
            });
          yield* syncAndApply(harness);
          expect(titleIn(harness, `group:${GROUP_ID}`, item.key)).toBe(
            "Changed on the web",
          );
          expect(libraryVersions(harness.replica.db)[`group:${GROUP_ID}`]).toBe(
            harness.api.library({ type: "group", id: GROUP_ID }).version,
          );
        }),
      ),
  );
});

const isItemBatch = (request: FakeRequest) =>
  request.path === `${USER}/items` && request.query.itemKey !== undefined;

describe("downloadReplica at the edges of a pass", () => {
  it.effect("accepts any account on a replica that has none", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        const other = newApiKey();
        harness.api.addKey(
          other,
          { user: { library: true } },
          { userID: 99, username: "other" },
        );
        const report = yield* harness.download(other);
        expect(report.account).toEqual({ userID: 99, username: "other" });
        expect(report.libraries.map((library) => library.library)).toEqual([
          { type: "user", id: 99 },
        ]);
      }),
    ),
  );

  for (const [where, match] of [
    ["an object batch", isItemBatch],
    [
      "the deletion list",
      (request: FakeRequest) => request.path === `${USER}/deleted`,
    ],
  ] as const) {
    it.effect(
      `starts the pass again when ${where} shows a newer library version`,
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* syncHarness();
            yield* syncAndApply(harness);
            const item = firstItem(harness, "user");
            harness.api.user.updateItem(item.key, { title: "Before" });
            harness.api.inject({
              match,
              before: (api) =>
                api.user.updateItem(item.key, { title: "After" }),
            });
            harness.api.clearRequests();
            const { report } = yield* driven(syncAndApply(harness));
            expect(
              harness.api.requests.filter(
                (request) => request.path === `${USER}/settings`,
              ),
            ).toHaveLength(2);
            expect(report.libraries[0]).toMatchObject({
              outcome: "staged",
              version: harness.api.user.version,
            });
            expect(titleIn(harness, "user", item.key)).toBe("After");
          }),
        ),
    );
  }

  it.effect(
    "fails the library as changing after five passes, with growing waits between them",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const item = firstItem(harness, "user");
          harness.api.inject({
            match: (request) =>
              request.path === `${USER}/items` &&
              request.query.format === "versions",
            times: 5,
            before: (api) => api.user.updateItem(item.key, { title: "Busy" }),
          });
          const stamped = yield* stampedFetch();
          const signals = logSignals(stamped.mark);
          const fiber = yield* Effect.forkChild(
            signals.provide(harness.download(harness.key, stamped.fetch)),
            { startImmediately: true },
          );
          for (const [index, seconds] of [2, 4, 8, 16].entries()) {
            yield* signals.until("the pass starts again", index + 1);
            yield* stamped.waitsExactly(
              "the pass starts again",
              index + 1,
              seconds,
            );
          }
          const report = yield* Fiber.join(fiber);
          expect(report.libraries[0]).toMatchObject({
            outcome: "failed",
            error: { _tag: "WebApiProtocolError", reason: "libraryChanging" },
          });
        }),
      ),
  );

  it.effect(
    "compares the library in full when the deletion log starts after the stored version",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          const records = harness.pair.records.find(
            (record) => record.group === null,
          )!;
          const tops = records.items.filter(
            (item) =>
              !isParentKey(item.data.parentItem) &&
              item.data.itemType !== "note",
          );
          const [changed, gone, trashed] = [tops[0]!, tops[1]!, tops[2]!];
          const committed = String(libraryVersions(harness.replica.db).user);
          harness.api.user.updateItem(changed.key, { title: "Reconciled" });
          harness.api.user.deleteItem(gone.key);
          harness.api.user.trashItem(trashed.key);
          expireDeletionLog(harness);
          harness.api.clearRequests();

          const { report } = yield* syncAndApply(harness);

          expect(report.libraries[0]).toMatchObject({ outcome: "staged" });
          expect(
            harness.api.requests
              .filter(
                (request) =>
                  request.path.startsWith(`${USER}/`) &&
                  request.path !== `${USER}/groups` &&
                  request.query.format === "versions",
              )
              .map((request) => request.query.since),
          ).toEqual([
            ...Array<string>(5).fill(committed),
            ...Array<string>(5).fill("0"),
          ]);
          expect(
            harness.api.requests.some(
              (request) =>
                request.path === `${USER}/deleted` && request.status === 409,
            ),
          ).toBe(true);
          expect(
            fetchedKeys(harness.api.requests.filter(isItemBatch)).sort(),
          ).toEqual([changed.key, trashed.key].sort());
          expect(
            harness.replica.db.all(
              sql`select i.key from deletedItems d join items i using (itemID) where i.libraryID = 1 and i.key = ${trashed.key}`,
            ),
          ).toEqual([{ key: trashed.key }]);
          expect(titleIn(harness, "user", changed.key)).toBe("Reconciled");
          expect(
            harness.replica.db.all(
              sql`select key from items where libraryID = 1 and key = ${gone.key}`,
            ),
          ).toEqual([]);
          expect(libraryVersions(harness.replica.db).user).toBe(
            harness.api.user.version,
          );
        }),
      ),
  );

  it.effect(
    "fails the library when an answer holds fewer objects than Total-Results and no new one",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          harness.api.inject({ match: isItemBatch, truncate: 0 });
          const report = yield* harness.download();
          expect(report.libraries[0]).toMatchObject({
            outcome: "failed",
            error: { _tag: "WebApiProtocolError", reason: "truncated" },
          });
        }),
      ),
  );

  it.effect(
    "applies changed group metadata of an unchanged group library",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          yield* syncAndApply(harness);
          const group = harness.api.library({ type: "group", id: GROUP_ID });
          group.group = {
            ...group.group!,
            version: group.group!.version + 1,
            data: {
              ...group.group!.data,
              version: group.group!.version + 1,
              name: "Renamed group",
            },
          };
          harness.api.clearRequests();

          const { report } = yield* syncAndApply(harness);

          expect(
            harness.api.requests.find(
              (request) => request.path === `${GROUP}/settings`,
            ),
          ).toMatchObject({ status: 304 });
          expect(report.libraries[1]).toMatchObject({
            outcome: "staged",
            fetched: 0,
          });
          const view = readerView(harness.replica.db) as Record<
            string,
            { library: { name: string } }
          >;
          expect(view[`group:${GROUP_ID}`]!.library.name).toBe("Renamed group");
        }),
      ),
  );

  it.effect(
    "leaves a group that fails in the middle of a first sync out of the published file, and downloads it as a new library in the next sync",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          harness.api.inject({
            match: (request) =>
              request.path === `${GROUP}/items` &&
              request.query["itemKey"] !== undefined,
            answer: {
              status: 200,
              body: "{}",
              headers: { "Content-Type": "application/json" },
            },
          });
          const report = yield* harness.download();
          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "staged",
            "failed",
          ]);
          expect(
            harness.replica.db.all(sql`select groupID from groups`),
          ).toEqual([{ groupID: GROUP_ID }]);
          harness.apply();
          expect(Object.keys(readerView(harness.replica.db))).toEqual(["user"]);
          expect(harness.replica.db.all(sql`select * from groups`)).toEqual([]);
          expect(
            harness.replica.db.all(
              sql`select 1 from items where libraryID != 1 union all select 1 from collections where libraryID != 1`,
            ),
          ).toEqual([]);

          const { report: next } = yield* syncAndApply(harness);
          expect(next.libraries).toContainEqual(
            expect.objectContaining({
              library: { type: "group", id: GROUP_ID },
              outcome: "staged",
            }),
          );
          expect(Object.keys(readerView(harness.replica.db)).sort()).toEqual(
            ["group:4815", "user"].sort(),
          );
          expect(itemsIn(harness, `group:${GROUP_ID}`).length).toBeGreaterThan(
            0,
          );
        }),
      ),
  );

  it.effect("fails only the group library whose record cannot be read", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        harness.api.inject({
          match: (request) => request.path === GROUP,
          answer: {
            status: 200,
            body: "{}",
            headers: { "Content-Type": "application/json" },
          },
        });
        const report = yield* harness.download();
        expect(report.libraries.map((library) => library.outcome)).toEqual([
          "staged",
          "failed",
        ]);
        expect(report.libraries[1]).toMatchObject({
          error: { _tag: "WebApiProtocolError", reason: "body" },
        });
      }),
    ),
  );

  it.effect(
    "runs a request again after a 5xx answer and after a network error",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          harness.api.inject({
            match: (request) => request.path === `${USER}/settings`,
            answer: { status: 502, body: "Bad gateway" },
          });
          let dropped = 0;
          const report = yield* driven(
            harness.download(harness.key, (url, init) =>
              url.href.includes("/collections") && dropped++ === 0
                ? Promise.reject(new TypeError("fetch failed"))
                : globalThis.fetch(url, init),
            ),
          );
          expect(report.libraries.map((library) => library.outcome)).toEqual([
            "staged",
            "staged",
          ]);
          expect(
            harness.api.requests
              .filter((request) => request.path === `${USER}/settings`)
              .map((request) => request.status),
          ).toEqual([502, 200]);
          expect(dropped).toBeGreaterThan(1);
        }),
      ),
  );

  it.effect(
    "refuses a key that no header can carry before any request, and names none of it",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const malformed = "invented0key\nwith0newline";
          const exit = yield* Effect.exit(harness.download(malformed));
          expect(exit).toMatchObject({
            _tag: "Failure",
            cause: {
              reasons: [{ error: { _tag: "WebApiKeyInvalid" } }],
            },
          });
          expect(
            Cause.pretty((exit as Exit.Failure<unknown, unknown>).cause),
          ).not.toContain("invented0key");
          expect(harness.api.requests).toEqual([]);
        }),
      ),
  );

  it.effect("names no text of a failed request that carried the key", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        const exit = yield* Effect.exit(
          driven(
            harness.download(harness.key, () =>
              Promise.reject(
                new TypeError(`Invalid header value: ${harness.key}`),
              ),
            ),
          ),
        );
        expect(exit._tag).toBe("Failure");
        const text = Cause.pretty(
          (exit as Exit.Failure<unknown, unknown>).cause,
        );
        expect(text).toContain("WebApiNetworkError");
        expect(text).toContain("TypeError");
        expect(text).not.toContain(harness.key);
      }),
    ),
  );

  it.effect(
    "refuses a redirect to another address, so the key never leaves the Zotero address",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const received: IncomingHttpHeaders[] = [];
          const other = createServer((incoming, outgoing) => {
            received.push(incoming.headers);
            outgoing.writeHead(403).end();
          });
          yield* Effect.acquireRelease(
            Effect.promise(
              () =>
                new Promise<void>((resolve) =>
                  other.listen(0, "127.0.0.1", resolve),
                ),
            ),
            () =>
              Effect.promise(
                () =>
                  new Promise<void>((resolve) => other.close(() => resolve())),
              ),
          );
          const { port } = other.address() as AddressInfo;
          harness.api.inject({
            match: (request) => request.path === "/keys/current",
            times: 3,
            answer: {
              status: 302,
              headers: { Location: `http://127.0.0.1:${port}/keys/current` },
            },
          });

          const error = yield* Effect.flip(driven(harness.download()));

          expect(error).toMatchObject({
            _tag: "WebApiNetworkError",
            path: "/keys/current",
          });
          expect(
            harness.api.requests.filter(
              (request) => request.path === "/keys/current",
            ),
          ).toHaveLength(3);
          expect(received).toEqual([]);
        }),
      ),
  );

  it.effect("fails a library after three failed attempts of one request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        harness.api.inject({
          match: (request) => request.path === `${USER}/settings`,
          times: 3,
          answer: { status: 500 },
        });
        const report = yield* driven(harness.download());
        expect(report.libraries[0]).toMatchObject({
          outcome: "failed",
          error: { _tag: "WebApiProtocolError", reason: "status", status: 500 },
        });
      }),
    ),
  );

  it.effect(
    "lists parent items, then notes, then attachments, then annotations, so each parent arrives first",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const before = new Set(harness.api.user.items.keys());
          for (let index = 0; index < 60; index++) {
            const parent = `Z${String(index).padStart(7, "0")}`;
            const attachment = `M${String(index).padStart(7, "0")}`;
            harness.api.user.putItem({
              key: `A${String(index).padStart(7, "0")}`,
              ...FIXED_DATES,
              itemType: "annotation",
              parentItem: attachment,
              annotationType: "highlight",
              annotationText: `Text ${index}`,
              annotationColor: "#ffd400",
              annotationSortIndex: "00000|000000|00000",
              annotationPosition: '{"pageIndex":0,"rects":[[0,0,1,1]]}',
            });
            harness.api.user.putItem({
              key: attachment,
              ...FIXED_DATES,
              itemType: "attachment",
              parentItem: parent,
              linkMode: "imported_file",
              contentType: "application/pdf",
              filename: `file-${index}.pdf`,
            });
            harness.api.user.putItem({
              key: `B${String(index).padStart(7, "0")}`,
              ...FIXED_DATES,
              itemType: "note",
              parentItem: parent,
              note: `<p>Note ${index}</p>`,
            });
            harness.api.user.putItem({
              key: parent,
              ...FIXED_DATES,
              itemType: "book",
              title: `Book ${index}`,
            });
          }
          yield* harness.download();
          const listed = new Set<string>();
          const late: string[] = [];
          for (const request of harness.api.requests.filter(isItemBatch)) {
            const keys = fetchedKeys([request]);
            for (const key of keys) {
              const parent = harness.api.user.items.get(key)?.data.parentItem;
              if (
                !before.has(key) &&
                isParentKey(parent) &&
                !listed.has(parent) &&
                !keys.includes(parent)
              )
                late.push(key);
            }
            for (const key of keys) listed.add(key);
          }
          expect(late).toEqual([]);
          expect(listed.size).toBe(harness.api.user.items.size);
        }),
      ),
  );

  it.effect(
    "applies a library larger than one wave, with children before parents, as one apply",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          for (let index = 0; index < 80; index++) {
            const parent = `Z${String(index).padStart(7, "0")}`;
            const attachment = `M${String(index).padStart(7, "0")}`;
            harness.api.user.putCollection({
              key: `Y${String(index).padStart(7, "0")}`,
              name: `Child collection ${index}`,
              parentCollection: `X${String(index).padStart(7, "0")}`,
            });
            harness.api.user.putCollection({
              key: `X${String(index).padStart(7, "0")}`,
              name: `Parent collection ${index}`,
              parentCollection: false,
            });
            harness.api.user.putItem({
              key: `A${String(index).padStart(7, "0")}`,
              ...FIXED_DATES,
              itemType: "annotation",
              parentItem: attachment,
              annotationType: "highlight",
              annotationText: `Text ${index}`,
              annotationColor: "#ffd400",
              annotationSortIndex: "00000|000000|00000",
              annotationPosition: '{"pageIndex":0,"rects":[[0,0,1,1]]}',
            });
            harness.api.user.putItem({
              key: attachment,
              ...FIXED_DATES,
              itemType: "attachment",
              parentItem: parent,
              linkMode: "imported_file",
              contentType: "application/pdf",
              filename: `file-${index}.pdf`,
            });
            harness.api.user.putItem({
              key: parent,
              ...FIXED_DATES,
              itemType: "book",
              title: `Book ${index}`,
              collections: [`Y${String(index).padStart(7, "0")}`],
            });
          }
          yield* harness.download();
          const paged = harness.apply();
          expect(
            paged.flatMap((library) => [
              ...library.pending,
              ...library.skipped,
            ]),
          ).toEqual([]);
          const reference = yield* syncHarness();
          reference.api.user.version = 0;
          for (const [key, stored] of harness.api.user.items)
            reference.api.user.items.set(key, stored);
          for (const [key, stored] of harness.api.user.collections)
            reference.api.user.collections.set(key, stored);
          reference.api.user.version = harness.api.user.version;
          yield* syncAndApply(reference);
          expect(data(readerView(harness.replica.db))).toEqual(
            data(readerView(reference.replica.db)),
          );
          expect(
            harness.replica.db.all(
              sql`select count(*) as n from replicaPending`,
            ),
          ).toEqual([{ n: 0 }]);
          expect(
            Number(
              harness.replica.db.get<{ n: number }>(
                sql`select count(*) as n from itemAnnotations a join items i using (itemID) where i.key like 'A0%' and i.libraryID = 1`,
              )!.n,
            ),
          ).toBe(80);
        }),
      ),
  );
});

describe("a first sync that stops and resumes", () => {
  const BULK = { books: 450, notes: 150 };
  const bulkLibrary = (harness: SyncHarness) => {
    for (let index = 0; index < BULK.books; index++)
      harness.api.user.putItem({
        key: `STOP${String(index).padStart(4, "0")}`,
        ...FIXED_DATES,
        itemType: "book",
        title: `Stopped book ${index}`,
        creators: [
          {
            creatorType: "author",
            firstName: "Ada",
            lastName: `Reader${index % 30}`,
          },
        ],
        tags: [{ tag: `topic${index % 12}` }],
      });
    for (let index = 0; index < BULK.notes; index++)
      harness.api.user.putItem({
        key: `SNOT${String(index).padStart(4, "0")}`,
        ...FIXED_DATES,
        itemType: "note",
        note: `<p>Note ${index}</p>`,
        parentItem: `STOP${String(index * 3).padStart(4, "0")}`,
      });
  };
  const stopAfter = (harness: SyncHarness, events: number) => {
    let left = events;
    return Effect.exit(
      downloadTo(harness.replica.db, {
        apiKey: Redacted.make(harness.key),
        baseUrl: harness.server.url,
        onProgress: () => {
          if (--left === 0) throw new Error("the app stops");
        },
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    );
  };
  const resume = (harness: SyncHarness) =>
    Effect.gen(function* () {
      if (closeState(harness.replica.db) !== "started")
        yield* harness.download();
      harness.apply();
    });
  const freshView = (harness: SyncHarness) =>
    Effect.gen(function* () {
      const fresh = openNodeReplica();
      try {
        createReplica(fresh.db);
        yield* downloadTo(fresh.db, {
          apiKey: Redacted.make(harness.key),
          baseUrl: harness.server.url,
        }).pipe(Effect.provide(FetchHttpClient.layer));
        applyDownloaded(fresh.db);
        return data(readerView(fresh.db));
      } finally {
        fresh.close();
      }
    });
  const recordedReplica = (ran: string[]) => () => {
    const replica = openNodeReplica();
    const prepare = replica.sqlite.prepare.bind(replica.sqlite);
    replica.sqlite.prepare = (source: string) => {
      const statement = prepare(source);
      for (const method of ["all", "get", "run", "iterate"] as const) {
        const call = statement[method].bind(statement) as (
          ...args: unknown[]
        ) => never;
        statement[method] = ((...args: unknown[]) => {
          ran.push(source);
          return call(...args);
        }) as never;
      }
      return statement;
    };
    return replica;
  };
  const absentChecks = (ran: readonly string[]) =>
    ran.filter((source) => source.includes("as local where not exists")).length;
  const leftovers = (db: ReplicaClient["db"]) =>
    db.get(
      sql`select
        (select count(*) from itemDataValues where valueID not in (select valueID from itemData)) as values_,
        (select count(*) from creators where creatorID not in (select creatorID from itemCreators)) as creators,
        (select count(*) from sqlite_schema where name like 'replicaBuild%') as buildTables`,
    );

  it.effect(
    "removes the personal library of a stopped first sync when the resumed sync has a key that reads only groups",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          bulkLibrary(harness);
          const stopped = yield* Effect.exit(
            downloadTo(harness.replica.db, {
              apiKey: Redacted.make(harness.key),
              baseUrl: harness.server.url,
              onProgress: (event) => {
                if (event.library.type === "group")
                  throw new Error("the app stops");
              },
            }).pipe(Effect.provide(FetchHttpClient.layer)),
          );
          expect(Exit.isFailure(stopped)).toBe(true);
          expect(
            harness.replica.db.get(
              sql`select count(*) as n from items where libraryID = 1`,
            ),
          ).not.toEqual({ n: 0 });
          harness.api.addKey(harness.key, {
            groups: { all: { library: true, write: false } },
          });
          yield* harness.download();
          harness.apply();
          expect(isBuilding(harness.replica.db)).toBe(false);
          expect(
            harness.replica.db.all(
              sql`select 1 from items where libraryID = 1 union all select 1 from collections where libraryID = 1`,
            ),
          ).toEqual([]);
          expect(
            readReplicaCommit(harness.replica.db).libraries.map(
              ({ library }) => library,
            ),
          ).toEqual([{ type: "group", id: GROUP_ID }]);
        }),
      ),
  );

  it.effect(
    "keeps the rows of a started close when a group's access ends, and removes the group in the later sync of the same run",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const report = yield* harness.download();
          expect(
            runClose(harness.replica.db, {
              built: report.built,
              listed: report.listed,
              commits: 1,
            }),
          ).toBeNull();
          expect(closeState(harness.replica.db)).toBe("started");
          harness.api.leaveGroup(GROUP_ID);
          const applied = runClose(harness.replica.db, { listed: null });
          expect(applied).not.toContainEqual(
            expect.objectContaining({ outcome: "removed" }),
          );
          expect(closeState(harness.replica.db)).toBe("closed");
          expect(
            harness.replica.db.all(sql`select groupID from groups`),
          ).toEqual([{ groupID: GROUP_ID }]);
          const { applied: later } = yield* syncAndApply(harness);
          expect(later).toContainEqual(
            expect.objectContaining({
              library: { type: "group", id: GROUP_ID },
              outcome: "removed",
            }),
          );
          expect(closeState(harness.replica.db)).toBe("none");
          expect(Object.keys(readerView(harness.replica.db))).toEqual(["user"]);
          expect(harness.replica.db.all(sql`select * from groups`)).toEqual([]);
          expect(
            replicaViolations(harness.replica.db, { complete: true }),
          ).toEqual([]);
        }),
      ),
  );

  it.effect(
    "reaches parity after a stop at each wave of the download and at each commit of the close, and serves no stopped file",
    () =>
      Effect.gen(function* () {
        const counted = yield* Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* syncHarness();
            bulkLibrary(harness);
            yield* harness.download();
            return harness.progress.length;
          }),
        );
        expect(counted).toBeGreaterThan(4);
        for (let events = 1; events <= counted; events++)
          yield* Effect.scoped(
            Effect.gen(function* () {
              const harness = yield* syncHarness();
              bulkLibrary(harness);
              const after = yield* stopAfter(harness, events);
              expect(Exit.isFailure(after)).toBe(true);
              expect(isBuilding(harness.replica.db)).toBe(true);
              yield* resume(harness);
              expect(isBuilding(harness.replica.db)).toBe(false);
              const expectResult = expect(data(readerView(harness.replica.db)));
              const freshViewResult = yield* freshView(harness);
              expectResult.toEqual(freshViewResult);
            }),
          );
        for (let commits = 1; ; commits++) {
          const stopped = yield* Effect.scoped(
            Effect.gen(function* () {
              const harness = yield* syncHarness();
              bulkLibrary(harness);
              const report = yield* harness.download();
              if (
                runClose(harness.replica.db, {
                  built: report.built,
                  listed: report.listed,
                  commits,
                }) !== null
              )
                return false;
              expect(isBuilding(harness.replica.db)).toBe(true);
              yield* resume(harness);
              expect(isBuilding(harness.replica.db)).toBe(false);
              const expectResult = expect(data(readerView(harness.replica.db)));
              const freshViewResult = yield* freshView(harness);
              expectResult.toEqual(freshViewResult);
              return true;
            }),
          );
          if (!stopped) {
            expect(commits).toBeGreaterThan(2);
            break;
          }
        }
      }),
    120_000,
  );

  it.effect(
    "checks for keys absent from the server only in a pass that starts with rows of its library",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const first: string[] = [];
          const fresh = yield* syncHarness({
            openReplica: recordedReplica(first),
          });
          bulkLibrary(fresh);
          yield* fresh.download();
          fresh.apply();
          expect(absentChecks(first)).toBe(0);
          expect(isBuilding(fresh.replica.db)).toBe(false);

          const resumed: string[] = [];
          const harness = yield* syncHarness({
            openReplica: recordedReplica(resumed),
          });
          bulkLibrary(harness);
          const stopped = yield* Effect.exit(
            downloadTo(harness.replica.db, {
              apiKey: Redacted.make(harness.key),
              baseUrl: harness.server.url,
              onProgress: (event) => {
                if (event.phase === "items" && event.done >= 200)
                  throw new Error("the app stops");
              },
            }).pipe(Effect.provide(FetchHttpClient.layer)),
          );
          expect(Exit.isFailure(stopped)).toBe(true);
          expect(absentChecks(resumed)).toBe(0);
          yield* harness.download();
          harness.apply();
          expect(absentChecks(resumed)).toBeGreaterThan(0);
        }),
      ),
  );

  it.effect(
    "removes the keys that the server deleted while a build pass ran, when the pass starts again with rows of its library",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          bulkLibrary(harness);
          const { db } = harness.replica;
          const written = () =>
            db
              .all<{ key: string }>(
                sql`select key from items where libraryID = 1 and key like 'STOP%'`,
              )
              .map((row) => row.key)
              .filter((key) => Number(key.slice(4)) % 3 !== 0);
          let removed: string | undefined;
          harness.api.inject({
            match: (request) => isItemBatch(request) && written().length > 0,
            before: (api) => {
              removed = written()[0]!;
              api.user.deleteItem(removed);
            },
          });
          harness.api.clearRequests();
          yield* driven(harness.download());
          harness.apply();
          expect(removed).toBeDefined();
          expect(
            harness.api.requests.filter(
              (request) => request.path === `${USER}/settings`,
            ),
          ).toHaveLength(2);
          expect(
            db.all(
              sql`select key from items where key = ${removed!}
                union all select key from replicaPending where key = ${removed!}
                union all select key from replicaSkipped where key = ${removed!}`,
            ),
          ).toEqual([]);
          const expectResult = expect(data(readerView(db)));
          const freshViewResult = yield* freshView(harness);
          expectResult.toEqual(freshViewResult);
        }),
      ),
  );

  it.effect(
    "reaches parity when the server edits, moves and deletes written records between a stop and the resume",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          bulkLibrary(harness);
          let events = 0;
          const stopped = yield* Effect.exit(
            downloadTo(harness.replica.db, {
              apiKey: Redacted.make(harness.key),
              baseUrl: harness.server.url,
              onProgress: (event) => {
                events++;
                if (event.phase === "items" && event.done >= 500)
                  throw new Error("the app stops");
              },
            }).pipe(Effect.provide(FetchHttpClient.layer)),
          );
          expect(Exit.isFailure(stopped)).toBe(true);
          const { db } = harness.replica;
          const written = new Set(
            db
              .all<{ key: string }>(
                sql`select key from items where libraryID = 1`,
              )
              .map((row) => row.key),
          );
          const user = harness.api.user;
          const collections = [...user.collections.keys()];
          const parents = [...written].filter((key) =>
            [...written].some(
              (child) => user.items.get(child)?.data.parentItem === key,
            ),
          );
          const edited = [...written].find(
            (key) =>
              !isParentKey(user.items.get(key)!.data.parentItem) &&
              !parents.includes(key),
          )!;
          const child = [...written].find(
            (key) =>
              user.items.get(key)?.data.itemType === "note" &&
              isParentKey(user.items.get(key)?.data.parentItem),
          )!;
          const removed = parents.find(
            (key) => key !== user.items.get(child)!.data.parentItem,
          )!;
          const target = [...written].find(
            (key) =>
              key !== edited &&
              key !== removed &&
              !isParentKey(user.items.get(key)!.data.parentItem) &&
              user.items.get(key)!.data.itemType === "book",
          )!;
          user.updateItem(edited, {
            title: "Edited between the stop and the resume",
            creators: [
              { creatorType: "editor", firstName: "Eve", lastName: "Changed" },
            ],
            tags: [{ tag: "edited" }],
            collections: collections.slice(-1),
          });
          user.updateItem(child, { parentItem: target });
          const children = [...user.items.values()]
            .filter((item) => item.data.parentItem === removed)
            .map((item) => item.data.key);
          for (const key of children) user.deleteItem(key);
          user.deleteItem(removed);
          const deletedCollection = collections[0]!;
          user.deleteCollection(deletedCollection);

          yield* harness.download();
          harness.apply();
          const expectResult = expect(data(readerView(db)));
          const freshViewResult = yield* freshView(harness);
          expectResult.toEqual(freshViewResult);
          expect(leftovers(db)).toEqual({
            values_: 0,
            creators: 0,
            buildTables: 0,
          });
          const gone = [removed, ...children];
          expect(
            db.all(
              sql`select key from items where key in (select value from json_each(${JSON.stringify(gone)}))
                union all select key from replicaPending where key in (select value from json_each(${JSON.stringify(gone)}))
                union all select key from replicaSkipped where key in (select value from json_each(${JSON.stringify(gone)}))
                union all select key from collections where key = ${deletedCollection}`,
            ),
          ).toEqual([]);
          expect(events).toBeGreaterThan(0);
        }),
      ),
    60_000,
  );
});

describe("the file of an attachment", () => {
  const MD5 = Schema.decodeSync(Md5)("0123456789abcdef0123456789abcdef");
  const NEXT_MD5 = Schema.decodeSync(Md5)("fedcba9876543210fedcba9876543210");
  const fileIn = (
    harness: SyncHarness,
    library: "user" | number,
    key: string,
  ) => {
    const { db } = harness.replica;
    const libraryID =
      library === "user"
        ? 1
        : getLibraries(db).find(({ groupID }) => groupID === library)
            ?.libraryID;
    return libraryID === undefined
      ? undefined
      : getAttachmentFile(db, libraryID, key);
  };

  for (const [name, library, key] of [
    ["the personal library", "user", "PDF2LIVE"],
    ["a group library", GROUP_ID, "PDF2GRUP"],
  ] as const)
    it.effect(
      `keeps the md5, mtime and stored size of an attachment in ${name} after a full sync, and replaces them after an incremental sync that changes only the file`,
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* syncHarness();
            const fake = harness.api.library(
              library === "user"
                ? { type: "user", id: PARITY_USER.userID }
                : { type: "group", id: library },
            );
            fake.updateItem(
              key,
              { md5: MD5, mtime: 1700000000000 },
              { file: { size: 123456 } },
            );
            yield* syncAndApply(harness);
            expect(fileIn(harness, library, key)).toEqual({
              md5: MD5,
              mtime: 1700000000000,
              size: 123456,
            });

            fake.updateItem(
              key,
              { md5: NEXT_MD5, mtime: 1700000009000 },
              { file: { size: 654321 } },
            );
            expect(isBuilding(harness.replica.db)).toBe(false);
            yield* syncAndApply(harness);
            expect(fileIn(harness, library, key)).toEqual({
              md5: NEXT_MD5,
              mtime: 1700000009000,
              size: 654321,
            });

            fake.updateItem(key, {}, { file: null });
            yield* syncAndApply(harness);
            expect(fileIn(harness, library, key)).toEqual({
              md5: NEXT_MD5,
              mtime: 1700000009000,
              size: null,
            });
          }),
        ),
    );

  it.effect(
    "names no file of a linked file, a link or an imported attachment with no file, and no size of a file with no enclosure",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const { user } = harness.api;
          user.updateItem("PDF2CHLD", { md5: null, mtime: null });
          user.updateItem("PDF2SOLO", { md5: MD5, mtime: 1700000000000 });
          yield* syncAndApply(harness);
          expect(
            Object.fromEntries(
              ["PDF2LINK", "URL2LIVE", "PDF2CHLD", "PDF2SOLO"].map((key) => [
                key,
                fileIn(harness, "user", key),
              ]),
            ),
          ).toEqual({
            PDF2LINK: null,
            URL2LIVE: null,
            PDF2CHLD: null,
            PDF2SOLO: { md5: MD5, mtime: 1700000000000, size: null },
          });
        }),
      ),
  );

  it.effect("keeps an md5 in upper case as its lower case", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* syncHarness();
        harness.api.user.updateItem(
          "PDF2LIVE",
          { md5: MD5.toUpperCase(), mtime: 1700000000000 },
          { file: { size: 123456 } },
        );
        yield* syncAndApply(harness);
        expect(fileIn(harness, "user", "PDF2LIVE")).toEqual({
          md5: MD5,
          mtime: 1700000000000,
          size: 123456,
        });
      }),
    ),
  );

  const THREE = ["PDF2LIVE", "PDF2SOLO", "PDF2CHLD"] as const;
  const GOOD = {
    PDF2LIVE: { md5: MD5, mtime: 1700000000000, size: 1000 },
    PDF2SOLO: { md5: NEXT_MD5, mtime: 1700000002000, size: 2000 },
    PDF2CHLD: { md5: MD5, mtime: 1700000003000, size: 3000 },
  };
  for (const [name, change, size, member] of [
    ["an md5 of 31 digits", { md5: MD5.slice(1) }, undefined, "md5"],
    ["an empty md5", { md5: "" }, undefined, "md5"],
    ["an md5 that is not hex", { md5: "g".repeat(32) }, undefined, "md5"],
    ["an md5 that is a number", { md5: 123 }, undefined, "md5"],
    ["a negative mtime", { mtime: -1 }, undefined, "mtime"],
    ["an mtime with a fraction", { mtime: 1.5 }, undefined, "mtime"],
    ["an mtime in a string", { mtime: "1700000002000" }, undefined, "mtime"],
    ["a negative length", {}, -1, "length"],
    ["a length with a fraction", {}, 1.5, "length"],
    ["a length in a string", {}, "2000", "length"],
  ] as const)
    it.effect(
      `syncs a library whose middle attachment of three has ${name}, keeps that attachment without the fact, and gains it when the server sends a good value`,
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const logs: LibraryLogRecord[] = [];
            setLibraryLogSink((record) => logs.push(record));
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => setLibraryLogSink(undefined)),
            );
            const harness = yield* syncHarness();
            const { user } = harness.api;
            for (const key of THREE) {
              const { size: good, ...facts } = GOOD[key];
              const odd = key === "PDF2SOLO";
              user.updateItem(
                key,
                { ...facts, ...(odd ? change : {}) },
                {
                  file: {
                    size: (odd && size !== undefined ? size : good) as number,
                  },
                },
              );
            }
            const { report } = yield* syncAndApply(harness);
            expect(
              report.libraries.map(({ outcome }) => outcome),
            ).not.toContain("failed");
            const files = () =>
              Object.fromEntries(
                THREE.map((key) => [key, fileIn(harness, "user", key)]),
              );
            expect(files()).toEqual({
              ...GOOD,
              PDF2SOLO:
                member === "length" ? { ...GOOD.PDF2SOLO, size: null } : null,
            });
            expect(
              logs
                .filter(({ properties }) => properties.dropped !== undefined)
                .map(({ level, properties }) => ({
                  level,
                  dropped: properties.dropped,
                  keys: properties.keys,
                })),
            ).toEqual([{ level: "warn", dropped: 1, keys: ["PDF2SOLO"] }]);

            const { size: good, ...facts } = GOOD.PDF2SOLO;
            user.updateItem("PDF2SOLO", facts, { file: { size: good } });
            yield* syncAndApply(harness);
            expect(files()).toEqual(GOOD);
          }),
        ),
    );

  it.effect(
    "keeps no size of a deleted attachment, nor of a later version with no enclosure",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          const { user } = harness.api;
          user.updateItem(
            "PDF2LIVE",
            { md5: MD5, mtime: 1700000000000 },
            { file: { size: 1000 } },
          );
          user.updateItem(
            "PDF2SOLO",
            { md5: MD5, mtime: 1700000000000 },
            { file: { size: 2000 } },
          );
          yield* syncAndApply(harness);
          expect(fileIn(harness, "user", "PDF2SOLO")?.size).toBe(2000);

          user.deleteItem("PDF2SOLO");
          user.updateItem("PDF2LIVE", {}, { file: null });
          yield* syncAndApply(harness);
          expect(fileIn(harness, "user", "PDF2SOLO")).toBeNull();
          expect(fileIn(harness, "user", "PDF2LIVE")).toEqual({
            md5: MD5,
            mtime: 1700000000000,
            size: null,
          });
          expect(
            harness.replica.db.get<{ n: number }>(
              sql`select count(*) as n from replicaFileSizes`,
            )!.n,
          ).toBe(0);
        }),
      ),
  );

  it.effect(
    "keeps the file of each attachment of a workload account as the Web API answers it",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* syncHarness();
          generateAccount(harness.api, PROFILES.small.account(0.2), 11);
          yield* syncAndApply(harness);
          const expected = (stored: {
            data: WebApiItemData;
            file?: FakeStoredFile;
          }) =>
            stored.data.deleted === 1 ||
            stored.data.deleted === true ||
            typeof stored.data.md5 !== "string" ||
            typeof stored.data.mtime !== "number"
              ? null
              : {
                  md5: stored.data.md5,
                  mtime: stored.data.mtime,
                  size:
                    stored.file !== undefined && "size" in stored.file
                      ? stored.file.size
                      : null,
                };
          const seen = { sized: 0, unsized: 0, none: 0 };
          for (const library of [
            harness.api.user,
            ...harness.api.groups.values(),
          ]) {
            const ref = library.ref.type === "user" ? "user" : library.ref.id;
            for (const [key, stored] of library.items) {
              if (stored.data.itemType !== "attachment") continue;
              const want = expected(stored);
              expect(fileIn(harness, ref, key), key).toEqual(want);
              if (want === null) seen.none++;
              else if (want.size === null) seen.unsized++;
              else seen.sized++;
            }
          }
          expect(seen.sized).toBeGreaterThan(0);
          expect(seen.unsized).toBeGreaterThan(0);
          expect(seen.none).toBeGreaterThan(0);
        }),
      ),
    60_000,
  );
});
