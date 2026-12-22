import type { SeededApi } from "#__fixtures__/web-api.ts";
import type { ChangeEvent } from "#contract/rpc.ts";
import type { SnapshotId } from "#contract/rpc.ts";
import type { WebSyncStatus } from "#contract/web-worker-rpc.ts";
import { it } from "@effect/vitest";
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import * as Scheduler from "effect/Scheduler";
import { TestClock } from "effect/testing";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { describe, expect, vi } from "vitest";

import { getItemsByKey, getLibraries } from "@zotlit/db";
import type { ZoteroDatabase } from "@zotlit/db";
import { storedGroupLastReadSettings } from "@zotlit/db/replica";
import { replicaViolations } from "@zotlit/db/replica/invariants";
import type {
  SqliteWasm,
  SqliteWasmDatabase,
} from "@zotlit/drizzle-sqlite-wasm";
import type { CapturedLogRecord } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { browserScheduler } from "@zotlit/plugin-kernel/browser-scheduler.ts";
import { anyOf, stringContaining } from "@zotlit/shared/__fixtures__/matchers";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import {
  crossOriginFetch,
  FakeZoteroApi,
} from "@zotlit/web-library/fake-zotero-api";
import { READ_ALL_ACCESS } from "@zotlit/web-library/fake-zotero-api/scenario";
import {
  requestApiControl,
  startFakeZoteroServer,
} from "@zotlit/web-library/fake-zotero-api/server";

import { Connection } from "./connection.ts";
import type { QueryJobRunner } from "./handlers.ts";
import { makeInProcessClient } from "./in-process.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { wasmReplicaDriver } from "./replica-driver-wasm.ts";
import type { ReplicaDriver, ReplicaHandle } from "./replica-driver.ts";
import { layerAbsentFileSystem } from "./serve-web-api.ts";
import { WebLibrarySync } from "./web-api-source.ts";

import { inProcessClient } from "#__fixtures__/in-process.ts";
import { SEED } from "#__fixtures__/reads-seed.ts";
import {
  keptEngine,
  keyOwner,
  loadMemoryEngine,
  memoryWebApiSource,
  mobileWebApiSource,
  seededApi,
  webApiConfig,
} from "#__fixtures__/web-api.ts";
import { DbUnavailable, SnapshotExpired } from "#contract/rpc.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";
import { nodeReplicaDriver } from "#desktop/replica-driver-node.ts";
import { snapshotRevision } from "#desktop/snapshot-revision.ts";

const ACCOUNT = { userID: 42, username: "reader" } as const;
const HOLD_BACK = "50 millis";

const seeded = () => seededApi(SEED, ACCOUNT);

const titleOf = (client: ZoteroDatabase, key = "MAIN2345") =>
  (
    getItemsByKey(client, [key], { libraryID: 1 })[0]?.fields as
      | { readonly title?: string }
      | undefined
  )?.title;

const counter = Effect.map(SubscriptionRef.make(0), (count) => {
  const eventually = <A, E>(
    attempt: Effect.Effect<A, E>,
    done: (value: A) => boolean,
  ) =>
    SubscriptionRef.changes(count).pipe(
      Stream.mapEffect(() => attempt),
      Stream.filter((value) => done(value)),
      Stream.runHead,
      Effect.map((head) => Option.getOrThrow(head)),
    );
  return {
    bump: SubscriptionRef.update(count, (value) => value + 1),
    eventually,
    until: (holds: (() => boolean) | Effect.Effect<boolean>) =>
      Effect.asVoid(
        eventually(
          Effect.isEffect(holds) ? holds : Effect.sync(holds),
          (held) => held,
        ),
      ),
  };
});

const requested = (api: SeededApi, holds: () => boolean) =>
  Effect.promise(() => api.api.until(() => holds()));

