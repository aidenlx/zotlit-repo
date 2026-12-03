import type { ZoteroReadsClient } from "#contract/rpc.ts";
import type { ChangeEvent, FileReadsConfig } from "#contract/rpc.ts";
import { it } from "@effect/vitest";
import type { FileSystem } from "effect";
import {
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Option,
  PlatformError,
  Queue,
  Ref,
  References,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { TestClock } from "effect/testing";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  statSync,
  writeSync,
} from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { SUPPORTED_SCHEMA_VERSIONS } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { layerNodeFileSystemWith } from "@zotlit/obsidian-desktop/__fixtures__/node-file-system.ts";
import { ZOTERO_DB_READ_PARENT_DIRNAME } from "@zotlit/plugin-kernel/constants.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { PreparedRead, SourceFingerprint } from "./read-source.ts";
import { prepareRead, snapshotSource } from "./read-source.ts";
import type { SnapshotCheck } from "./snapshot-integrity-check.ts";
import { verifySnapshotInProcess } from "./snapshot-integrity-check.ts";
import type { VerifySnapshot } from "./snapshot-integrity.ts";
import { snapshotRevision } from "./snapshot-revision.ts";
import type { SourceOptions, SourcePorts } from "./source.ts";
import { layerSource } from "./source.ts";

import { layerFixtureItemSearch } from "#__fixtures__/full-text-search.ts";
import { DbUnavailable } from "#contract/rpc.ts";
import { Connection } from "#worker/connection.ts";
import { makeInProcessClient } from "#worker/in-process.ts";

const fileReads = vi.hoisted(() => new Map<string, number>());
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async open(...args: Parameters<typeof actual.open>) {
      const handle = await actual.open(...args);
      const path = String(args[0]);
      const read = handle.read.bind(handle) as (
        ...readArgs: unknown[]
      ) => Promise<{ bytesRead: number }>;
      Object.assign(handle, {
        read: async (...readArgs: unknown[]) => {
          const result = await read(...readArgs);
          fileReads.set(path, (fileReads.get(path) ?? 0) + result.bytesRead);
          return result;
        },
      });
      return handle;
    },
  };
});

const sourceBytesRead = () => fileReads.get(dbPath) ?? 0;

const eventually = (holds: () => boolean) =>
  Effect.sleep("10 millis").pipe(
    Effect.repeat({ times: 200, until: holds }),
    Effect.andThen(Effect.sync(() => expect(holds()).toBe(true))),
  );

let watchers: FakeWatcher[] = [];
let unwatchable = new Map<string, "fail" | "die" | "hang">();
let hungStarts = Deferred.makeUnsafe<void>();
let hangEntered = Deferred.makeUnsafe<void>();

const fakeWatch = (
  path: string,
  options?: FileSystem.WatchOptions,
): Stream.Stream<FileSystem.WatchEvent, PlatformError.PlatformError> =>
  unwatchable.get(path) === "fail"
    ? Stream.fail(
        PlatformError.systemError({
          _tag: "NotFound",
          module: "FileSystem",
          method: "stat",
          pathOrDescriptor: path,
        }),
      )
    : unwatchable.get(path) === "die"
      ? Stream.callback<FileSystem.WatchEvent>(() =>
          cannotFail(
            "The test's watch dies as fs.watch does at the limit of file watchers",
            Object.assign(
              new Error(
                "ENOSPC: System limit for number of file watchers reached",
              ),
              { code: "ENOSPC" },
            ),
          ),
        )
      : Stream.suspend(() => {
          const deliveries: Deferred.Deferred<void>[] = [];
          return Stream.callback<FileSystem.WatchEvent>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                const watcher: FakeWatcher = {
                  path,
                  listener: (_event, filename) => {
                    const delivered = Deferred.makeUnsafe<void>();
                    deliveries.push(delivered);
                    Queue.offerUnsafe(queue, {
                      _tag: "Update",
                      path: filename,
                    });
                    return delivered;
                  },
                  closed: false,
                };
                watchers.push(watcher);
                return watcher;
              }),
              (watcher) =>
                Effect.sync(() => {
                  watcher.closed = true;
                }),
            ).pipe(
              Effect.tap(() =>
                Effect.andThen(
                  unwatchable.get(path) === "hang"
                    ? Effect.andThen(
                        Deferred.succeed(hangEntered, undefined),
                        Deferred.await(hungStarts),
                      )
                    : Effect.void,
                  Effect.sync(() => options?.onReady?.()),
                ),
              ),
            ),
          ).pipe(
            Stream.tap(() => Deferred.succeed(deliveries.shift()!, undefined)),
          );
        });

const testFileSystem = layerNodeFileSystemWith(() => ({ watch: fakeWatch }));

const testSource = (options?: SourceOptions, fileSystem = testFileSystem) =>
  layerSource(options).pipe(Layer.provideMerge(fileSystem));

let dir: string;
let dbPath: string;