const source = (
  api: SeededApi,
  options: Parameters<typeof memoryWebApiSource>[1] = {},
) =>
  Effect.gen(function* () {
    const pulses = yield* counter;
    const clock = yield* Clock.Clock;
    const sleep = clock.sleep.bind(clock);
    const sleeping: number[] = [];
    const sleepSpy = vi.spyOn(clock, "sleep").mockImplementation((duration) => {
      const millis = Duration.toMillis(duration);
      sleeping.push(millis);
      return Effect.andThen(pulses.bump, sleep(duration)).pipe(
        Effect.ensuring(
          Effect.sync(() => sleeping.splice(sleeping.indexOf(millis), 1)),
        ),
      );
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => sleepSpy.mockRestore()));
    const context = yield* Layer.build(
      memoryWebApiSource(api, { holdBack: HOLD_BACK, ...options }),
    );
    const connection = Context.get(context, Connection);
    const sync = Context.get(context, WebLibrarySync);
    const events: ChangeEvent[] = [];
    yield* Stream.runForEach(connection.changes, (event) =>
      Effect.andThen(
        Effect.sync(() => events.push(event)),
        pulses.bump,
      ),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Stream.runForEach(sync.progress, () => pulses.bump).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    return {
      context,
      connection,
      sync,
      events,
      sleeping,
      until: pulses.until,
      eventually: pulses.eventually,
    };
  });

const read = <A>(
  connection: Connection["Service"],
  f: (client: ZoteroDatabase) => A,
) => Effect.scoped(Effect.map(connection.borrow, (client) => f(client)));

const staging = (
  connection: Connection["Service"],
  options?: Parameters<typeof replicaViolations>[1],
) => read(connection, (client) => replicaViolations(client, options));

const keysRequests = (api: SeededApi) =>
  api.api.requests.filter((request) => request.path === "/keys/current").length;

const tags = (events: readonly ChangeEvent[]) =>
  events.map((event) =>
    event._tag === "state"
      ? `state:${event.state}`
      : event._tag === "refreshing"
        ? `refreshing:${event.active}`
        : event._tag,
  );

const textOf = (records: readonly CapturedLogRecord[]) =>
  records
    .flatMap((record) => [
      JSON.stringify(record),
      inspect(record, { depth: null }),
      Cause.pretty(record.cause),
    ])
    .join("\n");

describe("the Web API source", () => {
  it.effect(
    "names the times of the last apply in the sync status: begin, commit and the time that reads waited",
    () =>
      Effect.gen(function* () {
        const { connection, sync } = yield* source(seeded());
        expect((yield* sync.status).lastApply).toBeUndefined();
        yield* connection.refresh;
        const { lastApply } = yield* sync.status;
        expect(lastApply).toMatchObject({ sequence: 1 });
        expect(lastApply!.committedAt).toBeGreaterThanOrEqual(
          lastApply!.beganAt,
        );
        expect(lastApply!.closedMillis).toBeGreaterThanOrEqual(
          lastApply!.applyMillis,
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "builds the replica on first open: loading, then ready, and a read waits for the build with no time limit",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const release = api.api.hold(
          (request) => request.path === "/keys/current",
        );
        const { context, connection, events, until } = yield* source(api);
        const fileSystem = yield* Layer.build(layerAbsentFileSystem);
        const reads = yield* makeInProcessClient({
          snapshotRevision,
          itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
        }).pipe(Effect.provideContext(Context.merge(context, fileSystem)));
        const libraries = yield* Effect.forkChild(reads.Libraries({}));
        const identity = yield* reads.SourceIdentity({});
        expect(identity).toEqual({
          kind: "web-api",
          id: "web-api:unsynced",
          userID: null,
          username: null,
        });
        yield* TestClock.adjust("1 day");
        expect(
          libraries.pollUnsafe(),
          "a read during the first build must wait for the build with no time limit",
        ).toBeUndefined();
        release();
        const built = yield* Fiber.join(libraries);
        expect(built).toContainEqual(
          expect.objectContaining({ libraryID: 1, type: "user" }),
        );
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        yield* until(() =>
          events.some((event) => event._tag === "refreshing" && !event.active),
        );
        expect(tags(events).filter((tag) => tag !== "refreshing:true")).toEqual(
          ["state:loading", "changed", "refreshing:false"],
        );
      }).pipe(Effect.scoped),
  );

  it.effect("opens an existing replica and serves it at once, then syncs", () =>
    Effect.gen(function* () {
      const api = seeded();
      const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
      const kept = keptEngine(memoryEngine);
      const engine = Effect.succeed(kept.engine);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { connection } = yield* source(api, { engine });
          yield* read(connection, titleOf);
        }),
      );
      const release = api.api.hold(
        (request) => request.path === "/keys/current",
      );
      const { connection, events, sync } = yield* source(api, { engine });
      const title = yield* read(connection, (client) => titleOf(client));
      expect(title).toBe("Main Study");
      expect(tags(events)[0]).toBe("state:ready");
      expect((yield* sync.status).syncing).toBe(true);
      release();
      yield* connection.refresh;
      expect((yield* sync.status).syncing).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "opens an existing replica with no request when syncOnOpen is false, and a refresh syncs it",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const engine = Effect.succeed(keptEngine(memoryEngine).engine);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { connection } = yield* source(api, { engine });
            yield* connection.refresh;
          }),
        );
        const before = api.api.requests.length;
        const { connection, sync } = yield* source(api, {
          engine,
          syncOnOpen: false,
        });
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        expect((yield* sync.status).syncing).toBe(false);
        expect(api.api.requests.length).toBe(before);
        const keyChecks = keysRequests(api);
        yield* connection.refresh;
        expect(keysRequests(api)).toBe(keyChecks + 1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reads an existing replica with no key, and refuses a refresh with no request while the reads stay ready",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const engine = Effect.succeed(keptEngine(memoryEngine).engine);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { connection } = yield* source(api, { engine });
            yield* connection.refresh;
          }),
        );
        const before = api.api.requests.length;
        const { connection, sync } = yield* source(api, {
          engine,
          initial: { ...webApiConfig(api.key), apiKey: null },
          syncOnOpen: false,
        });
        const opened = yield* read(connection, (client) => titleOf(client));
        expect(opened).toBe("Main Study");
        const refused = yield* Effect.flip(connection.refresh);
        expect(refused).toBeInstanceOf(DbUnavailable);
        expect(refused.message).toContain("no Zotero API key");
        const status = yield* sync.status;
        expect(status).toMatchObject({ state: "ready", problem: null });
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        expect(api.api.requests.length).toBe(before);
        yield* connection.configure(webApiConfig(api.key));
        yield* connection.refresh;
        expect(api.api.requests.length).toBeGreaterThan(before);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports refreshing during a sync, and a refresh during a sync joins it",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, events, sync } = yield* source(api);
        yield* connection.refresh;
        const before = keysRequests(api);
        events.length = 0;
        const release = api.api.hold(
          (request) => request.path === "/keys/current",
        );
        const first = yield* Effect.forkChild(connection.refresh);
        const second = yield* Effect.forkChild(connection.refresh);
        yield* requested(api, () => keysRequests(api) > before);
        expect((yield* sync.status).syncing).toBe(true);
        expect(tags(events)).toEqual(["refreshing:true"]);
        release();
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        expect(keysRequests(api)).toBe(before + 1);
        expect(tags(events)).toEqual(["refreshing:true", "refreshing:false"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps reads ready on the last good replica after a failed sync, records the problem in the status, then clears it on a later good sync",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, events, sync } = yield* source(api);
        yield* connection.refresh;
        events.length = 0;
        api.api.revokeKey(api.key);
        const failure = yield* Effect.flip(connection.refresh);
        expect(failure).toBeInstanceOf(DbUnavailable);
        const status = yield* sync.status;
        expect(status).toMatchObject({
          state: "ready",
          problem: { _tag: "key-invalid" },
        });
        expect(tags(events)).not.toContain("refresh-failed");
        expect(tags(events)).not.toContain("degraded");
        expect(events).not.toContainEqual(
          expect.objectContaining({ _tag: "state", state: "degraded" }),
        );
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        api.api.addKey(api.key, READ_ALL_ACCESS);
        events.length = 0;
        yield* connection.refresh;
        const refreshedStatus = yield* sync.status;
        expect(refreshedStatus).toMatchObject({
          state: "ready",
          problem: null,
        });
        expect(events).toContainEqual({
          _tag: "state",
          state: "ready",
          error: null,
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the key out of the log, the status and the error when a request that carried it fails",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        using logs = captureLogRecords();
        const failing: SeededApi = {
          ...api,
          fetch: () =>
            Promise.reject(new TypeError(`Invalid header value: ${api.key}`)),
        };
        const { connection, sync, sleeping, until } = yield* source(failing);
        const refresh = yield* Effect.forkChild(
          Effect.exit(connection.refresh),
          {
            startImmediately: true,
          },
        );
        while (refresh.pollUnsafe() === undefined) {
          yield* until(
            () => sleeping.length > 0 || refresh.pollUnsafe() !== undefined,
          );
          yield* TestClock.adjust("5 minutes");
        }
        const failed = yield* Fiber.join(refresh);
        const status = yield* sync.status;
        const texts = [
          String(failed),
          JSON.stringify(failed),
          Exit.isFailure(failed) ? Cause.pretty(failed.cause) : "",
          JSON.stringify(status),
        ];

        expect(texts[0]).toContain("DbUnavailable");
        expect(texts.join("\n")).toContain("TypeError");
        expect(logs.records.length).toBeGreaterThan(0);
        expect(textOf(logs.records)).not.toContain(api.key);
        for (const text of texts) expect(text).not.toContain(api.key);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports a key that no header can carry as an invalid key with none of it in the status, and sends no request",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api);
        yield* connection.refresh;
        const malformed = "invented0key\r\nX-Other: 1";
        const before = api.api.requests.length;
        yield* connection.configure(webApiConfig(malformed));
        yield* Effect.ignore(connection.refresh);
        const status = yield* sync.status;
        expect(status.problem).toMatchObject({ _tag: "key-invalid" });
        expect(JSON.stringify(status)).not.toContain("invented0key");
        expect(api.api.requests.length).toBe(before);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps reads ready with the failed library and applies the others",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api);
        yield* connection.refresh;
        api.api.library({ type: "user", id: 42 }).updateItem("MAIN2345", {
          title: "Changed in the personal library",
        });
        api.api.library({ type: "group", id: 900 }).updateItem("GRPITEMS", {
          title: "Changed in the group",
        });
        api.api.inject({
          match: (request) => request.path.startsWith("/groups/900/"),
          times: 100,
          answer: { status: 400, body: "Bad request" },
        });
        yield* Effect.flip(connection.refresh);
        const status = yield* sync.status;
        expect(status.state).toBe("ready");
        expect(status.problem).toMatchObject({
          _tag: "libraries-failed",
          libraries: [{ library: { type: "group", id: 900 } }],
        });
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Changed in the personal library");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "commits a sliced apply that changes only the read time of a group attachment, and publishes the change",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, events } = yield* source(api, {
          slicing: { sliceMillis: 0 },
        });
        api.api.library({ type: "group", id: 900 }).putItem({
          key: "GPDF2345",
          itemType: "attachment",
          parentItem: "GRPITEMS",
          linkMode: "imported_file",
          title: "g.pdf",
          contentType: "application/pdf",
          filename: "g.pdf",
        });
        yield* connection.refresh;
        const readTimes = read(connection, storedGroupLastReadSettings);
        const readTimesResult = yield* readTimes;
        expect(readTimesResult).toEqual([]);
        events.length = 0;
        api.api.user.putSetting("lastRead_g900_GPDF2345", 1700000000);
        yield* connection.refresh;
        const changedReadTimes = yield* readTimes;
        expect(changedReadTimes).toEqual(["lastRead_g900_GPDF2345"]);
        expect(tags(events)).toContain("changed");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "begins the apply of a sync only when a reader that holds a borrow lets go; the pinned reader sees the old data, then a new client sees the new data",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, events, sync, until } = yield* source(api);
        yield* connection.refresh;
        const pin = yield* Scope.make();
        const pinned = yield* Scope.provide(connection.borrow, pin);
        api.api.library({ type: "user", id: 42 }).updateItem("MAIN2345", {
          title: "Changed on the web",
        });
        events.length = 0;
        const refreshing = yield* Effect.forkChild(connection.refresh);
        yield* until(
          Effect.map(sync.status, (status) => status.waitingForReaders),
        );
        expect((yield* sync.status).progress).toBeNull();
        expect(titleOf(pinned)).toBe("Main Study");
        const reading = yield* Effect.forkChild(
          read(connection, (client) => ({
            same: client === pinned,
            title: titleOf(client),
          })),
          { startImmediately: true },
        );
        yield* TestClock.adjust(HOLD_BACK);
        const during = yield* Fiber.join(reading);
        expect(during).toEqual({ same: true, title: "Main Study" });
        expect(titleOf(pinned)).toBe("Main Study");
        expect(tags(events)).not.toContain("changed");
        yield* Scope.close(pin, Exit.void);
        yield* Fiber.join(refreshing);
        const after = yield* read(connection, (client) => ({
          same: client === pinned,
          title: titleOf(client),
        }));
        expect(after).toEqual({ same: false, title: "Changed on the web" });
        expect(tags(events)).toContain("changed");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "stops a running sync when the key changes, syncs again with the new key, and the waiting refresh ends with that sync",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync, until } = yield* source(api);
        yield* connection.refresh;
        const before = keysRequests(api);
        const release = api.api.hold(
          (request) => request.path === "/keys/current",
        );
        const running = yield* Effect.forkChild(connection.refresh);
        yield* requested(api, () => keysRequests(api) > before);
        const next = "replacementkey0000000000";
        api.api.addKey(next, READ_ALL_ACCESS);
        api.api.revokeKey(api.key);
        yield* connection.configure(webApiConfig(next));
        release();
        expect((yield* Fiber.await(running))._tag).toBe("Success");
        yield* requested(api, () => keysRequests(api) >= before + 2);
        yield* until(Effect.map(sync.status, (status) => !status.syncing));
        const statusResult = yield* sync.status;
        expect(statusResult).toMatchObject({
          state: "ready",
          problem: null,
        });
        expect(keysRequests(api)).toBe(before + 2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "publishes the change and leaves loading when the key changes while the first apply runs",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const next = "applychangekey0000000000";
        api.api.addKey(next, READ_ALL_ACCESS);
        let configured = false;
        let onSlice: Effect.Effect<void> = Effect.void;
        const { connection, sync, events, until } = yield* source(api, {
          slicing: { sliceMillis: 0 },
          betweenSlices: Effect.suspend(() => onSlice),
        });
        onSlice = Effect.suspend(() => {
          if (configured) return Effect.void;
          configured = true;
          return Effect.asVoid(
            Effect.forkDetach(connection.configure(webApiConfig(next))),
          );
        });
        yield* until(() => configured);
        yield* until(
          () =>
            tags(events).filter((tag) => tag === "refreshing:false").length >=
            2,
        );
        expect(tags(events).filter((tag) => tag === "changed")).toEqual([
          "changed",
        ]);
        expect((yield* sync.status).state).toBe("ready");
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports the progress of the first build while the source loads",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const release = api.api.hold((request) =>
          request.path.endsWith("/deleted"),
        );
        const { connection, sync, until } = yield* source(api);
        yield* until(
          Effect.map(sync.status, (status) => status.progress !== null),
        );
        const statusResult = yield* sync.status;
        expect(statusResult).toMatchObject({
          state: "loading",
          syncing: true,
          progress: { phase: "download", done: anyOf(Number) },
        });
        release();
        yield* connection.refresh;
        const finishedStatus = yield* sync.status;
        expect(finishedStatus).toMatchObject({
          state: "ready",
          progress: null,
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports the download progress, then the apply progress of the applied objects of the total",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const seen: unknown[] = [];
        let sync: WebLibrarySync["Service"] | undefined;
        const {
          connection,
          sync: service,
          until,
        } = yield* source(api, {
          slicing: { sliceMillis: 0 },
          betweenSlices: Effect.suspend(() =>
            sync
              ? Effect.map(sync.status, (status) => {
                  seen.push(status.progress);
                })
              : Effect.void,
          ),
        });
        yield* connection.refresh;
        sync = service;
        for (const key of ["MAIN2345", "RELA2345"]) {
          api.api
            .library({ type: "user", id: 42 })
            .updateItem(key, { title: `Progress of ${key}` });
        }
        const release = api.api.hold((request) =>
          request.path.endsWith("/deleted"),
        );
        const refreshing = yield* Effect.forkChild(connection.refresh);
        yield* until(
          Effect.map(service.status, (status) => status.progress !== null),
        );
        expect((yield* service.status).progress).toMatchObject({
          phase: "download",
        });
        release();
        yield* Fiber.join(refreshing);
        expect(seen.length).toBeGreaterThan(1);
        expect(seen).toContainEqual({ phase: "apply", done: 0, total: 2 });
        expect(seen.at(-1)).toEqual({ phase: "apply", done: 2, total: 2 });
        expect((yield* service.status).progress).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect(
    "holds a reader that comes between the slices of an apply and gives it the new replica after the commit, while the status answers from the last commit",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const statuses: unknown[] = [];
        const readers: Fiber.Fiber<unknown, DbUnavailable>[] = [];
        let probe: Effect.Effect<void> = Effect.void;
        const { connection, sync } = yield* source(api, {
          slicing: { sliceMillis: 0 },
          betweenSlices: Effect.suspend(() => probe),
        });
        yield* connection.refresh;
        const view = read(connection, (client) => ({
          titles: ["MAIN2345", "RELA2345"].map((key) => titleOf(client, key)),
          version: getLibraries(client).find(
            (library) => library.libraryID === 1,
          )?.version,
        }));
        const committedOf = (status: WebSyncStatus) =>
          status.libraries.find((library) => library.library.type === "user")
            ?.committedVersion;
        const before = yield* view;
        const statusResult = yield* sync.status;
        const committedBefore = committedOf(statusResult);
        probe = Effect.gen(function* () {
          const status = yield* sync.status;
          statuses.push(committedOf(status));
          const readerFiber = yield* Effect.forkDetach(view, {
            startImmediately: true,
          });
          readers.push(readerFiber);
          expect(
            readers.every((reader) => reader.pollUnsafe() === undefined),
          ).toBe(true);
        });
        for (const key of ["MAIN2345", "RELA2345"]) {
          api.api
            .library({ type: "user", id: 42 })
            .updateItem(key, { title: `Sliced ${key}` });
        }
        yield* connection.refresh;
        probe = Effect.void;
        expect(readers.length).toBeGreaterThan(1);
        expect(new Set(statuses)).toEqual(new Set([committedBefore]));
        const after = yield* view;
        expect(after.titles).toEqual(["Sliced MAIN2345", "Sliced RELA2345"]);
        expect(after.version).toBeGreaterThan(before.version!);
        for (const reader of readers) {
          const readerResult = yield* Fiber.join(reader);
          expect(readerResult).toEqual(after);
        }
        const finalStatus = yield* sync.status;
        expect(committedOf(finalStatus)).toBe(after.version);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "answers the source identity from the last commit during an apply, without a wait",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const seen: unknown[] = [];
        let probe: Effect.Effect<void> = Effect.void;
        const { connection } = yield* source(api, {
          slicing: { sliceMillis: 0 },
          betweenSlices: Effect.suspend(() => probe),
        });
        yield* connection.refresh;
        probe = Effect.gen(function* () {
          const pendingIdentity = yield* connection.pendingIdentity!;
          seen.push(pendingIdentity);
        });
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Identity during the apply" });
        yield* connection.refresh;
        probe = Effect.void;
        expect(seen.length).toBeGreaterThan(0);
        for (const identity of seen)
          expect(identity).toEqual({
            kind: "web-api",
            id: anyOf(String),
            userID: 42,
            username: "reader",
          });
        const pendingIdentity = yield* connection.pendingIdentity!;
        expect(pendingIdentity).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect(
    "answers a read request from the RPC client that comes during an apply with the new replica after the commit",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const library = api.api.library({ type: "user", id: 42 });
        let probe: Effect.Effect<void> = Effect.void;
        const context = yield* Layer.build(
          Layer.merge(
            mobileWebApiSource(api, {
              holdBack: HOLD_BACK,
              slicing: { sliceMillis: 0 },
              betweenSlices: Effect.suspend(() => probe),
            }),
            layerAbsentFileSystem,
          ),
        );
        const connection = Context.get(context, Connection);
        const sync = Context.get(context, WebLibrarySync);
        const reads = yield* makeInProcessClient({
          snapshotRevision,
          itemSearch: layerFullTextItemSearch({
            slipTerms: 8,
          }),
        }).pipe(Effect.provideContext(context));
        yield* connection.refresh;
        const title = Effect.map(
          reads.ItemsByIndexedKeys({ indexedKeys: ["MAIN2345"] }),
          (items) =>
            (items.get("MAIN2345")?.fields as { title?: string } | undefined)
              ?.title,
        );
        library.updateItem("MAIN2345", { title: "Changed under the readers" });
        for (let index = 0; index < 200; index++) {
          library.putItem({
            ...library.items.get("RELA2345")!.data,
            key: `BULK${String(index).padStart(4, "0")}`,
          });
        }
        const readers: Fiber.Fiber<
          Effect.Success<typeof title>,
          Effect.Error<typeof title>
        >[] = [];
        probe = Effect.gen(function* () {
          if ((yield* sync.status).progress?.phase === "apply") {
            const readerFiber = yield* Effect.forkDetach(title, {
              startImmediately: true,
            });
            readers.push(readerFiber);
          }
        });
        yield* connection.refresh;
        probe = Effect.void;
        const during = yield* Effect.forEach(
          readers,
          (reader) => Fiber.join(reader),
          { concurrency: 1 },
        );
        expect(during.length).toBeGreaterThan(0);
        expect(new Set(during)).toEqual(new Set(["Changed under the readers"]));
        const titleResult = yield* title;
        expect(titleResult).toBe("Changed under the readers");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "runs the slices of the sync on the browser scheduler of the Worker runtime, which yields through MessageChannel tasks and not through timers",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const schedulers = new Set<Scheduler.Scheduler>();
        const { connection } = yield* source(api, {
          slicing: { sliceMillis: 0 },
          betweenSlices: Effect.gen(function* () {
            const scheduler = yield* Scheduler.Scheduler;
            schedulers.add(scheduler);
            yield* Effect.yieldNow;
          }),
        });
        yield* connection.refresh;
        expect([...schedulers]).toEqual([browserScheduler]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "gives the committed libraries in the status during an apply, and no committed version while a removed replica builds again",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        let probe: Effect.Effect<void> = Effect.void;
        const { connection, sync } = yield* source(api, {
          slicing: { sliceMillis: 0 },
          betweenSlices: Effect.suspend(() => probe),
        });
        yield* connection.refresh;
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Exclusive" });
        const seen: WebSyncStatus[] = [];
        probe = Effect.map(sync.status, (status) => void seen.push(status));
        yield* connection.refresh;
        expect(seen.length).toBeGreaterThan(0);
        for (const status of seen) {
          expect(status.libraries.map((entry) => entry.library)).toEqual([
            { type: "user", id: 42 },
            { type: "group", id: 900 },
          ]);
        }
        const committed = seen[0]!.libraries[0]!.committedVersion;
        expect(
          (yield* sync.status).libraries[0]!.committedVersion,
        ).toBeGreaterThan(committed!);
        seen.length = 0;
        yield* Effect.andThen(
          sync.removeReplica,
          Effect.forkChild(Effect.ignore(connection.refresh), {
            startImmediately: true,
          }),
        );
        yield* Effect.ignore(connection.refresh);
        expect(seen.length).toBeGreaterThan(0);
        expect(
          seen
            .flatMap((status) =>
              status.libraries.map((entry) => entry.committedVersion ?? 0),
            )
            .every((version) => version === 0),
        ).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a reader that holds a borrow take a second one while a removal waits, so the removal runs once it lets go",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync, until } = yield* source(api);
        yield* connection.refresh;
        const pin = yield* Scope.make();
        yield* Scope.provide(connection.borrow, pin);
        const removing = yield* Effect.forkChild(sync.removeReplica, {
          startImmediately: true,
        });
        yield* until(
          Effect.map(sync.status, (status) => status.waitingForReaders),
        );
        const second = yield* Effect.forkChild(
          read(connection, (client) => titleOf(client)),
          { startImmediately: true },
        );
        yield* TestClock.adjust(HOLD_BACK);
        const secondResult = yield* Fiber.join(second);
        expect(secondResult).toBe("Main Study");
        yield* Scope.close(pin, Exit.void);
        yield* Fiber.join(removing);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the source degraded when a staging write cannot roll back and the file does not open again",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const inner = wasmReplicaDriver(memoryEngine);
        let broken = false;
        let writes = 0;
        const driver: ReplicaDriver = {
          ...inner,
          open: (name) => {
            if (broken) throw new Error("the replica file is held");
            const handle = inner.open(name);
            const db = new Proxy(handle.db, {
              get(target, key) {
                if (key === "transaction" && broken && ++writes === 2)
                  return () => {
                    target.run("begin");
                    throw new Error("disk I/O error in a staging write");
                  };
                const value: unknown = Reflect.get(target, key, target);
                const bound: unknown =
                  typeof value === "function" ? value.bind(target) : value;
                return bound;
              },
            });
            return {
              ...handle,
              db,
              run: (text) => {
                if (broken && text === "rollback")
                  throw new Error("disk I/O error at the rollback");
                handle.run(text);
              },
            } satisfies ReplicaHandle;
          },
        };
        const { connection, sync } = yield* source(api, {
          driver: Effect.succeed(driver),
        });
        yield* connection.refresh;
        broken = true;
        yield* Effect.flip(connection.refresh);
        expect((yield* sync.status).state).toBe("degraded");
        const error = yield* Effect.flip(
          read(connection, (client) => titleOf(client)),
        );
        expect(error).toMatchObject({ _tag: "DbUnavailable" });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "settles a start-up sync that a removal interrupts at once, so the next refresh builds the replica",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api);
        yield* sync.removeReplica;
        yield* connection.refresh.pipe(Effect.timeout("5 seconds"));
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        expect((yield* sync.status).syncing).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "settles a start-up sync that a new configuration interrupts at once, so the next refresh answers",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api);
        yield* connection.configure(
          webApiConfig(api.key, {
            consentedUserID: keyOwner(api),
            zoteroLocale: "de-DE",
          }),
        );
        yield* connection.refresh.pipe(Effect.timeout("5 seconds"));
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        expect((yield* sync.status).syncing).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports a replica file that does not open as degraded, removes it, and reports the problem again when the next sync cannot open it either",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const engine = yield* Effect.promise(() => loadMemoryEngine());
        const refusing: SqliteWasm = {
          ...engine,
          open: () => {
            throw new Error("the replica file is held by another program");
          },
        };
        const { connection, sync } = yield* source(api, {
          engine: Effect.succeed(refusing),
        });
        const error = yield* Effect.flip(read(connection, titleOf));
        expect(error).toBeInstanceOf(DbUnavailable);
        expect(error.message).toContain("held by another program");
        const status = yield* sync.status;
        expect(status).toMatchObject({
          state: "degraded",
          problem: {
            _tag: "storage",
            message: stringContaining("held by another program"),
          },
        });
        yield* sync.removeReplica;
        yield* Effect.flip(connection.refresh);
        const degradedStatus = yield* sync.status;
        expect(degradedStatus).toMatchObject({
          state: "degraded",
          problem: {
            _tag: "storage",
            reason: "failed",
            message: stringContaining("held by another program"),
          },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the error of a failed commit when its rollback also fails, opens the file again with a warning, and recovers on the next sync",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const engine = yield* Effect.promise(() => loadMemoryEngine());
        let failing = false;
        const faulty: SqliteWasm = {
          ...engine,
          open: (options) => {
            const database = engine.open(options);
            return Object.assign(Object.create(database) as typeof database, {
              run: (text: string) => {
                if (failing && (text === "commit" || text === "rollback"))
                  throw new Error(`disk I/O error at ${text}`);
                database.run(text);
              },
            });
          },
        };
        const { connection, sync } = yield* source(api, {
          engine: Effect.succeed(faulty),
        });
        yield* connection.refresh;
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Committed later" });
        failing = true;
        using logs = captureLogRecords();
        yield* Effect.flip(connection.refresh);
        expect(
          logs.records.map(({ text, properties }) => ({
            text,
            after: properties["after"],
          })),
        ).toContainEqual({
          text: "The replica opens its file again",
          after: "a failed rollback",
        });
        const failed = yield* sync.status;
        expect(failed.problem).toMatchObject({
          _tag: "storage",
          message: stringContaining("could not commit the apply"),
        });
        expect(failed.libraries.length).toBeGreaterThan(0);
        const keptTitle = yield* read(connection, (client) => titleOf(client));
        expect(keptTitle).toBe("Main Study");
        const stagingResult = yield* staging(connection);
        expect(stagingResult).toEqual([]);
        failing = false;
        yield* connection.refresh;
        const committedTitle = yield* read(connection, (client) =>
          titleOf(client),
        );
        expect(committedTitle).toBe("Committed later");
        expect((yield* sync.status).problem).toBeNull();
        const completeViolations = yield* staging(connection, {
          complete: true,
        });
        expect(completeViolations).toEqual([]);
      }).pipe(Effect.scoped),
  );

  describe.each([
    {
      driver: "the wasm driver in memory",
      open: Effect.map(
        Effect.promise(() => loadMemoryEngine()),
        (engine) => wasmReplicaDriver(engine),
      ),
    },
    {
      driver: "the node:sqlite driver on a file",
      open: Effect.map(
        Effect.acquireRelease(
          Effect.sync(() =>
            mkdtempSync(join(tmpdir(), "zotlit-replica-full-")),
          ),
          (folder) =>
            Effect.sync(() => rmSync(folder, { recursive: true, force: true })),
        ),
        (folder) => nodeReplicaDriver(folder),
      ),
    },
  ])("on $driver", ({ open }) => {
    const recorded = Effect.map(open, (inner) => {
      const opened: ReplicaHandle[] = [];
      const driver: ReplicaDriver = {
        ...inner,
        open: (file) => {
          const handle = inner.open(file);
          opened.push(handle);
          return handle;
        },
      };
      return { opened, driver };
    });

    it.effect(
      "keeps the error of an apply that fails because the storage is full",
      () =>
        Effect.gen(function* () {
          const api = seeded();
          const { opened, driver } = yield* recorded;
          let full = false;
          const { connection, sync } = yield* source(api, {
            driver: Effect.succeed(driver),
            slicing: { sliceMillis: 0 },
            betweenSlices: Effect.sync(() => {
              if (!full) return;
              full = false;
              const writer = opened[0]!;
              const pages = Number(
                writer.db.get<{ page_count: number }>("pragma page_count")!
                  .page_count,
              );
              writer.exec(`pragma max_page_count = ${pages}`);
            }),
          });
          yield* connection.refresh;
          const writer = opened[0]!;
          const library = api.api.library({ type: "user", id: 42 });
          library.updateItem("MAIN2345", { title: "Before the large one" });
          library.putItem({
            ...library.items.get("RELA2345")!.data,
            key: "ZZZZ2345",
            title: "Too large ".repeat(200_000),
          });
          full = true;
          yield* Effect.flip(connection.refresh);
          expect((yield* sync.status).problem).toMatchObject({
            _tag: "storage",
            reason: "full",
            message: stringContaining(
              "could not apply the download: the storage is full (",
            ),
          });
          expect((yield* sync.status).problem?.message).not.toContain(
            "roll back",
          );
          writer.exec("pragma max_page_count = 1073741823");
          yield* connection.refresh;
          expect(
            (yield* read(connection, (client) => titleOf(client, "ZZZZ2345")))!,
          ).toMatch(/^Too large/);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "keeps the served replica and names a full storage when a language rebuild cannot write its second file, and builds the second file at the next sync",
      () =>
        Effect.gen(function* () {
          const api = seeded();
          const library = api.api.library({ type: "user", id: 42 });
          library.updateItem("MAIN2345", { date: "01/02/2020" });
          const { opened, driver } = yield* recorded;
          const { connection, sync } = yield* source(api, {
            driver: Effect.succeed(driver),
          });
          yield* connection.refresh;
          library.putItem({
            ...library.items.get("RELA2345")!.data,
            key: "ZZZZ2345",
            title: "Too large ".repeat(200_000),
          });
          yield* connection.configure(
            webApiConfig(api.key, { zoteroLocale: "en-GB" }),
          );
          const before = api.api.requests.length;
          const release = api.api.hold((request) =>
            request.path.endsWith("/items"),
          );
          const refreshing = yield* Effect.forkChild(
            Effect.flip(connection.refresh),
          );
          yield* Effect.promise(() =>
            api.api.until((fake) =>
              fake.requests
                .slice(before)
                .some((request) => request.path.endsWith("/items")),
            ),
          );
          const build = opened.at(-1)!;
          const pages = Number(
            build.db.get<{ page_count: number }>("pragma page_count")!
              .page_count,
          );
          build.exec(`pragma max_page_count = ${pages}`);
          release();
          yield* Fiber.join(refreshing);
          const status = yield* sync.status;
          expect(status).toMatchObject({
            state: "ready",
            zoteroLocale: "en-US",
            problem: { _tag: "storage", reason: "full" },
          });
          const enUsDate = yield* read(connection, storedDate);
          expect(enUsDate).toBe("2020-01-02 01/02/2020");

          yield* connection.refresh;
          const refreshedStatus = yield* sync.status;
          expect(refreshedStatus).toMatchObject({
            state: "ready",
            zoteroLocale: "en-GB",
            problem: null,
          });
          const enGbDate = yield* read(connection, storedDate);
          expect(enGbDate).toBe("2020-02-01 01/02/2020");
        }).pipe(Effect.scoped),
    );

    it.effect(
      "reports a full storage while a first sync writes its download",
      () =>
        Effect.gen(function* () {
          const api = seeded();
          const { opened, driver } = yield* recorded;
          const { connection, sync } = yield* source(api, {
            driver: Effect.succeed(driver),
          });
          const library = api.api.library({ type: "user", id: 42 });
          library.putItem({
            ...library.items.get("RELA2345")!.data,
            key: "ZZZZ2345",
            title: "Too large ".repeat(200_000),
          });
          const release = api.api.hold((request) =>
            request.path.endsWith("/items"),
          );
          const refreshing = yield* Effect.forkChild(
            Effect.flip(connection.refresh),
          );
          yield* Effect.promise(() =>
            api.api.until((fake) =>
              fake.requests.some((request) => request.path.endsWith("/items")),
            ),
          );
          const writer = opened[0]!;
          const pages = Number(
            writer.db.get<{ page_count: number }>("pragma page_count")!
              .page_count,
          );
          writer.exec(`pragma max_page_count = ${pages}`);
          release();
          yield* Fiber.join(refreshing);
          expect((yield* sync.status).problem).toMatchObject({
            _tag: "storage",
            reason: "full",
            message: stringContaining(
              "could not store the download: the storage is full (",
            ),
          });
        }).pipe(Effect.scoped),
    );
  });

  it.effect(
    "keeps the error and the connection when SQLite has already ended the transaction of a failed apply",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const engine = yield* Effect.promise(() => loadMemoryEngine());
        const opened: SqliteWasmDatabase[] = [];
        const counted: SqliteWasm = {
          ...engine,
          open: (options) => {
            const database = engine.open(options);
            opened.push(database);
            return database;
          },
        };
        const { connection, sync } = yield* source(api, {
          engine: Effect.succeed(counted),
          slicing: { sliceMillis: 0 },
        });
        yield* connection.refresh;
        const writer = opened[0]!;
        writer.exec(
          `create temp trigger endedBySqlite before insert on main.itemDataValues
            when new.value = 'Ended by SQLite' begin select raise(rollback, 'ended by SQLite'); end`,
        );
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Ended by SQLite" });
        yield* Effect.flip(connection.refresh);
        expect((yield* sync.status).problem).toMatchObject({
          _tag: "storage",
          message: stringContaining("could not apply the download"),
        });
        expect(writer.inTransaction()).toBe(false);
        const stagingResult = yield* staging(connection);
        expect(stagingResult).toEqual([]);
        writer.exec("drop trigger temp.endedBySqlite");
        yield* connection.refresh;
        expect(opened).toHaveLength(1);
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Ended by SQLite");
        expect((yield* sync.status).problem).toBeNull();
        const completeViolations = yield* staging(connection, {
          complete: true,
        });
        expect(completeViolations).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "gives the status of the new commit to a subscriber that reads it on each change event",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api, {
          slicing: { sliceMillis: 0 },
        });
        yield* connection.refresh;
        const seen: (number | null)[] = [];
        const pushes = yield* counter;
        yield* Stream.runForEach(connection.changes, (event) =>
          event._tag === "changed"
            ? Effect.andThen(
                Effect.map(sync.status, (status) => {
                  seen.push(
                    status.libraries.find(
                      (entry) => entry.library.type === "user",
                    )!.committedVersion,
                  );
                }),
                pushes.bump,
              )
            : Effect.void,
        ).pipe(Effect.forkScoped({ startImmediately: true }));
        const library = api.api.library({ type: "user", id: 42 });
        const versions: number[] = [];
        for (const title of ["Second", "Third", "Fourth"]) {
          versions.push(library.updateItem("MAIN2345", { title }));
          yield* connection.refresh;
          yield* pushes.until(() => seen.length >= versions.length);
        }
        expect(seen).toEqual(versions);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the old replica complete when the source stops between slices, and the next sync downloads the changes again",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const kept = keptEngine(memoryEngine);
        const engine = Effect.succeed(kept.engine);
        let slices = -1;
        const second = Deferred.makeUnsafe<void>();
        const stopped = yield* Effect.scoped(
          Effect.gen(function* () {
            const { connection } = yield* source(api, {
              engine,
              slicing: { sliceMillis: 0 },
              betweenSlices: Effect.suspend(() =>
                slices >= 0 && ++slices === 2
                  ? Effect.andThen(
                      Deferred.succeed(second, undefined),
                      Effect.never,
                    )
                  : Effect.void,
              ),
            });
            yield* connection.refresh;
            slices = 0;
            for (const key of ["MAIN2345", "RELA2345"]) {
              api.api
                .library({ type: "user", id: 42 })
                .updateItem(key, { title: `Stopped ${key}` });
            }
            yield* Effect.forkChild(connection.refresh);
            yield* Deferred.await(second);
            return api.api.requests.length;
          }),
        );
        const release = api.api.hold(
          (request) => request.path === "/keys/current",
        );
        const { connection } = yield* source(api, { engine });
        const titlesBefore = yield* read(connection, (client) =>
          ["MAIN2345", "RELA2345"].map((key) => titleOf(client, key)),
        );
        expect(titlesBefore).toEqual([
          "Main Study",
          expect.not.stringContaining("Stopped"),
        ]);
        const stagingResult = yield* staging(connection);
        expect(stagingResult).toEqual([]);
        release();
        yield* connection.refresh;
        const titlesAfter = yield* read(connection, (client) =>
          ["MAIN2345", "RELA2345"].map((key) => titleOf(client, key)),
        );
        expect(titlesAfter).toEqual(["Stopped MAIN2345", "Stopped RELA2345"]);
        const completeViolations = yield* staging(connection, {
          complete: true,
        });
        expect(completeViolations).toEqual([]);
        expect(
          api.api.requests
            .slice(stopped)
            .filter((request) => request.query.itemKey !== undefined)
            .map((request) => request.query.itemKey),
        ).toEqual(["MAIN2345,RELA2345"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "publishes a commit whose client renewal fails through the file opened again, with the change event",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const engine = yield* Effect.promise(() => loadMemoryEngine());
        const faulty: SqliteWasm = {
          ...engine,
          open: (options) => {
            const database = engine.open(options);
            return Object.assign(Object.create(database) as typeof database, {
              renew: () => {
                throw new Error("disk I/O error");
              },
            });
          },
        };
        const { connection, events, sync } = yield* source(api, {
          engine: Effect.succeed(faulty),
        });
        yield* connection.refresh;
        expect(tags(events)).toContain("changed");
        const status = yield* sync.status;
        expect(status).toMatchObject({
          state: "ready",
          problem: null,
        });
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports the source degraded with one event when a commit cannot be published and the file does not open again",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const engine = yield* Effect.promise(() => loadMemoryEngine());
        let broken = false;
        const faulty: SqliteWasm = {
          ...engine,
          open: (options) => {
            if (broken) throw new Error("the replica file is held");
            const database = engine.open(options);
            return Object.assign(Object.create(database) as typeof database, {
              renew: () => {
                if (broken) throw new Error("disk I/O error");
                return database.renew();
              },
            });
          },
        };
        const { connection, events, sync } = yield* source(api, {
          engine: Effect.succeed(faulty),
        });
        yield* connection.refresh;
        events.length = 0;
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Unpublished Study" });
        broken = true;
        const exit = yield* Effect.exit(connection.refresh);
        expect(
          Exit.isFailure(exit) && Cause.findErrorOption(exit.cause),
        ).toMatchObject({ _tag: "Some", value: { _tag: "DbUnavailable" } });
        const status = yield* sync.status;
        expect(status).toMatchObject({
          state: "degraded",
          problem: { _tag: "storage" },
        });
        expect(tags(events).filter((tag) => tag === "degraded")).toHaveLength(
          1,
        );
        const error = yield* Effect.flip(
          read(connection, (client) => titleOf(client)),
        );
        expect(error).toMatchObject({ _tag: "DbUnavailable" });
        broken = false;
        yield* connection.refresh;
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Unpublished Study");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the number of open statements flat from the first apply with a change on",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection } = yield* source(api);
        yield* connection.refresh;
        const statements = () =>
          read(connection, (client) =>
            Number(
              client.get<{ n: number }>(
                "select count(*) as n from sqlite_stmt",
              )!.n,
            ),
          );
        const round = read(connection, (client) => [
          titleOf(client),
          getItemsByKey(client, ["RELA2345", "RELB2345"], { libraryID: 1 }),
          getLibraries(client),
        ]);
        yield* round;
        const counts: number[] = [];
        for (let i = 0; i < 5; i++) {
          api.api
            .library({ type: "user", id: 42 })
            .updateItem("MAIN2345", { title: `Round ${i}` });
          yield* connection.refresh;
          yield* round;
          const statementsResult = yield* statements();
          counts.push(statementsResult);
        }
        expect(new Set(counts).size).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the client object and emits no change for a sync with no change",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, events } = yield* source(api);
        yield* connection.refresh;
        const before = yield* read(connection, (client) => client);
        events.length = 0;
        yield* connection.refresh;
        const afterRefresh = yield* read(connection, (client) => client);
        expect(afterRefresh).toBe(before);
        expect(tags(events)).toEqual(["refreshing:true", "refreshing:false"]);
        const stagingResult = yield* staging(connection, { complete: true });
        expect(stagingResult).toEqual([]);
      }).pipe(Effect.scoped),
  );

  const stopBeforeCommit = (
    api: SeededApi,
    engine: Effect.Effect<SqliteWasm>,
    access: Parameters<SeededApi["api"]["addKey"]>[1],
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        let stopping = false;
        const stopped = Deferred.makeUnsafe<void>();
        const { connection } = yield* source(api, {
          engine,
          slicing: { sliceMillis: 0 },
          betweenSlices: Effect.suspend(() => {
            if (!stopping) return Effect.void;
            return Effect.andThen(
              Deferred.succeed(stopped, undefined),
              Effect.never,
            );
          }),
        });
        yield* connection.refresh;
        api.api.addKey(api.key, access, ACCOUNT);
        stopping = true;
        yield* Effect.forkChild(connection.refresh);
        yield* Deferred.await(stopped);
      }),
    );

  const groupsOf = (connection: Connection["Service"]) =>
    read(connection, (client) =>
      getLibraries(client)
        .filter((library) => library.type === "group")
        .map((library) => library.groupID),
    );

  it.effect(
    "names a storage problem in the status when the replica cannot read its libraries at the open",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const kept = keptEngine(memoryEngine);
        const engine = Effect.succeed(kept.engine);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { connection } = yield* source(api, { engine });
            yield* connection.refresh;
            yield* read(connection, (client) => {
              client.run(
                "alter table replicaSyncLibraries rename to librariesAway",
              );
              client.run(
                "create table replicaSyncLibraries (unrelated integer)",
              );
            });
          }),
        );
        const release = api.api.hold(
          (request) => request.path === "/keys/current",
        );
        const { sync } = yield* source(api, { engine });
        const status = yield* sync.status;
        expect(status).toMatchObject({
          state: "degraded",
          problem: {
            _tag: "storage",
            message: stringContaining("could not read its last commit"),
          },
        });
        release();
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a group whose removal is staged in the status until the apply commits",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const seen: number[][] = [];
        let probe: Effect.Effect<void> = Effect.void;
        const { connection, sync } = yield* source(api, {
          slicing: { sliceMillis: 0 },
          betweenSlices: Effect.suspend(() => probe),
        });
        yield* connection.refresh;
        const groups = (status: { libraries: WebSyncStatus["libraries"] }) =>
          status.libraries.flatMap((entry) =>
            entry.library.type === "group" ? [entry.library.id] : [],
          );
        probe = Effect.map(sync.status, (status) => {
          seen.push(groups(status));
        });
        api.api.addKey(
          api.key,
          { user: { library: true }, groups: {} },
          ACCOUNT,
        );
        for (const key of ["MAIN2345", "RELA2345"])
          api.api
            .library({ type: "user", id: 42 })
            .updateItem(key, { title: `Without the group ${key}` });
        yield* connection.refresh;
        probe = Effect.void;
        expect(seen.length).toBeGreaterThan(0);
        for (const during of seen) expect(during).toEqual([900]);
        const statusResult = yield* sync.status;
        expect(groups(statusResult)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "applies no staged pass of a group that the key no longer reads",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const personalOnly = { user: { library: true }, groups: {} };
        api.api.addKey(api.key, personalOnly, ACCOUNT);
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const engine = Effect.succeed(keptEngine(memoryEngine).engine);
        yield* stopBeforeCommit(api, engine, READ_ALL_ACCESS);
        api.api.addKey(api.key, personalOnly, ACCOUNT);
        const { connection } = yield* source(api, { engine });
        yield* connection.refresh;
        const groups = yield* groupsOf(connection);
        expect(groups).toEqual([]);
        const stagingResult = yield* staging(connection, { complete: true });
        expect(stagingResult).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a group that the key reads again after its removal was staged",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const engine = Effect.succeed(keptEngine(memoryEngine).engine);
        yield* stopBeforeCommit(api, engine, {
          user: { library: true },
          groups: {},
        });
        api.api.addKey(api.key, READ_ALL_ACCESS, ACCOUNT);
        const { connection } = yield* source(api, { engine });
        yield* connection.refresh;
        const groups = yield* groupsOf(connection);
        expect(groups).toEqual([900]);
        const stagingResult = yield* staging(connection, { complete: true });
        expect(stagingResult).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "sends changed when a sync renames a group and changes no item, so Library Scope reads the new name",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, events } = yield* source(api);
        yield* connection.refresh;
        const library = api.api.groups.get(900)!;
        const before = library.group!;
        library.group = {
          ...before,
          version: before.version + 1,
          data: { ...before.data, name: "Renamed Group" },
        };
        events.length = 0;

        yield* connection.refresh;

        const libraryNames = yield* read(connection, (client) =>
          getLibraries(client).map((entry) => entry.name),
        );
        expect(libraryNames).toContain("Renamed Group");
        expect(tags(events)).toEqual([
          "refreshing:true",
          "changed",
          "refreshing:false",
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "stores a new account name in a sync with no library change, and keeps no staged account row",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, events } = yield* source(api);
        yield* connection.refresh;
        api.api.addKey(api.key, READ_ALL_ACCESS, {
          ...ACCOUNT,
          username: "renamed reader",
        });
        events.length = 0;
        yield* connection.refresh;
        const stagingResult = yield* staging(connection, { complete: true });
        expect(stagingResult).toEqual([]);
        const usernameRow = yield* read(connection, (client) =>
          client.get<{ value: string }>(
            "select value from settings where setting = 'account' and key = 'username'",
          ),
        );
        expect(usernameRow).toEqual({ value: "renamed reader" });
        expect(tags(events)).toEqual(["refreshing:true", "refreshing:false"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps one open of the replica file across syncs, with file-backed temporary storage",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const kept = keptEngine(memoryEngine);
        const { connection } = yield* source(api, {
          engine: Effect.succeed(kept.engine),
        });
        for (const title of ["One", "Two", "Three"]) {
          api.api
            .library({ type: "user", id: 42 })
            .updateItem("MAIN2345", { title });
          yield* connection.refresh;
        }
        const lastTitle = yield* read(connection, (client) => titleOf(client));
        expect(lastTitle).toBe("Three");
        expect(kept.opens()).toBe(1);
        const tempStore = yield* read(connection, (client) =>
          client.get<{ temp_store: number }>("pragma temp_store"),
        );
        expect(tempStore).toEqual({ temp_store: 1 });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the database generation across a sync of the same replica, and changes it when the replica is removed",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api);
        yield* connection.refresh;
        const generation = () =>
          read(connection, (client) => connection.databaseGeneration(client));
        const first = yield* generation();
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed" });
        yield* connection.refresh;
        const generationResult = yield* generation();
        expect(generationResult).toBe(first);
        const borrowResult = yield* Effect.scoped(
          Effect.flatMap(connection.borrow, (client) =>
            connection.identity(client),
          ),
        );
        expect(borrowResult).toMatchObject({ kind: "web-api" });
        yield* Effect.andThen(
          sync.removeReplica,
          Effect.forkChild(Effect.ignore(connection.refresh), {
            startImmediately: true,
          }),
        );
        const nextGeneration = yield* generation();
        expect(nextGeneration).not.toBe(first);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "closes the replica and deletes its files at a removal, so no empty replica stays until the next sync",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const folder = yield* Effect.acquireRelease(
          Effect.sync(() =>
            mkdtempSync(join(tmpdir(), "zotlit-replica-removal-")),
          ),
          (made) =>
            Effect.sync(() => rmSync(made, { recursive: true, force: true })),
        );
        const { connection, sync } = yield* source(api, {
          driver: Effect.succeed(nodeReplicaDriver(folder)),
        });
        yield* connection.refresh;
        yield* sync.removeReplica;
        expect(readdirSync(folder)).toEqual([]);
        yield* connection.refresh;
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "removes the replica, reports loading, and builds it again in the same file",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const kept = keptEngine(memoryEngine);
        const { connection, events, sync } = yield* source(api, {
          engine: Effect.succeed(kept.engine),
        });
        const before = yield* read(connection, (client) =>
          client.get<{ value: string }>(
            "select value from settings where setting = 'account' and key = 'localUserKey'",
          ),
        );
        events.length = 0;
        yield* Effect.andThen(
          sync.removeReplica,
          Effect.forkChild(Effect.ignore(connection.refresh), {
            startImmediately: true,
          }),
        );
        expect(tags(events)[0]).toBe("state:loading");
        const after = yield* read(connection, (client) => ({
          title: titleOf(client),
          localUserKey: client.get<{ value: string }>(
            "select value from settings where setting = 'account' and key = 'localUserKey'",
          ),
        }));
        expect(after.title).toBe("Main Study");
        expect(after.localUserKey).not.toEqual(before);
        expect(kept.opens()).toBe(2);
        expect((yield* sync.status).state).toBe("ready");
        const stagingResult = yield* staging(connection, { complete: true });
        expect(stagingResult).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a reader that waits at the gate during a removal read the rebuilt replica",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync, until } = yield* source(api, {
          holdBack: "500 millis",
        });
        yield* connection.refresh;
        const before = yield* read(connection, (client) => client);
        const pin = yield* Scope.make();
        yield* Scope.provide(connection.borrow, pin);
        const removing = yield* Effect.forkChild(
          Effect.andThen(
            sync.removeReplica,
            Effect.forkChild(Effect.ignore(connection.refresh), {
              startImmediately: true,
            }),
          ),
        );
        yield* until(
          Effect.map(sync.status, (status) => status.waitingForReaders),
        );
        const waiting = yield* Effect.forkChild(
          read(connection, (client) => ({
            same: client === before,
            title: titleOf(client),
          })),
          { startImmediately: true },
        );
        yield* Scope.close(pin, Exit.void);
        yield* Fiber.join(removing);
        const waitingResult = yield* Fiber.join(waiting);
        expect(waitingResult).toEqual({
          same: false,
          title: "Main Study",
        });
        expect((yield* sync.status).state).toBe("ready");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "builds the replica again when a sync starts while a removal waits for readers",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync, until } = yield* source(api);
        yield* connection.refresh;
        const pin = yield* Scope.make();
        yield* Scope.provide(connection.borrow, pin);
        const removing = yield* Effect.forkChild(
          Effect.andThen(
            sync.removeReplica,
            Effect.forkChild(Effect.ignore(connection.refresh), {
              startImmediately: true,
            }),
          ),
        );
        yield* until(
          Effect.map(sync.status, (status) => status.waitingForReaders),
        );
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed while removing" });
        const refreshing = yield* Effect.forkChild(
          Effect.result(connection.refresh),
          { startImmediately: true },
        );
        yield* Scope.close(pin, Exit.void);
        yield* Fiber.join(removing);
        expect((yield* Fiber.join(refreshing))._tag).toBe("Success");
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Changed while removing");
        yield* until(
          Effect.map(sync.status, (status) => status.state === "ready"),
        );
      }).pipe(Effect.scoped),
  );

  it.effect("fails each read when every library fails in the first build", () =>
    Effect.gen(function* () {
      const api = seeded();
      api.api.inject({
        match: (request) =>
          (request.path.startsWith("/users/42/") &&
            !request.path.startsWith("/users/42/groups")) ||
          request.path.startsWith("/groups/900"),
        times: 1000,
        answer: { status: 400, body: "Bad request" },
      });
      const { connection, sync } = yield* source(api);
      const error = yield* Effect.flip(read(connection, titleOf));
      expect(error).toBeInstanceOf(DbUnavailable);
      const status = yield* sync.status;
      expect(status).toMatchObject({
        state: "degraded",
        problem: { _tag: "libraries-failed" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "downloads nothing for a key of an account other than the consented one, also into an empty replica",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const other = "otheraccountkey00000000b";
        api.api.addKey(other, READ_ALL_ACCESS, {
          userID: 99,
          username: "someone else",
        });
        const { connection, sync } = yield* source(api, {
          initial: webApiConfig(other, { consentedUserID: 42 }),
        });
        yield* Effect.ignore(connection.refresh);
        const status = yield* sync.status;
        expect(status.problem).toMatchObject({
          _tag: "account-changed",
          consentedUserID: 42,
          keyUserID: 99,
        });
        expect(
          api.api.requests.filter((request) => request.path.includes("/items")),
        ).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "decides a key of another account from the key check alone, before it asks for any group",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const other = "otheraccountkey00000000c";
        api.api.addKey(
          other,
          { user: { library: false }, groups: { all: { library: true } } },
          { userID: 99, username: "someone else" },
        );
        api.api.inject({
          match: (request) => request.path === "/users/99/groups",
          times: 100,
          answer: { status: 400, body: "Bad request" },
        });
        const { connection, sync } = yield* source(api, {
          initial: webApiConfig(other, { consentedUserID: 42 }),
        });
        yield* Effect.ignore(connection.refresh);
        expect((yield* sync.status).problem).toMatchObject({
          _tag: "account-changed",
          keyUserID: 99,
        });
        expect(
          api.api.requests.filter((request) =>
            request.path.startsWith("/users/99/groups"),
          ),
        ).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lists the groups before a language rebuild, and keeps the replica when the list fails",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api);
        yield* connection.refresh;
        api.api.inject({
          match: (request) => request.path === "/users/42/groups",
          times: 100,
          answer: { status: 400, body: "Bad request" },
        });
        yield* connection.configure(
          webApiConfig(api.key, { zoteroLocale: "en-GB" }),
        );
        yield* Effect.ignore(connection.refresh);
        expect((yield* sync.status).problem?._tag).toBe("protocol");
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "asks for an unchanged library with the key check, the group list and one settings request each",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection } = yield* source(api);
        yield* connection.refresh;
        const before = api.api.requests.length;
        yield* connection.refresh;
        expect(
          api.api.requests.slice(before).map((request) => request.path),
        ).toEqual([
          "/keys/current",
          "/users/42/groups",
          "/users/42/settings",
          "/groups/900/settings",
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports a key of another account as a typed state, keeps the replica, and replaces it only when the configuration names the new account",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync, until } = yield* source(api);
        yield* connection.refresh;
        const other = "otheraccountkey00000000a";
        api.api.addKey(other, READ_ALL_ACCESS, {
          userID: 99,
          username: "someone else",
        });
        yield* connection.configure(webApiConfig(other));
        yield* until(
          Effect.map(sync.status, (status) => status.problem !== null),
        );
        const statusResult = yield* sync.status;
        expect(statusResult).toMatchObject({
          state: "ready",
          problem: {
            _tag: "account-changed",
            storedUserID: 42,
            keyUserID: 99,
          },
        });
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        yield* Effect.andThen(
          sync.removeReplica,
          Effect.forkChild(Effect.ignore(connection.refresh), {
            startImmediately: true,
          }),
        );
        yield* Effect.ignore(connection.refresh);
        expect((yield* sync.status).problem?._tag).toBe("account-changed");
        yield* connection.configure(
          webApiConfig(other, { consentedUserID: 99 }),
        );
        yield* Effect.ignore(connection.refresh);
        expect((yield* sync.status).problem?._tag).not.toBe("account-changed");
        const left = yield* Effect.result(
          read(connection, (client) => titleOf(client) ?? null),
        );
        expect(left._tag === "Failure" || left.success === null).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "fails a removal when the storage engine did not load at start, so the stored data is not reported as removed",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const kept = keptEngine(memoryEngine);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { connection } = yield* source(api, {
              engine: Effect.succeed(kept.engine),
            });
            yield* connection.refresh;
          }),
        );
        let loads = 0;
        const { sync } = yield* source(api, {
          engine: Effect.suspend(() =>
            ++loads === 1
              ? Effect.fail(
                  DbUnavailable.make({ message: "The engine did not load" }),
                )
              : Effect.succeed(kept.engine),
          ),
        });
        const removed = yield* Effect.exit(sync.removeReplica);
        const after = yield* sync.status;
        expect(Exit.isFailure(removed) || after.libraries.length === 0).toBe(
          true,
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports a storage that does not load as degraded and fails each read",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api, {
          engine: Effect.fail(
            DbUnavailable.make({ message: "Missing required OPFS APIs." }),
          ),
        });
        const error = yield* Effect.flip(read(connection, titleOf));
        expect(error).toMatchObject({
          _tag: "DbUnavailable",
          message: "Missing required OPFS APIs.",
        });
        expect((yield* sync.status).state).toBe("degraded");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "prints no API key in a log, an error, an event or the status of a failed configure and sync",
    () =>
      Effect.gen(function* () {
        using logs = captureLogRecords();
        const api = seeded();
        const { connection, events, sync } = yield* source(api);
        yield* connection.refresh;
        const revoked = "revokedkey000000000000ab";
        yield* connection.configure(webApiConfig(revoked));
        const failure = yield* Effect.flip(connection.refresh);
        api.api.inject({
          match: (request) => request.path === "/keys/current",
          answer: { status: 400, body: `key ${api.key}` },
        });
        yield* connection.configure(webApiConfig(api.key));
        const second = yield* Effect.flip(connection.refresh);
        const eventsJson = JSON.stringify(events);
        const status = yield* sync.status;
        const everything = [
          textOf(logs.records),
          eventsJson,
          JSON.stringify(status),
          String(failure),
          JSON.stringify(failure),
          String(second),
          JSON.stringify(second),
          JSON.stringify(api.api.requests),
        ].join("\n");
        expect(logs.records.length).toBeGreaterThan(0);
        expect(everything).not.toContain(revoked);
        expect(everything).not.toContain(api.key);
      }).pipe(Effect.scoped),
  );

  const storedDate = (client: ZoteroDatabase) =>
    client.get<{ value: string }>(
      `select v.value from items i
        join itemData d on d.itemID = i.itemID
        join fieldsCombined f on f.fieldID = d.fieldID
        join itemDataValues v on v.valueID = d.valueID
        where i.key = 'MAIN2345' and f.fieldName = 'date'`,
    )?.value;

  it.effect(
    "reads a free-text date in the order of the configured Zotero language",
    () =>
      Effect.gen(function* () {
        const stored: Record<string, string | undefined> = {};
        for (const zoteroLocale of ["en-US", "en-GB", undefined]) {
          const api = seeded();
          api.api
            .library({ type: "user", id: 42 })
            .updateItem("MAIN2345", { date: "01/02/2020" });
          const { connection } = yield* source(api, {
            initial: webApiConfig(
              api.key,
              zoteroLocale ? { zoteroLocale } : {},
            ),
          });
          stored[zoteroLocale ?? "absent"] = yield* read(
            connection,
            storedDate,
          );
        }
        expect(stored).toEqual({
          "en-US": "2020-01-02 01/02/2020",
          "en-GB": "2020-02-01 01/02/2020",
          absent: "2020-01-02 01/02/2020",
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the replica readable in its recorded language while a language rebuild builds a second file, keeps all of it when one library fails, and serves the second file from one swap when every library downloads",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { date: "01/02/2020" });
        const { connection, sync, events } = yield* source(api);
        yield* connection.refresh;
        const libraryIDs = () =>
          read(connection, (client) =>
            getLibraries(client).map((library) => library.libraryID),
          );
        const before = { libraries: yield* libraryIDs() };
        expect(before.libraries).toHaveLength(2);
        const enUsDate = yield* read(connection, storedDate);
        expect(enUsDate).toBe("2020-01-02 01/02/2020");
        api.api.inject({
          match: (request) => request.path === "/groups/900/settings",
          answer: { status: 400, body: "Bad request" },
        });
        const built = events.length;

        yield* connection.configure(
          webApiConfig(api.key, { zoteroLocale: "en-GB" }),
        );
        yield* Effect.ignore(connection.refresh);

        const status = yield* sync.status;
        expect(status).toMatchObject({
          state: "ready",
          zoteroLocale: "en-US",
          problem: { _tag: "libraries-failed" },
        });
        expect((yield* sync.status).libraries).toHaveLength(2);
        const libraryIDsResult = yield* libraryIDs();
        expect(libraryIDsResult).toEqual(before.libraries);
        const keptDate = yield* read(connection, storedDate);
        expect(keptDate).toBe("2020-01-02 01/02/2020");

        yield* connection.refresh;

        const refreshedStatus = yield* sync.status;
        expect(refreshedStatus).toMatchObject({
          state: "ready",
          zoteroLocale: "en-GB",
          problem: null,
        });
        const enGbDate = yield* read(connection, storedDate);
        expect(enGbDate).toBe("2020-02-01 01/02/2020");
        const libraryIDsAfter = yield* libraryIDs();
        expect(libraryIDsAfter).toEqual(before.libraries);
        expect(tags(events.slice(built))).not.toContain("state:loading");
        expect(tags(events.slice(built))).toContain("changed");
        const stagingResult = yield* staging(connection, { complete: true });
        expect(stagingResult).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "removes the second file of a language rebuild that stopped when the language returns, and syncs the served replica",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const kept = keptEngine(memoryEngine);
        const { connection, sync } = yield* source(api, {
          engine: Effect.succeed(kept.engine),
        });
        yield* connection.refresh;
        const files = () =>
          REPLICA_FILES.filter((file) => kept.engine.has(file));
        api.api.inject({
          match: (request) => request.path === "/groups/900/settings",
          answer: { status: 400, body: "Bad request" },
        });
        yield* connection.configure(
          webApiConfig(api.key, { zoteroLocale: "en-GB" }),
        );
        yield* Effect.ignore(connection.refresh);
        expect(files()).toEqual([...REPLICA_FILES]);

        api.api.library({ type: "user", id: 42 }).updateItem("MAIN2345", {
          title: "Read after the language returned",
        });
        yield* connection.configure(
          webApiConfig(api.key, { zoteroLocale: "en-US" }),
        );
        yield* connection.refresh;

        expect(files()).toEqual([REPLICA_FILES[0]]);
        const status = yield* sync.status;
        expect(status).toMatchObject({
          state: "ready",
          zoteroLocale: "en-US",
          problem: null,
        });
        const title = yield* read(
          connection,
          (client) =>
            client.get<{ value: string }>(
              `select v.value from items i
                  join itemData d on d.itemID = i.itemID
                  join fieldsCombined f on f.fieldID = d.fieldID
                  join itemDataValues v on v.valueID = d.valueID
                  where i.key = 'MAIN2345' and f.fieldName = 'title'`,
            )?.value,
        );
        expect(title).toBe("Read after the language returned");
      }).pipe(Effect.scoped),
  );

  const REBUILD_KEYS = ["MAIN2345", "RELA2345", "RELB2345"];

  const libraryVersion = (client: ZoteroDatabase) => ({
    itemIDs: Object.fromEntries(
      client
        .all<{ key: string; itemID: number }>(
          `select key, itemID from items
            where key in ('MAIN2345', 'RELA2345', 'RELB2345') order by key`,
        )
        .map(({ key, itemID }) => [key, itemID]),
    ),
    date: storedDate(client),
  });

  const rebuildReads = (
    context: Context.Context<Connection | WebLibrarySync>,
    queryJobs?: QueryJobRunner,
  ) =>
    makeInProcessClient({
      snapshotRevision,
      itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
      ...(queryJobs && { queryJobs }),
    }).pipe(
      Effect.provideContext(context),
      Effect.provide(layerAbsentFileSystem),
    );

  const OLD_VERSION = {
    itemIDs: { MAIN2345: 1, RELA2345: 2, RELB2345: 3 },
    date: "2020-01-02 01/02/2020",
  };
  const NEW_VERSION = {
    itemIDs: { MAIN2345: 1, RELB2345: 2 },
    date: "2020-02-01 01/02/2020",
  };

  it.effect(
    "keeps a Snapshot pinned before a language rebuild on the old replica: the commit waits for the Snapshot to end, its reads answer the old item keys, and the next reads answer the new replica",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const library = api.api.library({ type: "user", id: 42 });
        library.updateItem("MAIN2345", { date: "01/02/2020" });
        const { context, connection, sync, events, until } = yield* source(api);
        const reads = yield* rebuildReads(context);
        yield* connection.refresh;
        const versionOf = (snapshot?: SnapshotId) =>
          Effect.map(
            reads.ItemsByIndexedKeys({
              indexedKeys: REBUILD_KEYS,
              ...(snapshot && { snapshot }),
            }),
            (items) => ({
              itemIDs: Object.fromEntries(
                [...items].map(([key, item]) => [key, item.itemID]),
              ),
              date: (
                items.get("MAIN2345")?.fields as
                  | { readonly date?: string }
                  | undefined
              )?.date,
            }),
          );
        const version = yield* versionOf();
        expect(version).toEqual(OLD_VERSION);
        const servedBefore = yield* read(connection, (client) => client);
        const pin = yield* Scope.make();
        const pull = yield* Stream.toPull(reads.Snapshot()).pipe(
          Scope.provide(pin),
        );
        const [snapshot] = yield* pull;
        library.deleteItem("RELA2345");
        events.length = 0;

        yield* connection.configure(
          webApiConfig(api.key, { zoteroLocale: "en-GB" }),
        );
        const { pushed, until: waited } = yield* pushedProgress(sync);
        const rebuilding = yield* Effect.forkChild(connection.refresh);
        yield* until(
          Effect.map(sync.status, (status) => status.waitingForReaders),
        );
        yield* TestClock.adjust(HOLD_BACK);
        yield* waited(() =>
          pushed.some(
            (progress) => progress !== null && progress.phase === "waiting",
          ),
        );

        const snapshotVersion = yield* versionOf(snapshot);
        expect(snapshotVersion).toEqual(OLD_VERSION);
        const statusResult = yield* sync.status;
        expect(statusResult).toMatchObject({ zoteroLocale: "en-US" });
        expect(tags(events)).not.toContain("changed");

        yield* Scope.close(pin, Exit.void);
        yield* Fiber.join(rebuilding);

        const rebuiltStatus = yield* sync.status;
        expect(rebuiltStatus).toMatchObject({
          zoteroLocale: "en-GB",
          problem: null,
        });
        expect(tags(events)).toContain("changed");
        const currentVersion = yield* versionOf();
        expect(currentVersion).toEqual(NEW_VERSION);
        const servedAfter = yield* read(connection, (client) => client);
        expect(servedAfter).not.toBe(servedBefore);
        const error = yield* Effect.flip(reads.Libraries({ snapshot }));
        expect(error).toBeInstanceOf(SnapshotExpired);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "streams a Query Answer that runs across a language rebuild from one replica: the commit waits for the stream, and the next answer reads the new replica",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const library = api.api.library({ type: "user", id: 42 });
        library.updateItem("MAIN2345", { date: "01/02/2020" });
        const started = yield* Deferred.make<void>();
        const proceed = yield* Deferred.make<void>();
        const queryJobs: QueryJobRunner = {
          run: () =>
            cannotFail(
              "This test streams the answer and never runs the job",
              new Error("not run in this test"),
            ),
          answer: (job, { client }) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const first = libraryVersion(client);
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(proceed);
                return Stream.make({
                  _tag: "Head" as const,
                  summary: {
                    command: job.command,
                    first,
                    last: libraryVersion(client),
                  },
                });
              }),
            ),
          cancelled: (job) => ({ command: job.command }),
        };
        const { context, connection, sync, events, until } = yield* source(api);
        const reads = yield* rebuildReads(context, queryJobs);
        yield* connection.refresh;
        const job = { id: "across-the-rebuild", command: "zotlit:query" };
        const running = yield* Effect.forkChild(
          Stream.runCollect(reads.QueryAnswer({ job })),
          { startImmediately: true },
        );
        yield* Deferred.await(started);
        library.deleteItem("RELA2345");
        events.length = 0;

        yield* connection.configure(
          webApiConfig(api.key, { zoteroLocale: "en-GB" }),
        );
        const { pushed, until: waited } = yield* pushedProgress(sync);
        const rebuilding = yield* Effect.forkChild(connection.refresh);
        yield* until(
          Effect.map(sync.status, (status) => status.waitingForReaders),
        );
        yield* TestClock.adjust(HOLD_BACK);
        yield* waited(() =>
          pushed.some(
            (progress) => progress !== null && progress.phase === "waiting",
          ),
        );
        const whileRunning = {
          status: yield* sync.status,
          events: tags(events),
        };

        yield* Deferred.succeed(proceed, undefined);
        const runningResult = yield* Fiber.join(running);
        expect(runningResult).toEqual([
          {
            _tag: "Head",
            summary: {
              command: "zotlit:query",
              first: OLD_VERSION,
              last: OLD_VERSION,
            },
          },
        ]);
        expect(whileRunning.status).toMatchObject({ zoteroLocale: "en-US" });
        expect(whileRunning.events).not.toContain("changed");
        yield* Fiber.join(rebuilding);

        const statusResult = yield* sync.status;
        expect(statusResult).toMatchObject({
          zoteroLocale: "en-GB",
          problem: null,
        });
        expect(tags(events)).toContain("changed");
        const items = yield* Stream.runCollect(
          reads.QueryAnswer({ job: { ...job, id: "after-the-rebuild" } }),
        );
        expect(items).toEqual([
          {
            _tag: "Head",
            summary: {
              command: "zotlit:query",
              first: NEW_VERSION,
              last: NEW_VERSION,
            },
          },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "removes the replica with no sync when no rebuild is asked, and builds it again on the next refresh",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api);
        yield* connection.refresh;
        const before = api.api.requests.length;
        yield* sync.removeReplica;
        expect(api.api.requests.length).toBe(before);
        const status = yield* sync.status;
        expect(status).toMatchObject({
          syncing: false,
          libraries: [],
        });
        yield* connection.refresh;
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "names the online library with no account during a first build, without a wait for the build",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const context = yield* Layer.build(
          Layer.merge(
            mobileWebApiSource(api, { holdBack: HOLD_BACK }),
            layerAbsentFileSystem,
          ),
        );
        const connection = Context.get(context, Connection);
        const sync = Context.get(context, WebLibrarySync);
        const reads = yield* makeInProcessClient({
          snapshotRevision,
          itemSearch: layerFullTextItemSearch({
            slipTerms: 8,
          }),
        }).pipe(Effect.provideContext(context));
        yield* connection.refresh;
        const sourceIdentity = yield* reads.SourceIdentity({});
        expect(sourceIdentity).toEqual({
          kind: "web-api",
          id: "web-api:42",
          userID: 42,
          username: "reader",
        });
        const release = api.api.hold(
          (request) => request.path === "/keys/current",
        );
        yield* Effect.andThen(
          sync.removeReplica,
          Effect.forkChild(Effect.ignore(connection.refresh), {
            startImmediately: true,
          }),
        );
        const unsyncedIdentity = yield* reads.SourceIdentity({});
        expect(unsyncedIdentity).toEqual({
          kind: "web-api",
          id: "web-api:unsynced",
          userID: null,
          username: null,
        });
        release();
        yield* connection.refresh;
        const syncedIdentity = yield* reads.SourceIdentity({});
        expect(syncedIdentity).toMatchObject({
          id: "web-api:42",
        });
      }).pipe(Effect.scoped),
  );
});