beforeEach(async () => {
  watchers = [];
  unwatchable = new Map();
  hungStarts = Deferred.makeUnsafe<void>();
  hangEntered = Deferred.makeUnsafe<void>();
  dir = join(
    tmpdir(),
    `zotlit-reads-source-test-${SecureRandom.uuidV4Unsafe()}`,
  );
  await mkdir(dir, { recursive: true });
  dbPath = join(dir, "zotero.sqlite");
  writeLibrary(dbPath, 1);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function writeLibrary(path: string, version: number): void {
  using sqlite = new DatabaseSync(path);
  seedLibrary(sqlite);
  sqlite.exec(`update libraries set version = ${version} where libraryID = 1`);
}

function seedLibrary(sqlite: DatabaseSync): void {
  const exists = sqlite
    .prepare("select name from sqlite_master where name = 'libraries'")
    .get();
  if (exists) return;
  createFixtureSchema(sqlite);
  sqlite.exec(
    "insert into libraries (libraryID, type, version, clientVersion) values (1, 'user', 0, 0)",
  );
}

function breakNotNull(path: string): void {
  using sqlite = new DatabaseSync(path, { defensive: false });
  sqlite.exec(`
    CREATE TABLE checked (value INTEGER);
    INSERT INTO checked VALUES (NULL);
    PRAGMA writable_schema = ON;
    UPDATE sqlite_schema
      SET sql = 'CREATE TABLE checked (value INTEGER NOT NULL)'
      WHERE name = 'checked';
  `);
}

function breakIndexKeepQuick(path: string): void {
  const index = (() => {
    using sqlite = new DatabaseSync(path, { defensive: false });
    sqlite.exec(`
      insert into groups (groupID, libraryID, name) values (5, 1, 'g'), (7, 3, 'h');
      create index groupsByLibrary on groups (libraryID);
    `);
    const entry = sqlite
      .prepare(
        "select rootpage, sql from sqlite_schema where name = 'groupsByLibrary'",
      )
      .get() as { rootpage: number; sql: string };
    sqlite.exec(`
      pragma writable_schema = on;
      delete from sqlite_schema where name = 'groupsByLibrary';
    `);
    return entry;
  })();
  using sqlite = new DatabaseSync(path, { defensive: false });
  sqlite.exec(`
    delete from groups where groupID = 5;
    insert into groups (groupID, libraryID, name) values (6, 99, 'x');
    pragma writable_schema = on;
  `);
  sqlite
    .prepare(
      "insert into sqlite_schema values ('index', 'groupsByLibrary', 'groups', ?, ?)",
    )
    .run(index.rootpage, index.sql);
}

function damage(path: string): void {
  const size = statSync(path).size;
  const header = readFileSync(path).subarray(0, 100);
  header.writeUInt32BE(header.readUInt32BE(24) + 1, 24);
  const fd = openSync(path, "r+");
  try {
    writeSync(fd, Buffer.alloc(size - 4096, 0xab), 0, size - 4096, 4096);
    writeSync(fd, header, 0, header.byteLength, 0);
  } finally {
    closeSync(fd);
  }
}

function config(patch: Partial<FileReadsConfig> = {}): FileReadsConfig {
  return {
    databasePath: dbPath,
    readMode: "copy",
    autoRefresh: true,
    logLevel: null,
    ...patch,
  };
}

interface FakeWatcher {
  readonly path: string;
  readonly listener: (
    event: string,
    filename: string,
  ) => Deferred.Deferred<void>;
  closed: boolean;
}

function testPorts() {
  const reads: PreparedRead[] = [];
  const releases: PreparedRead[] = [];
  const checks: SnapshotCheck[] = [];
  const verdicts: { path: string; check: SnapshotCheck; passed: boolean }[] =
    [];
  const checkGate: { latch: Deferred.Deferred<void> | null } = { latch: null };
  const holdCheck = () => {
    const latch = Deferred.makeUnsafe<void>();
    checkGate.latch = latch;
    return { release: Deferred.succeed(latch, undefined) };
  };
  const checksDone = Effect.runSync(SubscriptionRef.make(0));
  const verifySnapshot = vi.fn<VerifySnapshot>((path, check) =>
    Effect.andThen(
      Effect.sync(() => checks.push(check)),
      Effect.sync(() => {
        const { latch } = checkGate;
        checkGate.latch = null;
        return latch;
      }),
    ).pipe(
      Effect.flatMap((latch) => (latch ? Deferred.await(latch) : Effect.void)),
      Effect.andThen(verifySnapshotInProcess(path, check)),
      Effect.onExit((exit) =>
        Exit.hasInterrupts(exit)
          ? Effect.void
          : Effect.andThen(
              Effect.sync(() =>
                verdicts.push({ path, check, passed: Exit.isSuccess(exit) }),
              ),
              bump(checksDone),
            ),
      ),
    ),
  );
  const checked = (n: number) => reach(checksDone, n);
  const releaseGate = Ref.makeUnsafe<{
    entered: Deferred.Deferred<void>;
    release: Deferred.Deferred<void>;
  } | null>(null);
  const trackRead = (
    mode: FileReadsConfig["readMode"],
    path: string,
    {
      fingerprint,
      landing = () => Effect.void,
    }: {
      readonly fingerprint: SourceFingerprint | null;
      readonly landing?: (read: PreparedRead) => Effect.Effect<void>;
    },
  ) =>
    prepareRead(mode, path, { fingerprint }).pipe(
      Effect.tap((read) => Effect.sync(() => reads.push(read))),
      Effect.flatMap((read) =>
        Effect.acquireRelease(Effect.succeed(read), () =>
          Ref.getAndSet(releaseGate, null).pipe(
            Effect.flatMap((gate) =>
              gate
                ? Effect.andThen(
                    Deferred.succeed(gate.entered, undefined),
                    Deferred.await(gate.release),
                  )
                : Effect.void,
            ),
            Effect.andThen(Effect.sync(() => releases.push(read))),
          ),
        ),
      ),
      Effect.tap(landing),
    );
  const ports = {
    prepareRead: vi.fn<SourcePorts["prepareRead"]>((mode, path, fingerprint) =>
      trackRead(mode, path, { fingerprint }),
    ),
    snapshotSource: vi.fn<SourcePorts["snapshotSource"]>(snapshotSource),
    reapReadClones: vi.fn<SourcePorts["reapReadClones"]>(() => Effect.void),
    verifySnapshot,
  } satisfies Partial<SourcePorts>;
  return {
    ports,
    watchers,
    reads,
    releases,
    releaseGate,
    checks,
    verdicts,
    holdCheck,
    checked,
    trackRead,
  };
}

const reach = (count: SubscriptionRef.SubscriptionRef<number>, n: number) =>
  SubscriptionRef.changes(count).pipe(
    Stream.filter((value) => value >= n),
    Stream.take(1),
    Stream.runDrain,
  );

const bump = (count: SubscriptionRef.SubscriptionRef<number>) =>
  SubscriptionRef.update(count, (value) => value + 1);

const startSource = Effect.fnUntraced(function* (
  initial: FileReadsConfig | null,
  ports: Partial<SourcePorts>,
  fileSystem: Layer.Layer<FileSystem.FileSystem> = testFileSystem,
) {
  const outerScope = yield* Effect.scope;
  const scope = yield* Scope.fork(outerScope, "sequential");
  const calls = {
    prepareRead: yield* SubscriptionRef.make(0),
    snapshotSource: yield* SubscriptionRef.make(0),
    verifySnapshot: yield* SubscriptionRef.make(0),
    damageChecked: yield* SubscriptionRef.make(0),
  };
  const counted: Partial<SourcePorts> = {
    ...ports,
    ...(ports.prepareRead && {
      prepareRead: (mode, path, fingerprint) =>
        Effect.andThen(
          bump(calls.prepareRead),
          ports.prepareRead!(mode, path, fingerprint),
        ),
    }),
    ...(ports.snapshotSource && {
      snapshotSource: (path) =>
        Effect.andThen(bump(calls.snapshotSource), ports.snapshotSource!(path)),
    }),
    ...(ports.verifySnapshot && {
      verifySnapshot: (path, check) =>
        Effect.andThen(
          bump(calls.verifySnapshot),
          ports.verifySnapshot!(path, check),
        ),
    }),
  };
  const clock = yield* Clock.Clock;
  const sleep = clock.sleep.bind(clock);
  const sleeps = yield* SubscriptionRef.make(0);
  const sleepSpy = vi
    .spyOn(clock, "sleep")
    .mockImplementation((duration) =>
      Effect.andThen(bump(sleeps), sleep(duration)),
    );
  yield* Effect.addFinalizer(() => Effect.sync(() => sleepSpy.mockRestore()));
  const context = yield* Layer.buildWithScope(
    testSource(
      {
        ports: counted,
        onDamageChecked: () => bump(calls.damageChecked),
      },
      fileSystem,
    ),
    scope,
  );
  const reads: ZoteroReadsClient = yield* makeInProcessClient({
    snapshotRevision,
    itemSearch: layerFixtureItemSearch,
  }).pipe(Effect.provideContext(context), Scope.provide(scope));
  const events: ChangeEvent[] = [];
  const seen = yield* SubscriptionRef.make(0);
  yield* Stream.runForEach(reads.Changes(), (event) =>
    Effect.andThen(
      Effect.sync(() => events.push(event)),
      bump(seen),
    ),
  ).pipe(Effect.ignore, Effect.forkIn(scope));
  const until = (holds: () => boolean) =>
    SubscriptionRef.changes(seen).pipe(
      Stream.filter(() => holds()),
      Stream.take(1),
      Stream.runDrain,
    );
  yield* until(() => events.length >= 1);
  if (initial) yield* reads.Configure(initial);
  const tags = () => events.slice(1).map((event) => event._tag);
  const debounced = () => reach(sleeps, SubscriptionRef.getUnsafe(sleeps) + 1);
  const deliverDirEvent = (filename: string) =>
    Effect.suspend(() => {
      const bound = watchers.filter((w) => w.path === dir && !w.closed).at(-1);
      expect(bound, "a bound directory watcher").toBeDefined();
      return Deferred.await(bound!.listener("change", filename));
    });
  return {
    reads,
    events,
    tags,
    until,
    called: (port: keyof typeof calls, n: number) =>
      Effect.andThen(
        reach(calls[port], n),
        Effect.sync(() =>
          expect(SubscriptionRef.getUnsafe(calls[port]), port).toBe(n),
        ),
      ),
    count: (port: keyof typeof calls) => SubscriptionRef.getUnsafe(calls[port]),
    debounced,
    deliverDirEvent,
    emitDirEvent: (filename: string) =>
      Effect.suspend(() => {
        const armed = debounced();
        return Effect.andThen(deliverDirEvent(filename), armed);
      }),
    notifyExternalChange: reads.NotifyExternalChange(),
    sawTags: (expected: ChangeEvent["_tag"][], start = 1) =>
      Effect.andThen(
        until(() => events.length - start >= expected.length),
        Effect.sync(() =>
          expect(events.slice(start).map((event) => event._tag)).toEqual(
            expected,
          ),
        ),
      ),
    idle: () =>
      until(() => {
        const lane = events.filter((event) => event._tag === "refreshing");
        const last = lane.at(-1);
        return last?._tag === "refreshing" && !last.active;
      }),
    version: () =>
      Effect.map(
        reads.Libraries({}),
        (libraries) => libraries.find((l) => l.libraryID === 1)!.version,
      ),
    generation: Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* Connection;
        const borrowResult = yield* connection.borrow;
        return connection.databaseGeneration(borrowResult);
      }),
    ).pipe(Effect.provideContext(context)),
    close: () => Scope.close(scope, Exit.void),
  };
});

function holdRead(ports: ReturnType<typeof testPorts>["ports"]) {
  const held = Deferred.makeUnsafe<void>();
  ports.prepareRead.mockImplementationOnce((mode, path) =>
    Effect.andThen(Deferred.await(held), prepareRead(mode, path)),
  );
  return { release: () => Deferred.succeed(held, undefined) };
}

const tagsSince = (events: ChangeEvent[], start: number) =>
  events.slice(start).map((event) => event._tag);

const awaitFingerprint = (
  gate: Deferred.Deferred<SourceFingerprint>,
): Effect.Effect<SourceFingerprint, DbUnavailable> => Deferred.await(gate);