const itemRequests = (api: SeededApi, path: string) =>
  api.api.requests.filter(
    (request) => request.path === path && request.query.itemKey !== undefined,
  ).length;

const stopRunning = (sync: WebLibrarySync["Service"]) =>
  Effect.flatMap(sync.status, (status) =>
    sync.stopSync(status.syncId ?? Number.NaN),
  );

const pushedProgress = (sync: WebLibrarySync["Service"]) =>
  Effect.gen(function* () {
    const pushed: WebSyncStatus["progress"][] = [];
    const pushes = yield* counter;
    yield* Stream.runForEach(sync.progress, (progress) =>
      Effect.andThen(
        Effect.sync(() => pushed.push(progress)),
        pushes.bump,
      ),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    return { pushed, until: pushes.until };
  });

describe("the request width of the Web API source", () => {
  it.effect.each([
    { objectsPerRequest: 100, most: 100 },
    { objectsPerRequest: undefined, most: 50 },
  ])(
    "fetches $most keys in one request at 64 MiB for objectsPerRequest $objectsPerRequest",
    ({ objectsPerRequest, most }) =>
      Effect.gen(function* () {
        const api = seeded();
        for (let index = 0; index < 150; index++)
          api.api.user.putItem({
            key: `MANY${String(index).padStart(4, "0")}`,
            itemType: "journalArticle",
          });
        const { connection } = yield* source(api, {
          budgetBytes: 64 * 1024 ** 2,
          objectsPerRequest,
        });
        yield* connection.refresh;
        const widths = api.api.requests
          .filter((request) => request.query.itemKey !== undefined)
          .map((request) => request.query.itemKey!.split(",").length);
        expect(Math.max(...widths)).toBe(most);
      }).pipe(Effect.scoped),
  );
});

describe("the progress and the stop of a sync", () => {
  it.effect(
    "pushes the progress of a sync: the download sums the objects of all libraries, then the apply, then none",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api);
        yield* connection.refresh;
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed in the personal library" });
        api.api
          .library({ type: "group", id: 900 })
          .updateItem("GRPITEMS", { title: "Changed in the group" });
        const { pushed, until } = yield* pushedProgress(sync);
        yield* connection.refresh;
        yield* until(
          () =>
            pushed.at(-1) === null &&
            pushed.some((progress) => progress?.phase === "apply"),
        );
        const download = pushed.filter(
          (progress) => progress !== null && progress.phase === "download",
        );
        expect(download.at(-1)).toEqual({
          phase: "download",
          done: 2,
          total: 2,
        });
        expect(download.at(0)).toMatchObject({ total: null });
        expect(
          download.flatMap((progress) =>
            progress.phase === "download" && progress.total !== null
              ? [progress.total]
              : [],
          ),
        ).toSatisfy((totals: number[]) => totals.every((total) => total === 2));
        expect(pushed).toContainEqual({ phase: "apply", done: 2, total: 2 });
        expect(pushed).not.toContainEqual({ phase: "waiting" });
        expect(pushed.indexOf(download.at(-1)!)).toBeLessThan(
          pushed.findIndex(
            (progress) => progress !== null && progress.phase === "apply",
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "knows the download total once each library has counted, with zero for a library that has no change",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api);
        yield* connection.refresh;
        api.api
          .library({ type: "group", id: 900 })
          .updateItem("GRPITEMS", { title: "Changed only in the group" });
        const release = api.api.hold(
          (request) =>
            request.path === "/groups/900/items" &&
            request.query.itemKey !== undefined,
        );
        yield* Effect.addFinalizer(() => Effect.sync(release));
        const { pushed, until } = yield* pushedProgress(sync);
        const refreshing = yield* Effect.forkChild(connection.refresh);
        yield* requested(api, () => itemRequests(api, "/groups/900/items") > 0);
        yield* until(() =>
          pushed.some(
            (progress) =>
              progress?.phase === "download" && progress.total !== null,
          ),
        );
        const known = pushed.filter(
          (progress) =>
            progress?.phase === "download" && progress.total !== null,
        );
        expect(known[0]).toEqual({ phase: "download", done: 0, total: 1 });
        expect(
          known.every(
            (progress) =>
              progress?.phase === "download" && progress.total === 1,
          ),
        ).toBe(true);
        release();
        yield* Fiber.join(refreshing);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "forgets the count of a library whose pass starts again, so a total never grows after it was known",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        api.api.addKey(api.key, {
          user: { library: true, notes: true, files: true, write: false },
        });
        const { connection, sync, sleeping, until } = yield* source(api);
        yield* connection.refresh;
        const personal = api.api.library({ type: "user", id: 42 });
        personal.updateItem("MAIN2345", {
          title: "Changed before the restart",
        });
        const release = api.api.hold(
          (request) => request.path === "/users/42/deleted",
        );
        yield* Effect.addFinalizer(() => Effect.sync(release));
        const deletions = () =>
          api.api.requests.filter(
            (request) => request.path === "/users/42/deleted",
          ).length;
        const before = deletions();
        const { pushed } = yield* pushedProgress(sync);
        const refreshing = yield* Effect.forkChild(connection.refresh);
        yield* requested(api, () => deletions() > before);
        personal.updateItem("RELA2345", { title: "Changed during the pass" });
        release();
        yield* until(() => sleeping.includes(2000));
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(refreshing);
        const totals = pushed.flatMap((progress) =>
          progress?.phase === "download" ? [progress.total] : [],
        );
        const firstKnown = totals.indexOf(1);
        const secondKnown = totals.indexOf(2);
        expect(firstKnown).toBeGreaterThanOrEqual(0);
        expect(secondKnown).toBeGreaterThan(firstKnown);
        expect(totals.slice(firstKnown, secondKnown)).toContain(null);
        expect(totals.slice(secondKnown).every((total) => total === 2)).toBe(
          true,
        );
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Changed before the restart");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "pushes the wait of the apply while a reader holds a borrow past the hold-back",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync, until: holds } = yield* source(api);
        yield* connection.refresh;
        const pin = yield* Scope.make();
        yield* Scope.provide(connection.borrow, pin);
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed while a task reads" });
        const { pushed, until } = yield* pushedProgress(sync);
        const refreshing = yield* Effect.forkChild(connection.refresh);
        yield* holds(
          Effect.map(sync.status, (status) => status.waitingForReaders),
        );
        yield* TestClock.adjust(HOLD_BACK);
        yield* until(() =>
          pushed.some(
            (progress) => progress !== null && progress.phase === "waiting",
          ),
        );
        expect((yield* sync.status).progress).toEqual({ phase: "waiting" });
        yield* Scope.close(pin, Exit.void);
        yield* Fiber.join(refreshing);
        expect(pushed.at(-1)).toBeNull();
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Changed while a task reads");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "stops the first build during the download: a waiting borrow fails, the staged objects stay, and the next sync downloads only the rest",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const release = api.api.hold(
          (request) =>
            request.path === "/groups/900/items" &&
            request.query.itemKey !== undefined,
        );
        const { connection, sync, until } = yield* source(api);
        const waiting = yield* Effect.forkChild(
          Effect.exit(read(connection, (client) => titleOf(client))),
          { startImmediately: true },
        );
        yield* requested(api, () => itemRequests(api, "/groups/900/items") > 0);
        const running = yield* stopRunning(sync);
        expect(running).toBe(true);
        const read1 = yield* Fiber.join(waiting);
        expect(Exit.isFailure(read1)).toBe(true);
        expect(
          Exit.isFailure(read1) ? Cause.squash(read1.cause) : null,
        ).toBeInstanceOf(DbUnavailable);
        yield* until(Effect.map(sync.status, (status) => !status.syncing));
        const statusResult = yield* sync.status;
        expect(statusResult).toMatchObject({
          state: "degraded",
          progress: null,
          problem: { _tag: "stopped" },
        });
        release();
        const personal = itemRequests(api, "/users/42/items");
        const group = itemRequests(api, "/groups/900/items");
        yield* connection.refresh;
        expect(itemRequests(api, "/users/42/items")).toBe(personal);
        expect(itemRequests(api, "/groups/900/items")).toBeGreaterThan(group);
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        const refreshedStatus = yield* sync.status;
        expect(refreshedStatus).toMatchObject({
          state: "ready",
          problem: null,
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "stops a sync of a served replica during the download: reads keep the last good data, the status names the stop, and the next sync brings the change",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, events, sync } = yield* source(api);
        yield* connection.refresh;
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed before the stop" });
        api.api
          .library({ type: "group", id: 900 })
          .updateItem("GRPITEMS", { title: "Group changed before the stop" });
        const release = api.api.hold(
          (request) =>
            request.path === "/groups/900/items" &&
            request.query.itemKey !== undefined,
        );
        events.length = 0;
        const before = itemRequests(api, "/groups/900/items");
        const refreshing = yield* Effect.forkChild(
          Effect.exit(connection.refresh),
        );
        yield* requested(
          api,
          () => itemRequests(api, "/groups/900/items") > before,
        );
        const { syncId } = yield* sync.status;
        expect(syncId).not.toBeNull();
        const syncResult = yield* sync.stopSync(syncId! - 1);
        expect(syncResult).toBe(false);
        const running = yield* stopRunning(sync);
        expect(running).toBe(true);
        const stopped = yield* Fiber.join(refreshing);
        expect(Exit.isFailure(stopped)).toBe(true);
        release();
        const status = yield* sync.status;
        expect(status).toMatchObject({
          state: "ready",
          syncing: false,
          problem: { _tag: "stopped" },
        });
        expect(tags(events)).not.toContain("changed");
        expect(tags(events)).not.toContain("degraded");
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        const personal = itemRequests(api, "/users/42/items");
        yield* connection.refresh;
        expect(itemRequests(api, "/users/42/items")).toBe(personal + 1);
        const changedTitle = yield* read(connection, (client) =>
          titleOf(client),
        );
        expect(changedTitle).toBe("Changed before the stop");
        expect((yield* sync.status).problem).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the apply running when a stop comes after the apply began",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        let stop: Effect.Effect<void> = Effect.void;
        let stopped = false;
        let confirmed: boolean | null = null;
        const { connection, sync } = yield* source(api, {
          slicing: { sliceMillis: 0 },
          betweenSlices: Effect.suspend(() => {
            if (stopped) return Effect.void;
            stopped = true;
            return stop;
          }),
        });
        stopped = true;
        yield* connection.refresh;
        stopped = false;
        stop = Effect.map(stopRunning(sync), (answer) => {
          confirmed = answer;
        });
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed during the apply" });
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("RELA2345", { title: "Also changed during the apply" });
        yield* connection.refresh;
        expect(stopped).toBe(true);
        expect(confirmed).toBe(false);
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Changed during the apply");
        expect((yield* sync.status).problem).toBeNull();
      }).pipe(Effect.scoped),
  );
});