describe("ZoteroReads source", () => {
  it.effect("opens the configured read source at startup", () =>
    Effect.gen(function* () {
      const { ports } = testPorts();
      const source = yield* startSource(config(), ports);
      const version = yield* source.version();
      expect(version).toBe(1);
      yield* source.sawTags(["refreshing", "changed", "refreshing"]);
      expect(ports.prepareRead).toHaveBeenCalledOnce();
      expect(ports.prepareRead.mock.calls[0]!.slice(0, 2)).toEqual([
        "copy",
        dbPath,
      ]);
    }),
  );

  it.effect("opens the settings it starts with, before any Configure", () =>
    Effect.gen(function* () {
      const { ports } = testPorts();
      const version = yield* Effect.gen(function* () {
        const reads = yield* makeInProcessClient({
          snapshotRevision,
          itemSearch: layerFixtureItemSearch,
        });
        return yield* reads.Libraries({});
      }).pipe(
        Effect.scoped,
        Effect.provide(testSource({ ports, initial: config() })),
      );
      expect(version.find((l) => l.libraryID === 1)?.version).toBe(1);
    }),
  );

  it.effect("waits for Configure before it opens anything", () =>
    Effect.gen(function* () {
      const { ports } = testPorts();
      const source = yield* startSource(null, ports);
      expect(ports.prepareRead).not.toHaveBeenCalled();
      expect(source.events).toEqual([
        { _tag: "state", state: "loading", error: null },
      ]);
      yield* source.reads.Configure(config());
      const version = yield* source.version();
      expect(version).toBe(1);
    }),
  );

  it.effect(
    "reads committed WAL rows in a copy and skips them in an immutable read",
    () =>
      Effect.gen(function* () {
        using live = new DatabaseSync(dbPath);
        live.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 0;
      update libraries set version = 2 where libraryID = 1;
    `);
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        const version = yield* source.version();
        expect(version).toBe(2);

        yield* source.reads.Configure(config({ readMode: "immutable" }));
        yield* source.reads.Refresh();
        const immutableVersion = yield* source.version();
        expect(immutableVersion).toBe(1);
      }),
  );

  it.effect(
    "names the effective Read Mode of each new connection on Changes",
    () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.idle();
        expect(
          source.events.filter((event) => event._tag === "changed"),
        ).toEqual([{ _tag: "changed", readMode: "copy" }]);

        yield* source.reads.Configure(config({ readMode: "immutable" }));
        yield* source.reads.Refresh();
        yield* source.until(
          () =>
            source.events.filter((event) => event._tag === "changed").length >=
            2,
        );
        expect(
          source.events.filter((event) => event._tag === "changed").at(-1),
        ).toEqual({ _tag: "changed", readMode: "immutable", items: [] });
        const seed = yield* Stream.runHead(source.reads.Changes()).pipe(
          Effect.map((option) => Option.getOrThrow(option)),
        );
        expect(seed).toEqual({
          _tag: "state",
          state: "ready",
          error: null,
          readMode: "immutable",
        });
      }),
  );

  it.effect(
    "settles degraded when the startup open fails, and Refresh fails while degraded",
    () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(
          config({ databasePath: join(dir, "absent", "zotero.sqlite") }),
          ports,
        );
        const error = yield* Effect.flip(source.reads.Libraries({}));
        expect(error).toMatchObject({ _tag: "DbUnavailable" });
        yield* source.sawTags([
          "refreshing",
          "refresh-failed",
          "db-file-missing",
          "degraded",
          "refreshing",
        ]);
        const errorResult = yield* Effect.flip(source.reads.Refresh());
        expect(errorResult).toMatchObject({
          _tag: "DbUnavailable",
        });
      }),
  );

  it.effect("leaves degraded once a refresh opens the source", () =>
    Effect.gen(function* () {
      const { ports } = testPorts();
      ports.prepareRead.mockImplementationOnce(() =>
        Effect.fail(DbUnavailable.make({ message: "busy" })),
      );
      const source = yield* startSource(config(), ports);
      yield* Effect.ignore(source.reads.Libraries({}));
      yield* source.sawTags([
        "refreshing",
        "refresh-failed",
        "degraded",
        "refreshing",
      ]);

      yield* source.notifyExternalChange;
      yield* TestClock.adjust("2 seconds");
      yield* source.until(() => source.tags().includes("changed"));
      expect(source.tags().filter((tag) => tag === "changed")).toHaveLength(1);
      const version = yield* source.version();
      expect(version).toBe(1);
    }),
  );

  it.effect(
    "keeps the active client when a refresh fails, and Refresh reports the failure",
    () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        const version = yield* source.version();
        expect(version).toBe(1);
        yield* source.idle();
        const before = source.events.length;

        writeLibrary(dbPath, 2);
        ports.prepareRead.mockImplementationOnce(() =>
          Effect.fail(DbUnavailable.make({ message: "busy" })),
        );
        const error = yield* Effect.flip(source.reads.Refresh());
        expect(error).toMatchObject({
          _tag: "DbUnavailable",
          message: "busy",
        });

        const keptVersion = yield* source.version();
        expect(keptVersion).toBe(1);
        yield* source.sawTags(
          ["refreshing", "refresh-failed", "refreshing"],
          before,
        );
        expect(
          source.events.find((e) => e._tag === "refresh-failed"),
        ).toMatchObject({ moved: false });
      }),
  );

  it.effect(
    "keeps the active client and reports a failed move to new subscribers",
    () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        const version = yield* source.version();
        expect(version).toBe(1);

        yield* Effect.promise(() => mkdir(join(dir, "other")));
        const other = join(dir, "other", "zotero.sqlite");
        new DatabaseSync(other).close();
        yield* source.reads.Configure(config({ databasePath: other }));
        const failure = yield* Effect.flip(source.reads.Refresh());

        const keptVersion = yield* source.version();
        expect(keptVersion).toBe(1);
        yield* source.until(() =>
          source.events.some((e) => e._tag === "refresh-failed"),
        );
        expect(
          source.events.find((e) => e._tag === "refresh-failed"),
        ).toHaveProperty(
          "error.message",
          expect.stringContaining("This file is not a Zotero database."),
        );
        expect(
          source.events.find((e) => e._tag === "refresh-failed"),
        ).toMatchObject({ moved: true });

        const seed = Stream.runHead(source.reads.Changes());
        const seedResult = yield* seed;
        expect(Option.getOrThrow(seedResult)).toMatchObject({
          _tag: "state",
          state: "ready",
          error: { message: failure.message },
          moved: true,
        });

        writeLibrary(other, 2);
        yield* source.reads.Refresh();
        const movedVersion = yield* source.version();
        expect(movedVersion).toBe(2);
        const readySeed = yield* seed;
        expect(Option.getOrThrow(readySeed)).toEqual({
          _tag: "state",
          state: "ready",
          error: null,
          readMode: "copy",
        });
      }),
  );

  it.effect(
    "refreshes when the read mode or database path changes, not on an auto-refresh change",
    () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        yield* Effect.promise(() => mkdir(join(dir, "next")));
        const next = join(dir, "next", "zotero.sqlite");
        writeLibrary(next, 3);
        const source = yield* startSource(config(), ports);
        yield* source.version();

        const immutable = config({ readMode: "immutable" });
        yield* source.reads.Configure(immutable);
        yield* source.called("prepareRead", 2);
        yield* source.reads.Configure({ ...immutable, databasePath: next });
        yield* source.called("prepareRead", 3);
        yield* source.reads.Configure({
          ...immutable,
          databasePath: next,
          autoRefresh: false,
        });
        yield* source.reads.Refresh();

        expect(
          ports.prepareRead.mock.calls
            .slice(0, 3)
            .map(([mode, path]) => [mode, path]),
        ).toEqual([
          ["copy", dbPath],
          ["immutable", dbPath],
          ["immutable", next],
        ]);
        const version = yield* source.version();
        expect(version).toBe(3);
      }),
  );

  it.effect(
    "sweeps read snapshots beside each database path it binds, once each",
    () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        yield* Effect.promise(() => mkdir(join(dir, "next")));
        const next = join(dir, "next", "zotero.sqlite");
        writeLibrary(next, 3);
        const source = yield* startSource(config(), ports);
        yield* source.version();
        yield* source.reads.Refresh();
        expect(ports.reapReadClones).toHaveBeenCalledExactlyOnceWith({
          parent: join(dir, ZOTERO_DB_READ_PARENT_DIRNAME),
        });

        yield* source.reads.Configure(config({ databasePath: next }));
        yield* source.reads.Refresh();
        expect(ports.reapReadClones).toHaveBeenCalledTimes(2);
        expect(ports.reapReadClones).toHaveBeenLastCalledWith({
          parent: join(dir, "next", ZOTERO_DB_READ_PARENT_DIRNAME),
        });
      }),
  );

  it.effect("keeps refreshing active across coalesced trailing reruns", () =>
    Effect.gen(function* () {
      const { ports } = testPorts();
      const source = yield* startSource(config(), ports);
      yield* source.idle();
      const held = holdRead(ports);

      const before = source.events.length;
      const first = yield* Effect.forkChild(source.reads.Refresh(), {
        startImmediately: true,
      });
      yield* source.called("prepareRead", 2);
      const second = yield* Effect.forkChild(source.reads.Refresh(), {
        startImmediately: true,
      });
      yield* held.release();
      yield* Fiber.join(first);
      yield* Fiber.join(second);

      expect(ports.prepareRead).toHaveBeenCalledTimes(3);
      yield* source.sawTags(
        ["refreshing", "changed", "changed", "refreshing"],
        before,
      );
    }),
  );

  it.effect(
    "coalesces an external change during the initial open into the same lane",
    () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const startup = holdRead(ports);
        const source = yield* startSource(config(), ports);
        yield* source.called("prepareRead", 1);

        yield* source.notifyExternalChange;
        yield* TestClock.adjust("2 seconds");

        yield* startup.release();
        yield* source.sawTags(["refreshing", "changed", "refreshing"]);
        expect(ports.prepareRead).toHaveBeenCalledOnce();
        const version = yield* source.version();
        expect(version).toBe(1);
      }),
  );

  describe("refresh lane coalescing", () => {
    function holdFailure(
      ports: ReturnType<typeof testPorts>["ports"],
      message: string,
    ) {
      const held = Deferred.makeUnsafe<void>();
      ports.prepareRead.mockImplementationOnce(() =>
        Effect.andThen(
          Deferred.await(held),
          Effect.fail(DbUnavailable.make({ message })),
        ),
      );
      return {
        release: () => Deferred.succeed(held, undefined),
      };
    }

    it.effect(
      "runs one trailing rerun for every request made during a refresh",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const held = holdRead(ports);
          const before = source.events.length;

          const first = yield* Effect.forkChild(source.reads.Refresh(), {
            startImmediately: true,
          });
          yield* source.called("prepareRead", 2);
          const during = [
            yield* Effect.forkChild(source.reads.Refresh(), {
              startImmediately: true,
            }),
            yield* Effect.forkChild(source.reads.Refresh(), {
              startImmediately: true,
            }),
            yield* Effect.forkChild(source.reads.Refresh(), {
              startImmediately: true,
            }),
          ];
          yield* source.version();
          yield* held.release();
          yield* Effect.forEach(
            [first, ...during],
            (fiber) => Fiber.join(fiber),
            { concurrency: 1 },
          );
          yield* source.idle();

          expect(ports.prepareRead).toHaveBeenCalledTimes(3);
          yield* source.sawTags(
            ["refreshing", "changed", "changed", "refreshing"],
            before,
          );
        }),
    );

    it.effect("keeps the first caller waiting for the trailing rerun", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.idle();
        const heldFirst = holdRead(ports);
        const heldTrailing = holdRead(ports);

        const first = yield* Effect.forkChild(source.reads.Refresh(), {
          startImmediately: true,
        });
        yield* source.called("prepareRead", 2);
        const second = yield* Effect.forkChild(source.reads.Refresh(), {
          startImmediately: true,
        });
        yield* source.version();
        yield* heldFirst.release();
        yield* source.called("prepareRead", 3);

        expect(first.pollUnsafe() !== undefined).toBe(false);
        expect(second.pollUnsafe() !== undefined).toBe(false);
        yield* heldTrailing.release();
        yield* Fiber.join(first);
        yield* Fiber.join(second);
      }),
    );

    it.effect(
      "settles every caller with the failure of the lane's last refresh",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const held = holdFailure(ports, "first");
          ports.prepareRead.mockImplementationOnce(() =>
            Effect.fail(DbUnavailable.make({ message: "trailing" })),
          );

          const first = yield* Effect.forkChild(
            Effect.flip(source.reads.Refresh()),
            { startImmediately: true },
          );
          yield* source.called("prepareRead", 2);
          const second = yield* Effect.forkChild(
            Effect.flip(source.reads.Refresh()),
            { startImmediately: true },
          );
          yield* source.version();
          yield* held.release();

          const results = yield* Effect.forEach(
            [first, second],
            (fiber) => Fiber.join(fiber),
            { concurrency: 1 },
          );
          expect(results).toMatchObject([
            { _tag: "DbUnavailable", message: "trailing" },
            { _tag: "DbUnavailable", message: "trailing" },
          ]);
          expect(ports.prepareRead).toHaveBeenCalledTimes(3);
        }),
    );

    it.effect(
      "settles every caller successfully when the trailing rerun recovers",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const held = holdFailure(ports, "first");

          const first = yield* Effect.forkChild(source.reads.Refresh(), {
            startImmediately: true,
          });
          yield* source.called("prepareRead", 2);
          const second = yield* Effect.forkChild(source.reads.Refresh(), {
            startImmediately: true,
          });
          yield* source.version();
          yield* held.release();

          yield* Fiber.join(first);
          yield* Fiber.join(second);
          expect(ports.prepareRead).toHaveBeenCalledTimes(3);
        }),
    );

    it.effect(
      "ends a push that arrives during a refresh at the fingerprint check when the source is unchanged",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const held = holdRead(ports);

          const refresh = yield* Effect.forkChild(source.reads.Refresh(), {
            startImmediately: true,
          });
          yield* source.called("prepareRead", 2);

          yield* source.notifyExternalChange;
          yield* TestClock.adjust("2 seconds");
          yield* source.version();
          yield* held.release();
          yield* Fiber.join(refresh);
          yield* source.idle();

          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
        }),
    );

    it.effect(
      "gives a push that arrives during a refresh a trailing read when the source changed after the read began",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const held = holdRead(ports);

          const refresh = yield* Effect.forkChild(source.reads.Refresh(), {
            startImmediately: true,
          });
          yield* source.called("prepareRead", 2);
          writeLibrary(dbPath, 2);
          yield* source.reads.NotifyExternalChange();
          yield* source.version();
          yield* held.release();
          yield* Fiber.join(refresh);
          yield* source.idle();

          const version = yield* source.version();
          expect(version).toBe(2);
        }),
    );
  });

  it.effect(
    "hands a borrower the newest client while an unread one is released",
    () =>
      Effect.gen(function* () {
        const { ports, releaseGate } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.version();
        yield* source.reads.Refresh();

        const gate = {
          entered: Deferred.makeUnsafe<void>(),
          release: Deferred.makeUnsafe<void>(),
        };
        yield* Ref.set(releaseGate, gate);
        writeLibrary(dbPath, 3);
        const refresh = yield* Effect.forkChild(source.reads.Refresh(), {
          startImmediately: true,
        });
        yield* Deferred.await(gate.entered);
        const version = yield* source.version();
        expect(version).toBe(3);
        yield* Deferred.succeed(gate.release, undefined);
        yield* Fiber.join(refresh);

        const releasedVersion = yield* source.version();
        expect(releasedVersion).toBe(3);
      }),
  );

  describe("databaseGeneration", () => {
    it.effect(
      "keeps the generation when a refresh reopens the same database",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          const generation = yield* source.generation;
          expect(generation).toBe(1);
          writeLibrary(dbPath, 2);
          yield* source.reads.Refresh();
          const version = yield* source.version();
          expect(version).toBe(2);
          const keptGeneration = yield* source.generation;
          expect(keptGeneration).toBe(1);
        }),
    );

    it.effect(
      "gives a higher generation after a Configure to another database file",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          yield* Effect.promise(() => mkdir(join(dir, "next")));
          const next = join(dir, "next", "zotero.sqlite");
          writeLibrary(next, 3);
          const source = yield* startSource(config(), ports);
          const before = yield* source.generation;
          yield* source.reads.Configure(config({ databasePath: next }));
          yield* source.reads.Refresh();
          const version = yield* source.version();
          expect(version).toBe(3);
          const generation = yield* source.generation;
          expect(generation).toBeGreaterThan(before);
        }),
    );

    it.effect(
      "gives a higher generation to another database at the same path",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          const before = yield* source.generation;
          {
            using sqlite = new DatabaseSync(dbPath);
            sqlite.exec(
              "insert into settings (setting, key, value) values ('account', 'localUserKey', 'OTHERDB');",
            );
          }
          writeLibrary(dbPath, 2);
          yield* source.reads.Refresh();
          const version = yield* source.version();
          expect(version).toBe(2);
          const generation = yield* source.generation;
          expect(generation).toBeGreaterThan(before);
        }),
    );
  });

  describe("watch start", () => {
    it.effect.each(["fail", "die"] as const)(
      "serves and closes the watches it bound when the database watch cannot start: %s",
      (how) =>
        Effect.gen(function* () {
          unwatchable.set(dbPath, how);
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);

          const version = yield* source.version();
          expect(version).toBe(1);
          expect(watchers.map((w) => [w.path, w.closed])).toEqual([
            [dir, true],
          ]);
          writeLibrary(dbPath, 2);
          yield* source.reads.Refresh();
          const refreshedVersion = yield* source.version();
          expect(refreshedVersion).toBe(2);
        }),
    );
  });

  describe("watch start interrupted", () => {
    it.effect.each(["zotero.sqlite", "zotero.sqlite-wal"])(
      "closes a %s watch still starting when the source closes",
      (filename) =>
        Effect.gen(function* () {
          const path = join(dir, filename);
          if (filename === "zotero.sqlite-wal")
            yield* Effect.promise(() => writeFile(path, ""));
          unwatchable.set(path, "hang");
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* Deferred.await(hangEntered);
          expect(watchers.map((w) => w.path)).toContain(path);

          yield* source.close();

          expect(watchers.map((w) => [w.path, w.closed])).toEqual(
            watchers.map((w) => [w.path, true]),
          );
        }),
    );
  });

  describe("WAL watch start overlapping", () => {
    it.effect(
      "keeps one WAL watch when a WAL event arrives while the lane starts it",
      () =>
        Effect.gen(function* () {
          const walPath = join(dir, "zotero.sqlite-wal");
          yield* Effect.promise(() => writeFile(walPath, ""));
          unwatchable.set(walPath, "hang");
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* Deferred.await(hangEntered);
          expect(watchers.map((w) => w.path)).toContain(walPath);

          const debounce = source.debounced();
          yield* source.deliverDirEvent("zotero.sqlite-wal");
          yield* Deferred.succeed(hungStarts, undefined);
          yield* source.version();
          yield* debounce;
          yield* TestClock.adjust("2 seconds");
          yield* source.called("snapshotSource", 2);

          expect(
            watchers.filter((w) => w.path === walPath && !w.closed),
          ).toHaveLength(1);
          yield* source.close();
          expect(watchers.map((w) => [w.path, w.closed])).toEqual(
            watchers.map((w) => [w.path, true]),
          );
        }),
    );
  });

  describe("watcher self-echo gate", () => {
    it.effect(
      "ignores a watcher tick when the source is unchanged since the last read",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.version();

          yield* source.emitDirEvent("zotero.sqlite");
          yield* source.emitDirEvent("zotero.sqlite-wal");
          yield* TestClock.adjust("2 seconds");
          yield* source.called("snapshotSource", 2);
          yield* source.version();

          expect(ports.prepareRead).toHaveBeenCalledOnce();
        }),
    );

    it.effect(
      "refreshes when the watcher tick follows a real Zotero write",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.version();

          writeLibrary(dbPath, 2);
          yield* source.emitDirEvent("zotero.sqlite");
          yield* TestClock.adjust("2 seconds");

          yield* source.until(
            () => source.tags().filter((tag) => tag === "changed").length >= 2,
          );
          expect(source.tags().filter((tag) => tag === "changed")).toHaveLength(
            2,
          );
          const version = yield* source.version();
          expect(version).toBe(2);
        }),
    );

    it.effect(
      "refreshes an immutable read when the source fingerprint is unchanged",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(
            config({ readMode: "immutable" }),
            ports,
          );
          yield* source.version();

          yield* source.emitDirEvent("zotero.sqlite");
          yield* TestClock.adjust("2 seconds");

          yield* source.called("prepareRead", 2);
        }),
    );

    it.effect(
      "keeps an immutable watcher tick cancelled when auto-refresh is off",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const immutable = config({ readMode: "immutable" });
          const source = yield* startSource(immutable, ports);
          yield* source.version();

          yield* source.emitDirEvent("zotero.sqlite");
          yield* source.reads.Configure({ ...immutable, autoRefresh: false });
          yield* TestClock.adjust("2 seconds");
          yield* source.version();

          expect(ports.prepareRead).toHaveBeenCalledOnce();
        }),
    );

    it.effect(
      "retains the snapshot on an unchanged push, while manual refresh still reopens it",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const before = source.events.length;

          yield* source.notifyExternalChange;
          yield* TestClock.adjust("2 seconds");
          yield* source.sawTags(["refreshing", "refreshing"], before);

          expect(ports.prepareRead).toHaveBeenCalledOnce();
          expect(ports.snapshotSource).toHaveBeenCalledTimes(2);
          const version = yield* source.version();
          expect(version).toBe(1);

          yield* source.reads.Refresh();
          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
        }),
    );

    it.effect(
      "refreshes a changed push using one pre-read source fingerprint",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          writeLibrary(dbPath, 2);
          const before = source.events.length;

          yield* source.notifyExternalChange;
          yield* TestClock.adjust("2 seconds");
          yield* source.sawTags(
            ["refreshing", "changed", "refreshing"],
            before,
          );

          const version = yield* source.version();
          expect(version).toBe(2);
          expect(ports.snapshotSource).toHaveBeenCalledTimes(2);
          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
        }),
    );

    it.effect(
      "retries an unchanged push after a failed refresh with held reads",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          ports.prepareRead.mockImplementationOnce(() =>
            Effect.fail(DbUnavailable.make({ message: "busy" })),
          );
          yield* Effect.flip(source.reads.Refresh());
          yield* source.idle();
          const before = source.events.length;

          yield* source.notifyExternalChange;
          yield* TestClock.adjust("2 seconds");
          yield* source.sawTags(
            ["refreshing", "changed", "refreshing"],
            before,
          );

          expect(ports.prepareRead).toHaveBeenCalledTimes(3);
          const version = yield* source.version();
          expect(version).toBe(1);
        }),
    );

    it.effect.each(["unreadable", "unstable"] as const)(
      "refreshes a push when its fingerprint is %s",
      (observation) =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const before = source.events.length;
          if (observation === "unreadable") {
            ports.snapshotSource.mockImplementationOnce(() =>
              Effect.fail(DbUnavailable.make({ message: "EIO" })),
            );
          } else {
            ports.snapshotSource.mockImplementationOnce((path) =>
              Effect.map(snapshotSource(path), (fingerprint) => ({
                ...fingerprint,
                wal: { state: "unstable" },
              })),
            );
          }

          yield* source.notifyExternalChange;
          yield* TestClock.adjust("2 seconds");
          yield* source.sawTags(
            ["refreshing", "changed", "refreshing"],
            before,
          );

          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
          const version = yield* source.version();
          expect(version).toBe(1);
        }),
    );

    it.effect(
      "keeps an unchanged trusted signal in Immutable Source mode",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(
            config({ readMode: "immutable" }),
            ports,
          );
          yield* source.idle();
          const before = source.events.length;

          yield* source.notifyExternalChange;
          yield* TestClock.adjust("2 seconds");
          yield* source.sawTags(
            ["refreshing", "changed", "refreshing"],
            before,
          );

          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
        }),
    );

    it.effect(
      "preserves manual force queued during a trusted fingerprint read",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const fingerprint = yield* snapshotSource(dbPath);
          const gate = Deferred.makeUnsafe<SourceFingerprint, never>();
          yield* Effect.addFinalizer(() => Deferred.succeed(gate, fingerprint));
          ports.snapshotSource.mockImplementationOnce(() =>
            awaitFingerprint(gate),
          );
          const before = source.events.length;

          yield* source.notifyExternalChange;
          yield* TestClock.adjust("2 seconds");
          yield* source.called("snapshotSource", 2);
          const forced = yield* Effect.forkChild(source.reads.Refresh(), {
            startImmediately: true,
          });
          yield* source.version();
          yield* Deferred.succeed(gate, fingerprint);
          yield* Fiber.join(forced);

          yield* source.sawTags(
            ["refreshing", "changed", "changed", "refreshing"],
            before,
          );
          expect(ports.prepareRead).toHaveBeenCalledTimes(3);
        }),
    );

    it.effect(
      "refreshes the new configuration when it changes during a trusted fingerprint read",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const next = join(dir, "next.sqlite");
          writeLibrary(next, 3);
          const fingerprint = yield* snapshotSource(dbPath);
          const gate = Deferred.makeUnsafe<SourceFingerprint, never>();
          yield* Effect.addFinalizer(() => Deferred.succeed(gate, fingerprint));
          ports.snapshotSource.mockImplementationOnce(() =>
            awaitFingerprint(gate),
          );
          const before = source.events.length;

          yield* source.notifyExternalChange;
          yield* TestClock.adjust("2 seconds");
          yield* source.called("snapshotSource", 2);
          yield* source.reads.Configure(config({ databasePath: next }));
          yield* Deferred.succeed(gate, fingerprint);

          yield* source.sawTags(
            ["refreshing", "changed", "changed", "refreshing"],
            before,
          );
          const version = yield* source.version();
          expect(version).toBe(3);
        }),
    );

    it.effect("refreshes when the source fingerprint cannot be read", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.version();

        ports.snapshotSource.mockImplementationOnce(() =>
          Effect.fail(DbUnavailable.make({ message: "EIO" })),
        );
        yield* source.emitDirEvent("zotero.sqlite");
        yield* TestClock.adjust("2 seconds");

        yield* source.called("prepareRead", 2);
      }),
    );

    it.effect(
      "keeps a watcher tick armed across the rebind that follows a refresh",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.version();

          const held = holdRead(ports);
          const refresh = yield* Effect.forkChild(source.reads.Refresh(), {
            startImmediately: true,
          });
          yield* source.called("prepareRead", 2);

          yield* source.emitDirEvent("zotero.sqlite");
          yield* held.release();
          yield* Fiber.join(refresh);
          writeLibrary(dbPath, 2);

          yield* TestClock.adjust("2 seconds");
          yield* source.until(
            () => source.tags().filter((tag) => tag === "changed").length >= 3,
          );
          expect(source.tags().filter((tag) => tag === "changed")).toHaveLength(
            3,
          );
          const version = yield* source.version();
          expect(version).toBe(2);
        }),
    );

    it.effect("gates the next tick again once a trusted burst has fired", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.idle();

        writeLibrary(dbPath, 2);
        const before = source.events.length;
        yield* source.notifyExternalChange;
        yield* TestClock.adjust("2 seconds");
        yield* source.sawTags(["refreshing", "changed", "refreshing"], before);

        yield* source.emitDirEvent("zotero.sqlite");
        yield* TestClock.adjust("2 seconds");
        yield* source.called("snapshotSource", 3);
        yield* source.version();

        expect(ports.prepareRead).toHaveBeenCalledTimes(2);
      }),
    );

    it.effect("keeps a pending push when auto-refresh is switched off", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.version();

        writeLibrary(dbPath, 2);
        yield* source.notifyExternalChange;
        yield* source.reads.Configure(config({ autoRefresh: false }));
        yield* TestClock.adjust("2 seconds");

        yield* source.called("prepareRead", 2);
      }),
    );

    it.effect(
      "cancels an untrusted tick when auto-refresh is switched off",
      () =>
        Effect.gen(function* () {
          const { ports, watchers } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.version();

          writeLibrary(dbPath, 2);
          yield* source.emitDirEvent("zotero.sqlite");
          yield* source.reads.Configure(config({ autoRefresh: false }));
          yield* TestClock.adjust("2 seconds");
          yield* source.version();

          expect(ports.prepareRead).toHaveBeenCalledOnce();
          expect(watchers.every((w) => w.closed)).toBe(true);
        }),
    );

    it.effect(
      "drops a tick that outlives the auto-refresh switch inside the gate",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.version();

          const gate = Deferred.makeUnsafe<SourceFingerprint, never>();
          ports.snapshotSource.mockImplementationOnce(() =>
            awaitFingerprint(gate),
          );
          writeLibrary(dbPath, 2);
          yield* source.emitDirEvent("zotero.sqlite");
          yield* TestClock.adjust("2 seconds");
          yield* source.called("snapshotSource", 2);

          yield* source.reads.Configure(config({ autoRefresh: false }));
          const snapshotSourceResult = yield* snapshotSource(dbPath);
          yield* Deferred.succeed(gate, snapshotSourceResult);
          yield* source.version();

          expect(ports.prepareRead).toHaveBeenCalledOnce();
        }),
    );
  });

  describe("clone checks", () => {
    const growLibrary = (rows: number) => {
      using sqlite = new DatabaseSync(dbPath);
      sqlite.exec(
        `create table if not exists padding (value blob);
         with recursive n(i) as (select 1 union all select i + 1 from n where i < ${rows})
         insert into padding select randomblob(1024) from n;`,
      );
    };

    for (const readMode of ["copy", "auto"] as const)
      it.effect(
        `reads only the header of the database file for a Companion refresh (${readMode})`,
        () =>
          Effect.gen(function* () {
            let copies = 0;
            const fileSystem = layerNodeFileSystemWith((fs) => ({
              watch: fakeWatch,
              copyFile: (from, to) =>
                Effect.andThen(
                  Effect.sync(() => {
                    if (from === dbPath) copies += 1;
                  }),
                  fs.copyFile(from, to),
                ),
            }));
            const { ports, reads, holdCheck, checked } = testPorts();
            const source = yield* startSource(
              config({ readMode }),
              ports,
              fileSystem,
            );
            yield* source.idle();
            yield* checked(1);
            const measured: number[] = [];
            for (const rows of [256, 4096]) {
              growLibrary(rows);
              fileReads.clear();
              copies = 0;
              const hold = holdCheck();
              const before = source.events.length;

              yield* source.reads.NotifyExternalChange();
              yield* source.until(() =>
                tagsSince(source.events, before).includes("changed"),
              );

              measured.push(sourceBytesRead());
              expect(copies).toBe(reads.at(-1)!.reflinked ? 0 : 1);
              yield* hold.release;
              yield* source.idle();
            }
            expect(measured[0]).toBeLessThan(4096);
            expect(measured[1]).toBe(measured[0]);
          }),
      );

    it.effect("serves a clone before its quick check", () =>
      Effect.gen(function* () {
        const { ports, checks, reads, verdicts, holdCheck, checked } =
          testPorts();
        const source = yield* startSource(config({ readMode: "auto" }), ports);
        yield* source.idle();
        yield* checked(1);
        writeLibrary(dbPath, 2);
        checks.length = 0;
        fileReads.clear();
        const hold = holdCheck();
        const before = source.events.length;

        yield* source.reads.NotifyExternalChange();
        yield* source.until(() =>
          tagsSince(source.events, before).includes("changed"),
        );

        const version = yield* source.version();
        expect(version).toBe(2);
        expect(verdicts).toHaveLength(1);
        const clone = reads.at(-1)!;
        yield* hold.release;
        yield* checked(2);
        expect(checks).toEqual(["quick"]);
        expect(verdicts.at(-1)).toMatchObject({
          path: clone.path,
          passed: true,
        });
        expect(fileReads.get(clone.path) ?? 0).toBe(
          clone.reflinked ? statSync(clone.path).size : 0,
        );
      }),
    );

    it.effect(
      "runs a checked refresh when the quick check of a served clone fails",
      () =>
        Effect.gen(function* () {
          const { ports, checks, checked } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          yield* checked(1);
          breakNotNull(dbPath);
          checks.length = 0;
          const before = source.events.length;

          yield* source.reads.NotifyExternalChange();
          yield* source.until(() =>
            tagsSince(source.events, before).includes("degraded"),
          );
          yield* source.idle();

          expect(
            tagsSince(source.events, before).filter(
              (tag) => tag !== "refreshing",
            ),
          ).toEqual(["changed", "refresh-failed", "degraded"]);
          expect(
            source.events.find((event) => event._tag === "refresh-failed"),
          ).toHaveProperty(
            "error.message",
            "SQLite rejected the database read snapshot",
          );
          expect(
            source.events.find((event) => event._tag === "degraded"),
          ).toHaveProperty("served", true);
          expect(checks).toEqual(["quick", "quick"]);
          expect(ports.prepareRead).toHaveBeenCalledTimes(3);
        }),
    );

    it.effect(
      "serves the first clone at start-up, then degrades when it fails its check",
      () =>
        Effect.gen(function* () {
          breakNotNull(dbPath);
          const { ports, checks } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.until(() => source.tags().includes("degraded"));
          yield* source.idle();

          expect(source.tags().filter((tag) => tag !== "refreshing")).toEqual([
            "changed",
            "refresh-failed",
            "degraded",
          ]);
          expect(checks).toEqual(["quick", "quick"]);
          const version = yield* source.version();
          expect(version).toBe(1);
        }),
    );

    it.effect(
      "serves a second clone when only the first copy fails its check",
      () =>
        Effect.gen(function* () {
          const { ports, checks, checked } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          yield* checked(1);
          writeLibrary(dbPath, 2);
          checks.length = 0;
          ports.verifySnapshot.mockImplementationOnce(() =>
            Effect.fail(DbUnavailable.make({ message: "torn copy" })),
          );
          const before = source.events.length;

          yield* source.reads.NotifyExternalChange();
          yield* source.until(
            () =>
              tagsSince(source.events, before).filter(
                (tag) => tag === "changed",
              ).length === 2,
          );
          yield* source.idle();
          yield* checked(2);

          expect(tagsSince(source.events, before)).not.toContain(
            "refresh-failed",
          );
          expect(checks).toEqual(["quick"]);
          const version = yield* source.version();
          expect(version).toBe(2);
        }),
    );

    it.effect("checks before it serves after a failed refresh", () =>
      Effect.gen(function* () {
        const { ports, checks, checked } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.idle();
        yield* checked(1);
        breakNotNull(dbPath);
        yield* source.reads.NotifyExternalChange();
        yield* source.until(() => source.tags().includes("degraded"));
        yield* source.idle();
        checks.length = 0;
        const before = source.events.length;

        yield* source.reads.NotifyExternalChange();
        yield* source.until(() =>
          tagsSince(source.events, before).includes("refresh-failed"),
        );
        yield* source.idle();

        expect(tagsSince(source.events, before)).not.toContain("changed");
        expect(checks).toEqual(["quick"]);
      }),
    );

    it.live(
      "stops the check of a clone that a newer clone replaces, and removes its directory",
      () =>
        Effect.gen(function* () {
          const { ports, reads, verdicts, holdCheck, checked } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          yield* checked(1);
          writeLibrary(dbPath, 2);
          holdCheck();
          const before = source.events.length;
          yield* source.reads.NotifyExternalChange();
          yield* source.until(() =>
            tagsSince(source.events, before).includes("changed"),
          );
          yield* source.idle();
          const replaced = reads.at(-1)!;

          writeLibrary(dbPath, 3);
          yield* source.reads.NotifyExternalChange();
          yield* checked(2);
          yield* source.idle();

          yield* eventually(() => !existsSync(dirname(replaced.path)));
          expect(verdicts.map(({ path }) => path)).not.toContain(replaced.path);
          const version = yield* source.version();
          expect(version).toBe(3);
        }),
    );
  });

  describe("damage found by a read", () => {
    it.effect(
      "runs the full check on a clone that reports damage and refreshes from the source",
      () =>
        Effect.gen(function* () {
          const { ports, reads, checks, checked } = testPorts();
          const source = yield* startSource(config(), ports);
          const version = yield* source.version();
          expect(version).toBe(1);
          yield* source.idle();
          yield* checked(1);
          damage(reads.at(-1)!.path);
          const before = source.events.length;

          const error = yield* Effect.flip(source.reads.Libraries({}));

          expect(error).toMatchObject({ _tag: "DbUnavailable" });
          yield* source.sawTags(
            ["refreshing", "changed", "refreshing"],
            before,
          );
          expect(checks).toEqual(["quick", "full", "full"]);
          const keptVersion = yield* source.version();
          expect(keptVersion).toBe(1);
        }),
    );

    it.effect(
      "rejects the next clone of a source that passes the quick check and fails the full check",
      () =>
        Effect.gen(function* () {
          breakIndexKeepQuick(dbPath);
          const { ports, checks, checked } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.sawTags(["refreshing", "changed", "refreshing"]);
          yield* checked(1);
          const before = source.events.length;

          const error = yield* Effect.flip(source.reads.Libraries({}));

          expect(error).toMatchObject({ _tag: "DbUnavailable" });
          yield* source.sawTags(
            ["refreshing", "refresh-failed", "refreshing"],
            before,
          );
          expect(checks).toEqual(["quick", "full", "full"]);
          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
        }),
    );

    it.effect(
      "keeps the clone when the full check passes after a read error",
      () =>
        Effect.gen(function* () {
          const { ports, reads, releases, checked } = testPorts();
          const source = yield* startSource(config(), ports);
          const version = yield* source.version();
          expect(version).toBe(1);
          yield* source.idle();
          yield* checked(1);
          damage(reads.at(-1)!.path);
          ports.verifySnapshot.mockImplementationOnce(() => Effect.void);
          const before = source.events.length;

          yield* Effect.flip(source.reads.Libraries({}));
          yield* source.called("damageChecked", 1);
          expect(ports.verifySnapshot).toHaveBeenCalledTimes(2);
          const again = yield* Effect.flip(source.reads.Libraries({}));
          yield* source.called("damageChecked", 2);
          yield* source.notifyExternalChange;
          yield* source.sawTags(["refreshing", "refreshing"], before);

          expect(again).toMatchObject({ _tag: "DbUnavailable" });
          expect(reads).toHaveLength(1);
          expect(releases).toEqual([]);
        }),
    );
  });

  describe("clone taken during a write", () => {
    it.effect(
      "rejects a clone of a source that changes during the copy, serves the next one and keeps the fingerprint of that one",
      () =>
        Effect.gen(function* () {
          let writeDuringCopy = false;
          const written = Deferred.makeUnsafe<void>();
          const fileSystem = layerNodeFileSystemWith((fs) => ({
            watch: fakeWatch,
            copyFile: (from, to) =>
              Effect.andThen(
                fs.copyFile(from, to),
                Effect.sync(() => {
                  if (writeDuringCopy && from === dbPath) {
                    writeDuringCopy = false;
                    writeLibrary(dbPath, 3);
                    Deferred.doneUnsafe(written, Exit.void);
                  }
                }),
              ),
          }));
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports, fileSystem);
          yield* source.idle();
          writeLibrary(dbPath, 2);
          writeDuringCopy = true;
          const before = source.events.length;
          const retry = source.debounced();

          yield* source.reads.NotifyExternalChange();
          yield* Deferred.await(written);
          yield* retry;
          yield* TestClock.adjust("25 millis");
          yield* source.sawTags(
            ["refreshing", "changed", "refreshing"],
            before,
          );

          const version = yield* source.version();
          expect(version).toBe(3);
          const served = source.events.length;
          yield* source.notifyExternalChange;
          yield* source.sawTags(["refreshing", "refreshing"], served);
          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
        }),
    );
  });

  describe("refresh wait", () => {
    it.effect(
      "gives one clone for a Companion signal during a watcher refresh",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          writeLibrary(dbPath, 2);
          const held = holdRead(ports);
          const before = source.events.length;

          yield* source.emitDirEvent("zotero.sqlite");
          yield* TestClock.adjust("300 millis");
          yield* source.called("prepareRead", 2);
          yield* source.reads.NotifyExternalChange();
          yield* source.version();
          yield* held.release();
          yield* source.sawTags(
            ["refreshing", "changed", "refreshing"],
            before,
          );
          yield* source.idle();

          const version = yield* source.version();
          expect(version).toBe(2);
          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
        }),
    );

    it.effect(
      "gives one clone for a write whose clone echoes on the watcher during the refresh",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          writeLibrary(dbPath, 2);
          const held = holdRead(ports);
          const before = source.events.length;

          yield* source.emitDirEvent("zotero.sqlite");
          yield* TestClock.adjust("300 millis");
          yield* source.called("prepareRead", 2);
          yield* source.emitDirEvent("zotero.sqlite");
          yield* TestClock.adjust("300 millis");
          yield* source.called("snapshotSource", 3);
          yield* source.version();
          yield* held.release();
          yield* source.sawTags(
            ["refreshing", "changed", "refreshing"],
            before,
          );

          const version = yield* source.version();
          expect(version).toBe(2);
          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
        }),
    );

    it.effect("starts a refresh for a Companion signal without a wait", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.idle();
        writeLibrary(dbPath, 2);
        const before = source.events.length;

        yield* source.reads.NotifyExternalChange();
        yield* source.sawTags(["refreshing", "changed", "refreshing"], before);

        const version = yield* source.version();
        expect(version).toBe(2);
      }),
    );

    it.effect(
      "gives one refresh for a burst of watcher events after 300 ms",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          writeLibrary(dbPath, 2);
          fileReads.clear();
          const before = source.events.length;

          yield* source.emitDirEvent("zotero.sqlite");
          yield* source.emitDirEvent("zotero.sqlite");
          yield* source.emitDirEvent("zotero.sqlite");
          yield* TestClock.adjust("299 millis");
          yield* source.version();
          expect(ports.prepareRead).toHaveBeenCalledOnce();

          yield* TestClock.adjust("1 millis");
          yield* source.called("prepareRead", 2);
          yield* source.sawTags(
            ["refreshing", "changed", "refreshing"],
            before,
          );
          const version = yield* source.version();
          expect(version).toBe(2);
          yield* TestClock.adjust("2 seconds");
          yield* source.idle();
          expect(ports.prepareRead).toHaveBeenCalledTimes(2);
          expect(sourceBytesRead()).toBeLessThan(4096);
        }),
    );

    it.effect("checks the source 300 ms after one WAL event", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.idle();
        const before = source.count("snapshotSource");

        yield* source.emitDirEvent("zotero.sqlite-wal");
        yield* TestClock.adjust("299 millis");
        yield* source.version();
        expect(source.count("snapshotSource")).toBe(before);

        yield* TestClock.adjust("1 millis");
        yield* source.called("snapshotSource", before + 1);
      }),
    );

    it.effect(
      "checks the source each 10 seconds while WAL events continue",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          const before = source.count("snapshotSource");

          for (let event = 1; event <= 250; event++) {
            yield* source.emitDirEvent("zotero.sqlite-wal");
            yield* TestClock.adjust("100 millis");
            if (event === 100) {
              yield* source.called("snapshotSource", before + 1);
            }
            if (event === 200) {
              yield* source.called("snapshotSource", before + 2);
            }
          }
          yield* TestClock.adjust("199 millis");
          yield* source.version();
          expect(source.count("snapshotSource")).toBe(before + 2);

          yield* TestClock.adjust("1 millis");
          yield* source.called("snapshotSource", before + 3);
        }),
    );

    it.effect(
      "refreshes after a 10 second check that a later WAL event overlaps",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.idle();
          writeLibrary(dbPath, 2);
          const gate = Deferred.makeUnsafe<SourceFingerprint, never>();
          ports.snapshotSource.mockImplementationOnce(() =>
            awaitFingerprint(gate),
          );
          const before = source.count("snapshotSource");

          for (let event = 1; event <= 100; event++) {
            yield* source.emitDirEvent("zotero.sqlite-wal");
            yield* TestClock.adjust("100 millis");
          }
          yield* source.called("snapshotSource", before + 1);
          yield* source.emitDirEvent("zotero.sqlite-wal");
          const fingerprint = yield* snapshotSource(dbPath);
          yield* Deferred.succeed(gate, fingerprint);

          yield* source.called("prepareRead", 2);
          yield* source.until(
            () => source.tags().filter((tag) => tag === "changed").length >= 2,
          );
          const version = yield* source.version();
          expect(version).toBe(2);
        }),
    );
  });

  describe("lifetime guards", () => {
    it.effect("drops a tick whose gate check outlives teardown", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.version();

        const gate = Deferred.makeUnsafe<SourceFingerprint, never>();
        ports.snapshotSource.mockImplementationOnce(() =>
          awaitFingerprint(gate),
        );
        writeLibrary(dbPath, 2);
        yield* source.emitDirEvent("zotero.sqlite");
        yield* TestClock.adjust("2 seconds");
        yield* source.called("snapshotSource", 2);

        yield* source.close();
        const snapshotSourceResult = yield* snapshotSource(dbPath);
        yield* Deferred.succeed(gate, snapshotSourceResult);

        expect(ports.prepareRead).toHaveBeenCalledOnce();
      }),
    );

    it.effect(
      "releases a read that lands after teardown and opens nothing on it",
      () =>
        Effect.gen(function* () {
          const { ports, watchers, releases, trackRead } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.version();
          const boundAtStartup = watchers.length;

          const acquired = Deferred.makeUnsafe<PreparedRead>();
          const late = Deferred.makeUnsafe<void>();
          ports.prepareRead.mockImplementationOnce((mode, path, fingerprint) =>
            trackRead(mode, path, {
              fingerprint,
              landing: (read) =>
                Effect.uninterruptible(
                  Effect.andThen(
                    Deferred.succeed(acquired, read),
                    Deferred.await(late),
                  ),
                ),
            }),
          );
          yield* source.idle();
          const before = source.events.length;
          yield* Effect.forkScoped(source.reads.Refresh());
          const read = yield* Deferred.await(acquired);
          const closing = yield* Effect.forkChild(source.close(), {
            startImmediately: true,
          });
          yield* Deferred.succeed(late, undefined);
          yield* Fiber.join(closing);

          expect(releases).toContain(read);
          yield* Effect.promise(() =>
            expect(readdir(dirname(read.path))).rejects.toMatchObject({
              code: "ENOENT",
            }),
          );

          expect(watchers).toHaveLength(boundAtStartup);
          expect(watchers.every((w) => w.closed)).toBe(true);
          expect(tagsSince(source.events, before)).not.toContain("changed");
        }),
    );

    it.effect("reports nothing when a read fails after teardown", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.version();

        const late = Deferred.makeUnsafe<PreparedRead, DbUnavailable>();
        ports.prepareRead.mockImplementationOnce(() => Deferred.await(late));
        yield* source.idle();
        const before = source.events.length;
        yield* Effect.forkScoped(source.reads.Refresh());
        yield* source.called("prepareRead", 2);
        yield* source.close();
        yield* Deferred.fail(late, DbUnavailable.make({ message: "gone" }));

        const tags = tagsSince(source.events, before);
        expect(tags).not.toContain("refresh-failed");
        expect(tags).not.toContain("degraded");
      }),
    );

    it.effect(
      "leaves nothing open when teardown lands while the old read is released",
      () =>
        Effect.gen(function* () {
          const { ports, watchers, reads, releases, releaseGate } = testPorts();
          const source = yield* startSource(config(), ports);
          yield* source.version();

          const gate = {
            entered: Deferred.makeUnsafe<void>(),
            release: Deferred.makeUnsafe<void>(),
          };
          yield* Ref.set(releaseGate, gate);
          yield* Effect.forkScoped(source.reads.Refresh());
          yield* Deferred.await(gate.entered);
          const closing = yield* Effect.forkChild(source.close(), {
            startImmediately: true,
          });
          yield* Deferred.succeed(gate.release, undefined);
          yield* Fiber.join(closing);

          expect(releases).toHaveLength(2);
          expect(releases).toEqual(expect.arrayContaining(reads));
          expect(watchers.every((w) => w.closed)).toBe(true);
        }),
    );

    it.effect("closes every client and releases every read on teardown", () =>
      Effect.gen(function* () {
        const { ports, reads, releases } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.version();
        yield* source.reads.Refresh();
        expect(reads).toHaveLength(2);
        yield* source.close();
        expect(releases).toEqual(reads);
      }),
    );
  });

  describe("db-file-missing signal", () => {
    const missing = () => join(dir, "absent", "zotero.sqlite");

    it.effect("emits once when the database file is absent", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(
          config({ databasePath: missing() }),
          ports,
        );
        yield* source.sawTags([
          "refreshing",
          "refresh-failed",
          "db-file-missing",
          "degraded",
          "refreshing",
        ]);
      }),
    );

    it.effect(
      "reaches a subscriber that arrives after the first open failed",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const seed = yield* Effect.gen(function* () {
            const reads = yield* makeInProcessClient({
              snapshotRevision,
              itemSearch: layerFixtureItemSearch,
            });
            yield* Effect.flip(reads.Libraries({}));
            const pull = yield* Stream.toPull(reads.Changes());
            return yield* pull;
          }).pipe(
            Effect.scoped,
            Effect.provide(
              testSource({
                ports,
                initial: config({ databasePath: missing() }),
              }),
            ),
          );
          expect(seed.map((event) => event._tag)).toEqual([
            "state",
            "db-file-missing",
          ]);
        }),
    );

    it.effect(
      "does not emit a second time on a later failure in the same lifetime",
      () =>
        Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(
            config({ databasePath: missing() }),
            ports,
          );
          yield* source.idle();
          const before = source.events.length;
          yield* Effect.ignore(source.reads.Refresh());
          yield* source.sawTags(
            ["refreshing", "refresh-failed", "degraded", "refreshing"],
            before,
          );
        }),
    );

    it.effect("emits again when the database goes missing after recovery", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(
          config({ databasePath: missing() }),
          ports,
        );
        yield* source.sawTags([
          "refreshing",
          "refresh-failed",
          "db-file-missing",
          "degraded",
          "refreshing",
        ]);

        const beforeRecovery = source.events.length;
        yield* source.reads.Configure(config());
        yield* source.sawTags(
          ["refreshing", "changed", "refreshing"],
          beforeRecovery,
        );
        const version = yield* source.version();
        expect(version).toBe(1);

        const before = source.events.length;
        yield* source.reads.Configure(config({ databasePath: missing() }));
        yield* source.until(() => {
          const last = source.events.slice(before).at(-1);
          return last?._tag === "refreshing" && !last.active;
        });
        expect(tagsSince(source.events, before)).toEqual([
          "refreshing",
          "refresh-failed",
          "db-file-missing",
          "refreshing",
        ]);
      }),
    );

    it.effect("does not emit when the file exists but cannot be read", () =>
      Effect.gen(function* () {
        yield* Effect.promise(() => writeFile(dbPath, "not a database"));
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.sawTags([
          "refreshing",
          "refresh-failed",
          "degraded",
          "refreshing",
        ]);
      }),
    );

    it.effect("reports access denial as a source error", () =>
      Effect.gen(function* () {
        const denied = PlatformError.systemError({
          _tag: "PermissionDenied",
          module: "FileSystem",
          method: "access",
          pathOrDescriptor: dbPath,
        });
        const fileSystem = layerNodeFileSystemWith((fs) => ({
          watch: fakeWatch,
          exists: (path) =>
            path === dbPath ? Effect.fail(denied) : fs.exists(path),
        }));
        const source = yield* startSource(
          config(),
          {
            prepareRead: () =>
              Effect.fail(DbUnavailable.make({ message: "Permission denied" })),
          },
          fileSystem,
        );
        yield* source.idle();
        const late = yield* Stream.toPull(source.reads.Changes());

        expect(
          source.events.find((event) => event._tag === "refresh-failed"),
        ).toMatchObject({ error: { message: "Permission denied" } });
        expect({ live: source.tags(), seed: yield* late }).toMatchObject({
          live: ["refreshing", "refresh-failed", "degraded", "refreshing"],
          seed: [
            {
              _tag: "state",
              state: "degraded",
              error: { message: "Permission denied" },
            },
          ],
        });
      }),
    );

    it.effect("emits nothing on a healthy open", () =>
      Effect.gen(function* () {
        const { ports } = testPorts();
        const source = yield* startSource(config(), ports);
        yield* source.sawTags(["refreshing", "changed", "refreshing"]);
      }),
    );
  });

  describe("the schema version log", () => {
    const stampVersions = (versions: {
      userdata: number;
      compatibility: number;
    }) => {
      using sqlite = new DatabaseSync(dbPath);
      sqlite.exec("delete from version");
      const insert = sqlite.prepare(
        "insert into version (schema, version) values (?, ?)",
      );
      insert.run("userdata", versions.userdata);
      insert.run("compatibility", versions.compatibility);
    };

    const schemaLog = () => {
      const records: {
        level: string;
        message: string;
        userdata: unknown;
        compatibility: unknown;
      }[] = [];
      const logger = Logger.make(({ message, logLevel, fiber }) => {
        const text = [message].flat().map(String).join(" ");
        if (!text.startsWith("Zotero schema version")) return;
        const annotations = fiber.getRef(References.CurrentLogAnnotations);
        records.push({
          level: logLevel,
          message: text,
          userdata: annotations.userdata,
          compatibility: annotations.compatibility,
        });
      });
      return { records, layer: Logger.layer([logger]) };
    };

    it.effect(
      "logs a Zotero 10.0.9 database at info once, and a warning when its versions leave the range, while reads go on",
      () => {
        const log = schemaLog();
        return Effect.gen(function* () {
          stampVersions({ userdata: 131, compatibility: 9 });
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          const version = yield* source.version();
          expect(version).toBe(1);

          writeLibrary(dbPath, 2);
          yield* source.reads.Refresh();
          const refreshedVersion = yield* source.version();
          expect(refreshedVersion).toBe(2);

          const newer = SUPPORTED_SCHEMA_VERSIONS.userdata.max + 1;
          stampVersions({ userdata: newer, compatibility: 9 });
          writeLibrary(dbPath, 3);
          yield* source.reads.Refresh();
          const stampedVersion = yield* source.version();
          expect(stampedVersion).toBe(3);

          expect(log.records).toEqual([
            {
              level: "Info",
              message: "Zotero schema version is within the supported range",
              userdata: 131,
              compatibility: 9,
            },
            {
              level: "Warn",
              message:
                "Zotero schema version is outside the range ZotLit is verified against",
              userdata: newer,
              compatibility: 9,
            },
          ]);
        }).pipe(Effect.provide(log.layer));
      },
    );

    it.effect(
      "logs a database without version rows as outside the range and reads it",
      () => {
        const log = schemaLog();
        return Effect.gen(function* () {
          const { ports } = testPorts();
          const source = yield* startSource(config(), ports);
          const version = yield* source.version();
          expect(version).toBe(1);

          expect(log.records).toEqual([
            {
              level: "Warn",
              message:
                "Zotero schema version is outside the range ZotLit is verified against",
              userdata: null,
              compatibility: null,
            },
          ]);
        }).pipe(Effect.provide(log.layer));
      },
    );
  });
});