describe("the file system of the Web Worker root", () => {
  it.effect("reports each path as absent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const exists = yield* fs.exists("/Users/reader/Zotero/storage/paper.pdf");
      expect(exists).toBe(false);
      const error = yield* Effect.flip(fs.readFile("storage:paper.pdf"));
      expect(error).toMatchObject({ reason: { _tag: "NotFound" } });
    }).pipe(Effect.provide(layerAbsentFileSystem)),
  );
});

describe("the readers' caches over the Web API source", () => {
  it.effect(
    "rebuild the search index and the citation lookup with the new client after a sync, and Refresh starts the sync",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const reads = yield* inProcessClient(mobileWebApiSource(api), {
          itemSearch: layerFullTextItemSearch({
            slipTerms: 8,
          }),
        });
        const search = (query: string) =>
          Effect.map(
            reads.SearchItems({ libraryIDs: [1], query, limit: 5 }),
            (hits) => hits.map((hit) => hit.item.key),
          );
        const searchResult = yield* search("Main Study");
        expect(searchResult).toContain("MAIN2345");
        const lookup = (citekey: string) =>
          reads.CitationLookup({ scope: null, citekeys: [citekey] });
        const before = yield* lookup("main2024");
        expect(before.citekeys.get("main2024")).toMatchObject({
          kind: "unique",
        });
        api.api.library({ type: "user", id: 42 }).updateItem("MAIN2345", {
          title: "Renamed Inquiry",
          citationKey: "renamed2024",
          dateModified: "2025-01-01T00:00:00Z",
        });
        const requests = keysRequests(api);
        yield* reads.Refresh();
        expect(keysRequests(api)).toBe(requests + 1);
        const renamedKeys = yield* search("Renamed Inquiry");
        expect(renamedKeys).toContain("MAIN2345");
        const after = yield* lookup("renamed2024");
        expect(after.citekeys.get("renamed2024")).toMatchObject({
          kind: "unique",
        });
        expect(after.revision).not.toBe(before.revision);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a sync apply while the search index holds its built index",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const reads = yield* inProcessClient(mobileWebApiSource(api), {
          itemSearch: layerFullTextItemSearch({
            slipTerms: 8,
          }),
        });
        yield* reads.SearchItems({
          libraryIDs: [1],
          query: "Main",
          limit: 5,
        });
        api.api.library({ type: "user", id: 42 }).updateItem("MAIN2345", {
          title: "Applied Anyway",
          dateModified: "2025-01-01T00:00:00Z",
        });
        yield* reads.Refresh().pipe(Effect.timeout("5 seconds"));
        const hits = yield* reads.SearchItems({
          libraryIDs: [1],
          query: "Applied Anyway",
          limit: 5,
        });
        expect(hits.map((hit) => hit.item.key)).toContain("MAIN2345");
      }).pipe(Effect.scoped),
  );
});

describe("the request pause of the Web API source", () => {
  it.effect(
    "reports the wait from running Fixture controls, then rejects a revoked key and asks for consent to another account",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const other = new FakeZoteroApi({
          userID: 99,
          username: "other-reader",
        });
        const otherKey = "otherfixtureaccount0099";
        other.addKey(otherKey, READ_ALL_ACCESS);
        const server = yield* Effect.acquireRelease(
          Effect.promise(() =>
            startFakeZoteroServer(api.api, { additionalApis: [other] }),
          ),
          (running) => Effect.promise(() => running.close()),
        );
        const { sync, connection, eventually } = yield* source(
          { ...api, fetch: crossOriginFetch(fetch) },
          {
            initial: webApiConfig(api.key, { baseUrl: server.url }),
          },
        );
        yield* connection.refresh;
        for (const operation of [
          "backoff",
          "rate-limit",
          "unavailable",
        ] as const) {
          yield* Effect.promise(() =>
            requestApiControl(server.url, {
              operation,
              key: api.key,
              seconds: 30,
            }),
          );
          const refreshing = yield* Effect.forkChild(connection.refresh, {
            startImmediately: true,
          });
          const waiting = yield* eventually(
            sync.status,
            (status) => status.rateWaitUntil !== undefined,
          );
          const clock = yield* Clock.currentTimeMillis;
          expect(waiting.rateWaitUntil?.epochMilliseconds).toBe(clock + 30_000);
          yield* TestClock.adjust("30 seconds");
          yield* Fiber.join(refreshing);
          expect((yield* sync.status).rateWaitUntil).toBeUndefined();
        }
        yield* Effect.promise(() =>
          requestApiControl(server.url, {
            operation: "revoke-key",
            key: api.key,
          }),
        );
        yield* Effect.ignore(connection.refresh);
        expect((yield* sync.status).problem?._tag).toBe("key-invalid");
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
        yield* connection.configure(
          webApiConfig(otherKey, { baseUrl: server.url }),
        );
        yield* Effect.ignore(connection.refresh);
        expect((yield* sync.status).problem).toMatchObject({
          _tag: "account-changed",
          consentedUserID: 42,
          keyUserID: 99,
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the Backoff deadline of the last answer of a sync for the first request of the next sync",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const clock = yield* Clock.clockWith((current) =>
          Effect.succeed(current),
        );
        let backoff = false;
        let answeredAt = 0;
        const keysSent: number[] = [];
        const { connection, sync, eventually } = yield* source({
          ...api,
          fetch: async (url, init) => {
            if (url.href.includes("/keys/current"))
              keysSent.push(clock.currentTimeMillisUnsafe());
            const response = await api.fetch(url, init);
            if (!backoff || !url.href.includes("/groups/900/settings"))
              return response;
            answeredAt = clock.currentTimeMillisUnsafe();
            const headers = new Headers(response.headers);
            headers.set("Backoff", "300");
            return new Response(
              response.status === 304 ? null : response.body,
              {
                status: response.status,
                headers,
              },
            );
          },
        });
        yield* connection.refresh;
        backoff = true;
        yield* connection.refresh;
        backoff = false;
        const sent = keysSent.length;

        expect((yield* sync.status).rateWaitUntil).toBeUndefined();
        const next = yield* Effect.forkChild(connection.refresh, {
          startImmediately: true,
        });
        const waiting = yield* eventually(
          sync.status,
          (status) => status.rateWaitUntil !== undefined,
        );
        expect(waiting.rateWaitUntil?.epochMilliseconds).toBe(
          answeredAt + 300_000,
        );
        yield* TestClock.adjust("300 seconds");
        yield* Effect.promise(() =>
          api.api.until(() => keysSent.length > sent),
        );

        expect(keysSent[sent]).toBe(answeredAt + 300_000);
        yield* Fiber.join(next);
        expect((yield* sync.status).rateWaitUntil).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  const keyOf = (init: {
    readonly headers: Readonly<Record<string, string>>;
  }) => init.headers["zotero-api-key"];

  it.effect(
    "keeps a 429 wait of one key for that key only, so another key of the same address checks itself at once",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const other = "secondkeyofaccount000042";
        api.api.addKey(other, READ_ALL_ACCESS, ACCOUNT);
        const clock = yield* Clock.clockWith((current) =>
          Effect.succeed(current),
        );
        const otherSent: number[] = [];
        const refused = Deferred.makeUnsafe<void>();
        const { connection } = yield* source({
          ...api,
          fetch: (url, init) => {
            if (url.href.includes("/keys/current") && keyOf(init) === other)
              otherSent.push(clock.currentTimeMillisUnsafe());
            if (url.href.includes("/keys/current") && keyOf(init) === api.key) {
              Deferred.doneUnsafe(refused, Exit.void);
              return Promise.resolve(
                new Response("", {
                  status: 429,
                  headers: { "Retry-After": "3600" },
                }),
              );
            }
            return api.fetch(url, init);
          },
        });
        yield* Deferred.await(refused);
        yield* connection.configure(webApiConfig(other));
        yield* Effect.promise(() => api.api.until(() => otherSent.length > 0));
        expect(otherSent[0]).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the Retry-After of the refusal that ends a throttled sync for the next sync",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const clock = yield* Clock.clockWith((current) =>
          Effect.succeed(current),
        );
        let refusals = 0;
        const keysSent: number[] = [];
        const { connection, sync, events, until, eventually } = yield* source({
          ...api,
          fetch: (url, init) => {
            if (!url.href.includes("/keys/current"))
              return api.fetch(url, init);
            keysSent.push(clock.currentTimeMillisUnsafe());
            if (refusals >= 5) return api.fetch(url, init);
            refusals += 1;
            return Promise.resolve(
              new Response("", {
                status: 429,
                headers: { "Retry-After": refusals === 5 ? "3600" : "0" },
              }),
            );
          },
        });
        for (let attempt = 1; attempt < 5; attempt++) {
          yield* eventually(
            sync.status,
            (status) =>
              status.rateWaitUntil?.epochMilliseconds === attempt * 10_000,
          );
          yield* TestClock.adjust("10 seconds");
        }
        yield* until(() => tags(events).includes("refreshing:false"));
        expect(keysSent).toEqual([0, 10_000, 20_000, 30_000, 40_000]);
        const failed = yield* sync.status;
        expect(failed.problem?._tag).toBe("rate-limited");
        const sent = keysSent.length;
        const next = yield* Effect.forkChild(
          Effect.ignore(connection.refresh),
          {
            startImmediately: true,
          },
        );
        yield* TestClock.adjust("3600 seconds");
        yield* Effect.promise(() =>
          api.api.until(() => keysSent.length > sent),
        );
        expect(keysSent[sent]).toBe(3_640_000);
        yield* Fiber.join(next);
      }).pipe(Effect.scoped),
  );
});

describe("the sync status of the Web API source", () => {
  const failingCheckpoint = Effect.map(
    Effect.promise(() => loadMemoryEngine()),
    (engine) => {
      const driver = wasmReplicaDriver(engine);
      return {
        ...driver,
        open: (file: string) => ({
          ...driver.open(file),
          checkpoint: () => {
            throw new Error("disk I/O error at the checkpoint");
          },
        }),
      };
    },
  );

  it.effect(
    "names a failed checkpoint as a problem of the replica file while the first build stays readable",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api, {
          driver: failingCheckpoint,
        });
        yield* connection.refresh;
        const status = yield* sync.status;
        expect(status).toMatchObject({
          state: "ready",
          problem: null,
          fileProblem: {
            _tag: "storage",
            message: stringContaining("checkpoint"),
          },
        });
        const title = yield* read(connection, (client) => titleOf(client));
        expect(title).toBe("Main Study");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "names a failed checkpoint next to a download that the researcher stops",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { connection, sync } = yield* source(api, {
          driver: failingCheckpoint,
        });
        yield* connection.refresh;
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed before the stop" });
        const held = (request: { query: { itemKey?: unknown } }) =>
          request.query.itemKey !== undefined;
        const before = api.api.requests.filter(held).length;
        const release = api.api.hold(held);
        yield* Effect.addFinalizer(() => Effect.sync(release));
        const refreshing = yield* Effect.forkChild(
          Effect.exit(connection.refresh),
          { startImmediately: true },
        );
        yield* Effect.promise(() =>
          api.api.until((fake) => fake.requests.filter(held).length > before),
        );
        const running = yield* stopRunning(sync);
        expect(running).toBe(true);
        yield* Fiber.join(refreshing);
        const status = yield* sync.status;
        expect(status).toMatchObject({
          problem: { _tag: "stopped" },
          fileProblem: { _tag: "storage" },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "names the wait that Zotero asks for with the time when the sync continues, and clears it after",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        let refused = false;
        const { sync, eventually } = yield* source({
          ...api,
          fetch: (url, init) => {
            if (!refused && url.href.includes("/keys/current")) {
              refused = true;
              return Promise.resolve(
                new Response("", {
                  status: 429,
                  headers: { "Retry-After": "30" },
                }),
              );
            }
            return api.fetch(url, init);
          },
        });
        const waiting = yield* eventually(
          sync.status,
          (status) => status.rateWaitUntil !== undefined,
        );
        expect(waiting.rateWaitUntil?.toString()).toBe("1970-01-01T00:00:30Z");
        yield* TestClock.adjust("30 seconds");
        const after = yield* eventually(
          sync.status,
          (status) => status.state === "ready",
        );
        expect(after).toMatchObject({ state: "ready", problem: null });
        expect(after.rateWaitUntil).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect(
    "names no wait when the sync that Zotero asked to wait has ended with a problem",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const { sync, events, until } = yield* source({
          ...api,
          fetch: (url, init) =>
            url.href.includes("/keys/current")
              ? Promise.resolve(
                  new Response("", {
                    status: 403,
                    headers: { Backoff: "300" },
                  }),
                )
              : api.fetch(url, init),
        });
        yield* until(() => tags(events).includes("refreshing:false"));
        const ended = yield* sync.status;
        expect(ended).toMatchObject({
          syncing: false,
          problem: { _tag: "key-invalid" },
        });
        expect(ended.rateWaitUntil).toBeUndefined();
      }).pipe(Effect.scoped),
  );
});
