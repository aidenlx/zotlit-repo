import type { EffectiveReadMode } from "#contract/rpc.ts";
import type { FileReadsConfig, ReadsConfig } from "#contract/rpc.ts";
import type { OpenClient, ReadCopy } from "#worker/connection.ts";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberHandle,
  FileSystem,
  Layer,
  Queue,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { getSchemaVersions, SUPPORTED_SCHEMA_VERSIONS } from "@zotlit/db";
import type { ZoteroDatabase, ZoteroSchemaVersions } from "@zotlit/db";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import type { CloneMethod } from "@zotlit/obsidian-desktop/clone-file.ts";
import { refusalFacts } from "@zotlit/obsidian-desktop/clone-file.ts";
import {
  ZOTERO_DB_FILENAME,
  ZOTERO_WAL_FILENAME,
} from "@zotlit/plugin-kernel/constants.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import type { LogText } from "@zotlit/shared/log-text";
import { failureFacts, logText } from "@zotlit/shared/log-text";

import { closeClient, nodeClient, watchCorruption } from "./node-client.ts";
import { readParentBeside } from "./read-parent.ts";
import type {
  PreparedRead,
  ReadFallbackReason,
  SourceFingerprint,
} from "./read-source.ts";
import {
  buildSqliteUri,
  checkClone,
  mainIdentitiesEqual,
  prepareRead,
  snapshotSource,
  sourceFingerprintsEqual,
  walGenerationSize,
} from "./read-source.ts";
import { reapReadClones } from "./reap-temps.ts";
import type { SnapshotCheck } from "./snapshot-integrity-check.ts";
import { verifySnapshotInProcess } from "./snapshot-integrity-check.ts";
import type { VerifySnapshot } from "./snapshot-integrity.ts";
import { sourceFile } from "./source-file.ts";

import { makeStateFeed } from "#contract/change-feed.ts";
import { DbUnavailable, fileConfigOf } from "#contract/rpc.ts";
import {
  Connection,
  makeClientRef,
  makeDatabaseGenerations,
  toDbUnavailable,
  validateClient,
} from "#worker/connection.ts";
import { fileSourceIdentity } from "#worker/connection.ts";

const WATCH_DEBOUNCE_MS = 300;
const WATCH_MAX_WAIT_MS = 10_000;
const REOPEN_CHECK = Duration.seconds(2);

class WatchFailed extends Schema.TaggedError<
  WatchFailed,
  { readonly brand: unique symbol }
>()("WatchFailed", { path: Schema.String, cause: Schema.Defect() }) {}

const logDebug = (message: string, annotations: Record<string, unknown> = {}) =>
  Effect.logDebug(message).pipe(
    Effect.annotateLogs(annotations),
    withLogCategory("zotero-reads"),
  );

const logInfo = (message: string, annotations: Record<string, unknown> = {}) =>
  Effect.logInfo(message).pipe(
    Effect.annotateLogs(annotations),
    withLogCategory("zotero-reads"),
  );

const logWarning = (
  message: string,
  annotations: Record<string, unknown> = {},
) =>
  Effect.logWarning(message).pipe(
    Effect.annotateLogs(annotations),
    withLogCategory("zotero-reads"),
  );

const logWarningCause = (
  message: string,
  error: unknown,
  annotations: Record<string, unknown> = {},
) =>
  Effect.logWarning(message).pipe(
    Effect.annotateLogs(annotations),
    Effect.annotateLogs({ failure: failureFacts(error) }),
    withLogCategory("zotero-reads"),
  );

export interface SourcePorts {
  prepareRead: (
    mode: FileReadsConfig["readMode"],
    path: string,
    fingerprint: SourceFingerprint | null,
  ) => Effect.Effect<
    PreparedRead,
    DbUnavailable,
    Scope.Scope | FileSystem.FileSystem
  >;
  snapshotSource: (
    path: string,
  ) => Effect.Effect<SourceFingerprint, DbUnavailable>;
  createClient: (uri: string, onCorruption: () => void) => NodeDatabaseClient;
  verifySnapshot: VerifySnapshot;
  reapReadClones: (options: {
    parent: string;
  }) => Effect.Effect<unknown, DbUnavailable, FileSystem.FileSystem>;
}

const defaultPorts: Omit<SourcePorts, "prepareRead"> = {
  snapshotSource,
  createClient: (uri, onCorruption) =>
    connectClient(watchCorruption(new DatabaseSync(uri), onCorruption)),
  verifySnapshot: verifySnapshotInProcess,
  reapReadClones,
};

export interface SourceOptions {
  clone: CloneMethod;
  snapshotOwner?: string;
  ports?: Partial<SourcePorts>;
  initial?: FileReadsConfig | null;
  deferOpen?: boolean;
  onDamageChecked?: () => Effect.Effect<void>;
}

interface WatchSignal {
  filename?: string;
}

type RefreshCheck = "after" | SnapshotCheck;

interface RefreshRequest {
  skipUnchanged: boolean;
  fingerprint: SourceFingerprint | null;
  check: RefreshCheck;
  done: Deferred.Deferred<void, DbUnavailable>;
}

const CHECK_ORDER: ReadonlyArray<RefreshCheck> = ["after", "quick", "full"];

const strongestCheck = (checks: ReadonlyArray<RefreshCheck>): RefreshCheck =>
  CHECK_ORDER[
    Math.max(0, ...checks.map((check) => CHECK_ORDER.indexOf(check)))
  ]!;

const checkOf = (requests: ReadonlyArray<RefreshRequest>): RefreshCheck =>
  strongestCheck(requests.map(({ check }) => check));

export function layerSource(
  options: SourceOptions,
): Layer.Layer<Connection, never, FileSystem.FileSystem> {
  const { clone, snapshotOwner: owner } = options;
  const ports: SourcePorts = {
    ...defaultPorts,
    prepareRead: (mode, path, fingerprint) =>
      prepareRead(mode, path, { clone, owner, fingerprint }),
    ...options.ports,
  };

  return Layer.effect(Connection)(
    Effect.gen(function* () {
      const lifetime = yield* Scope.Scope;
      const fs = yield* FileSystem.FileSystem;
      const state = yield* Ref.make<{
        config: FileReadsConfig | null;
        state: "loading" | "ready" | "degraded";
        lastError: DbUnavailable | null;
        hasClient: boolean;
        sourcePath: string | null;
        moved: boolean;
        readMode: EffectiveReadMode | null;
        fingerprint: SourceFingerprint | null;
        schemaVersions: ZoteroSchemaVersions | null;
        sweptReadParent: string | null;
        missingDbSignalled: boolean;
        servedCloneFailed: boolean;
      }>({
        config: null,
        state: "loading",
        lastError: null,
        hasClient: false,
        sourcePath: null,
        moved: false,
        readMode: null,
        fingerprint: null,
        schemaVersions: null,
        sweptReadParent: null,
        missingDbSignalled: false,
        servedCloneFailed: false,
      });
      const loggedFallbacks = yield* Ref.make(
        new Set<ReadFallbackReason["reason"]>(),
      );
      const mainWatcherScope = yield* Ref.make<Scope.Closeable | null>(null);
      const walWatcherScope = yield* Ref.make<Scope.Closeable | null>(null);
      let watchedFile: string | null = null;
      const watchBinds = yield* Semaphore.make(1);
      const watchSignals = yield* Queue.unbounded<WatchSignal>();
      const watchTimer = yield* Ref.make<Fiber.Fiber<void> | null>(null);
      const watchDeadline = yield* Ref.make<number | null>(null);
      const refreshRequests = yield* Queue.unbounded<RefreshRequest>();
      const damagedReads = yield* Queue.unbounded<string>();
      const servedClone = yield* Ref.make<string | null>(null);
      const checkedClone = yield* Ref.make<string | null>(null);
      const firstSettled = yield* Deferred.make<void>();
      const held = yield* Ref.make(
        Boolean(options.initial && options.deferOpen),
      );

      const closeWatcherScopes = Effect.gen(function* () {
        const main = yield* Ref.getAndSet(mainWatcherScope, null);
        const wal = yield* Ref.getAndSet(walWatcherScope, null);
        yield* Effect.all(
          [
            main ? Scope.close(main, Exit.void) : Effect.void,
            wal ? Scope.close(wal, Exit.void) : Effect.void,
          ],
          { concurrency: "unbounded" },
        );
      });
      const reopening = yield* FiberHandle.make();
      const cancelWatchTimer = Effect.gen(function* () {
        const timer = yield* Ref.getAndSet(watchTimer, null);
        if (timer) yield* Fiber.interrupt(timer);
      });
      yield* Effect.addFinalizer(() =>
        Effect.andThen(closeWatcherScopes, cancelWatchTimer),
      );
      const { publish, changes } = yield* makeStateFeed(() => {
        const current = Ref.getUnsafe(state);
        return {
          state: current.state,
          error: current.lastError,
          readMode: current.readMode,
          moved: current.moved,
          served: current.hasClient,
          missing: current.missingDbSignalled,
        };
      });
      const databaseGenerations = makeDatabaseGenerations();
      const readCopies = new WeakMap<ZoteroDatabase, ReadCopy>();
      let copies = 0;
      const clients = yield* makeClientRef(
        Effect.failSync(
          () =>
            Ref.getUnsafe(state).lastError ??
            DbUnavailable.make({ message: "No database source is open" }),
        ),
      );

      const reapReadParent = Effect.fnUntraced(function* (path: string) {
        const parent = readParentBeside(path);
        const fresh = yield* Ref.modify(state, (current) =>
          current.sweptReadParent === parent
            ? [false, current]
            : [true, { ...current, sweptReadParent: parent }],
        );
        if (!fresh) return;
        yield* logDebug("Sweeping read snapshots beside the database");
        yield* ports.reapReadClones({ parent }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.catch((error) =>
            logDebug("Read snapshot sweep failed", {
              failure: failureFacts(error),
            }),
          ),
          Effect.forkIn(lifetime),
        );
      });

      const trySnapshotSource = (
        path: string,
      ): Effect.Effect<SourceFingerprint | null> =>
        ports.snapshotSource(path).pipe(
          Effect.catch((error) =>
            logDebug("Failed to fingerprint the Zotero database", {
              failure: failureFacts(error),
            }).pipe(Effect.as(null)),
          ),
        );

      const reportSchemaVersions = Effect.fnUntraced(function* (
        client: ZoteroDatabase,
      ) {
        const versions = yield* Effect.try({
          try: () => getSchemaVersions(client),
          catch: toDbUnavailable,
        }).pipe(
          Effect.catch((error) =>
            logDebug("Zotero schema version unreadable", {
              failure: failureFacts(error),
            }).pipe(Effect.as(null)),
          ),
        );
        if (versions === null) return;
        const previous = yield* Ref.modify(state, (current) => [
          current.schemaVersions,
          { ...current, schemaVersions: versions },
        ]);
        if (
          previous?.userdata === versions.userdata &&
          previous.compatibility === versions.compatibility
        )
          return;
        const fields = {
          ...versions,
          supportedRange: SUPPORTED_SCHEMA_VERSIONS,
        };
        if (versions.supported)
          yield* logInfo(
            "Zotero schema version is within the supported range",
            fields,
          );
        else
          yield* logWarning(
            "Zotero schema version is outside the range ZotLit is verified against",
            fields,
          );
      });

      const logReadFallback = Effect.fnUntraced(function* (
        prepared: PreparedRead,
      ) {
        const { fallbackReason, effectiveMode } = prepared;
        if (!fallbackReason) return;
        const { reason } = fallbackReason;
        const fresh = yield* Ref.modify(loggedFallbacks, (logged) =>
          logged.has(reason)
            ? [false, logged]
            : [true, new Set(logged).add(reason)],
        );
        if (!fresh) return;
        const clone =
          fallbackReason.reason === "wal-not-replayed"
            ? fallbackReason.clone
            : fallbackReason;
        yield* logWarning("Database read mode fell back", {
          reason,
          clone: clone && refusalFacts(clone),
          effectiveMode,
        });
      });

      const openClient = Effect.fnUntraced(function* (
        readScope: Scope.Closeable,
        prepared: PreparedRead,
        file: string,
      ): Effect.fn.Return<
        OpenClient & {
          readonly readMode: EffectiveReadMode;
          readonly clonePath: string;
          readonly uri: string;
          readonly localUserKey: string | null;
        },
        DbUnavailable
      > {
        const clientScope = yield* Scope.make();
        const uri = buildSqliteUri(prepared.path, prepared.uriOptions);
        return yield* Effect.onError(
          Effect.gen(function* () {
            const client = yield* Effect.acquireRelease(
              Effect.try({
                try: () =>
                  ports.createClient(uri, () =>
                    Queue.offerUnsafe(damagedReads, prepared.path),
                  ),
                catch: toDbUnavailable,
              }),
              (client) => closeClient(client),
            ).pipe(Scope.provide(clientScope));
            const { client: validated } = yield* validateClient(
              nodeClient(client),
            ).pipe(Effect.mapError((cause) => toDbUnavailable(cause)));
            const { localUserKey } = yield* databaseGenerations.record(
              nodeClient(client),
              file,
            );
            yield* logReadFallback(prepared);
            yield* reportSchemaVersions(validated);
            return {
              client: validated,
              readMode: prepared.effectiveMode,
              clonePath: prepared.path,
              uri,
              localUserKey,
              close: Scope.close(clientScope, Exit.void).pipe(
                Effect.ensuring(Scope.close(readScope, Exit.void)),
              ),
            };
          }),
          () =>
            Scope.close(clientScope, Exit.void).pipe(
              Effect.ensuring(Scope.close(readScope, Exit.void)),
            ),
        );
      });

      const maybeSignalMissingDatabase = Effect.fnUntraced(function* (
        path: string,
      ) {
        const current = yield* Ref.get(state);
        const exists = yield* fs
          .exists(path)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (current.missingDbSignalled || exists !== false) return;
        yield* Ref.update(state, (previous) => ({
          ...previous,
          missingDbSignalled: true,
        }));
        yield* logInfo("Zotero database not found on this device", {
          dbPath: logText("database", path),
        });
        yield* publish({ _tag: "db-file-missing" });
      });

      // No watch can hold the folder of a drive that is not connected yet.
      const reopenOnceMoved = (
        path: string,
        failed: SourceFingerprint | null,
      ) =>
        Effect.sleep(REOPEN_CHECK).pipe(
          Effect.andThen(trySnapshotSource(path)),
          Effect.repeat({
            until: (now) =>
              now !== null &&
              now.main.exists &&
              !(failed && mainIdentitiesEqual(failed.main, now.main)),
          }),
          Effect.andThen(enqueueRefresh()),
        );

      const refreshOnce = Effect.fnUntraced(
        function* (
          skipUnchanged: boolean,
          observed: SourceFingerprint | null,
          requested: RefreshCheck,
        ): Effect.fn.Return<DbUnavailable | null> {
          const before = yield* Ref.get(state);
          const check = before.lastError
            ? strongestCheck([requested, "quick"])
            : requested;
          const current = before.config;
          if (!current) return null;
          const { databasePath, readMode: configuredMode } = current;
          yield* reapReadParent(databasePath);
          const nextFingerprint =
            observed?.path === databasePath
              ? observed
              : yield* trySnapshotSource(databasePath);
          if (
            skipUnchanged &&
            (yield* Queue.size(refreshRequests)) === 0 &&
            (yield* Ref.get(state)).config === current &&
            before.state === "ready" &&
            before.lastError === null &&
            before.readMode !== "immutable" &&
            before.sourcePath === databasePath &&
            before.fingerprint &&
            nextFingerprint &&
            sourceFingerprintsEqual(before.fingerprint, nextFingerprint)
          ) {
            yield* logDebug(
              "External change ignored, database unchanged since last read",
            );
            return null;
          }
          const result = yield* Effect.result(
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const readScope = yield* Scope.make();
                const opened = yield* Effect.onError(
                  Effect.gen(function* () {
                    const prepared = yield* restore(
                      ports
                        .prepareRead(
                          configuredMode,
                          databasePath,
                          nextFingerprint,
                        )
                        .pipe(
                          Scope.provide(readScope),
                          Effect.provideService(FileSystem.FileSystem, fs),
                        ),
                    );
                    if (check === "full")
                      yield* restore(
                        ports.verifySnapshot(prepared.path, "full"),
                      );
                    if (check === "quick")
                      yield* restore(
                        checkClone(prepared, ports.verifySnapshot),
                      );
                    return {
                      ...(yield* openClient(readScope, prepared, databasePath)),
                      fingerprint: prepared.fingerprint,
                      prepared,
                    };
                  }),
                  () => Scope.close(readScope, Exit.void),
                );
                copies += 1;
                const { main } = opened.fingerprint;
                readCopies.set(opened.client, {
                  uri: opened.uri,
                  sequence: copies,
                  file: main.exists
                    ? sourceFile(main, opened.localUserKey)
                    : "",
                });
                yield* clients.swap(opened);
                yield* Ref.set(servedClone, opened.clonePath);
                if (check === "after")
                  yield* checkServedClone(opened.prepared).pipe(
                    Effect.forkIn(readScope),
                  );
                yield* Ref.update(state, (previous) => ({
                  ...previous,
                  hasClient: true,
                  sourcePath: databasePath,
                  readMode: opened.readMode,
                  fingerprint: opened.fingerprint,
                  state: "ready" as const,
                  lastError: null,
                  moved: false,
                  missingDbSignalled: false,
                  servedCloneFailed: false,
                }));
              }),
            ),
          );
          if (result._tag === "Failure") {
            const error = result.failure;
            const currentState = yield* Ref.get(state);
            const moved =
              currentState.hasClient &&
              currentState.sourcePath !== databasePath;
            yield* publish({ _tag: "refresh-failed", error, moved });
            yield* logWarningCause("Failed to refresh Zotero database", error);
            yield* maybeSignalMissingDatabase(databasePath);
            const after = yield* Ref.modify(state, (previous) => {
              const degraded =
                !previous.hasClient || previous.servedCloneFailed;
              return [
                { hasClient: previous.hasClient, degraded },
                {
                  ...previous,
                  lastError: error,
                  moved,
                  ...(degraded && { state: "degraded" as const }),
                },
              ];
            });
            if (!after.hasClient) {
              yield* closeWatcherScopes;
              yield* FiberHandle.run(
                reopening,
                reopenOnceMoved(databasePath, nextFingerprint),
              );
            }
            if (after.degraded)
              yield* publish({
                _tag: "degraded",
                error,
                ...(after.hasClient && { served: true }),
              });
            return error;
          }
          yield* FiberHandle.clear(reopening);
          yield* rebindWatchers();
          const currentState = yield* Ref.get(state);
          yield* publish({
            _tag: "changed",
            ...(currentState.readMode && {
              readMode: currentState.readMode,
            }),
          });
          yield* logInfo("Opened Zotero database", {
            sourcePath: logText("database", databasePath),
            readMode: currentState.readMode,
          });
          return null;
        },
        Effect.ensuring(Deferred.succeed(firstSettled, undefined)),
      );

      const runRefreshes = (
        callers: ReadonlyArray<RefreshRequest>,
        {
          skipUnchanged,
          observed,
          check,
        }: {
          skipUnchanged: boolean;
          observed: SourceFingerprint | null;
          check: RefreshCheck;
        },
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          const failure = yield* refreshOnce(skipUnchanged, observed, check);
          if ((yield* Queue.size(refreshRequests)) > 0) {
            yield* logDebug("Trailing request queued, rerunning refresh");
            const trailing = yield* Queue.takeAll(refreshRequests);
            return yield* runRefreshes([...callers, ...trailing], {
              skipUnchanged: trailing.every(
                ({ skipUnchanged }) => skipUnchanged,
              ),
              observed: null,
              check: checkOf(trailing),
            });
          }
          const outcome = failure ? Exit.fail(failure) : Exit.void;
          yield* Effect.forEach(
            callers,
            ({ done }) => Deferred.done(done, outcome),
            { concurrency: 1, discard: true },
          );
        });

      yield* Queue.takeAll(refreshRequests).pipe(
        Effect.flatMap((requests) =>
          Effect.andThen(
            publish({ _tag: "refreshing", active: true }),
            runRefreshes(requests, {
              skipUnchanged: requests.every(
                ({ skipUnchanged }) => skipUnchanged,
              ),
              observed:
                requests.findLast(({ fingerprint }) => fingerprint)
                  ?.fingerprint ?? null,
              check: checkOf(requests),
            }),
          ).pipe(
            Effect.ensuring(publish({ _tag: "refreshing", active: false })),
          ),
        ),
        Effect.forever,
        Effect.forkIn(lifetime, { startImmediately: true }),
      );

      const enqueueRefresh = ({
        skipUnchanged = false,
        fingerprint = null,
        check = "after",
      }: {
        skipUnchanged?: boolean;
        fingerprint?: SourceFingerprint | null;
        check?: RefreshCheck;
      } = {}): Effect.Effect<Deferred.Deferred<void, DbUnavailable>> =>
        Effect.gen(function* () {
          const done = yield* Deferred.make<void, DbUnavailable>();
          yield* Ref.set(held, false);
          yield* Queue.offer(refreshRequests, {
            skipUnchanged,
            fingerprint,
            check,
            done,
          });
          return done;
        });

      const checkServedClone = (prepared: PreparedRead) =>
        checkClone(prepared, ports.verifySnapshot).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              if ((yield* Ref.get(servedClone)) !== prepared.path) return;
              yield* Ref.update(state, (previous) => ({
                ...previous,
                servedCloneFailed: true,
              }));
              yield* logWarningCause(
                "A served database read snapshot failed the quick check",
                error,
              );
              yield* enqueueRefresh({ check: "quick" });
            }),
          ),
        );

      const closeWalWatcher = Effect.gen(function* () {
        const scope = yield* Ref.getAndSet(walWatcherScope, null);
        if (scope) yield* Scope.close(scope, Exit.void);
      });

      const sourceMoved = Effect.gen(function* () {
        const before = yield* Ref.get(state);
        const previous = before.fingerprint;
        const path = before.config?.databasePath;
        const currentFingerprint = path ? yield* trySnapshotSource(path) : null;
        const moved =
          !previous ||
          !currentFingerprint ||
          !sourceFingerprintsEqual(previous, currentFingerprint);
        yield* logDebug("Watcher source fingerprint checked", {
          verdict: moved ? "changed" : "unchanged",
          readMode: (yield* Ref.get(state)).readMode,
          previousWalSize: walGenerationSize(previous?.wal),
          currentWalSize: walGenerationSize(currentFingerprint?.wal),
        });
        return { moved, fingerprint: currentFingerprint };
      });

      const refreshIfSourceMoved = Effect.fnUntraced(function* () {
        const { moved, fingerprint } = yield* sourceMoved;
        const current = yield* Ref.get(state);
        if (current.readMode !== "immutable" && !moved) {
          yield* logDebug(
            "Watcher tick ignored, database unchanged since last read",
          );
          return;
        }
        if (!(yield* Ref.get(state)).config?.autoRefresh) {
          yield* logDebug("Watcher tick ignored, auto-refresh switched off");
          return;
        }
        yield* enqueueRefresh({
          fingerprint,
          skipUnchanged: fingerprint !== null,
        });
      });

      const scheduleWatchedRefresh = Effect.fnUntraced(function* ({
        filename,
      }: WatchSignal) {
        if (filename === ZOTERO_WAL_FILENAME) yield* syncWalWatcher();
        const now = yield* Clock.currentTimeMillis;
        const deadline = yield* Ref.modify(watchDeadline, (current) => {
          const next = current ?? now + WATCH_MAX_WAIT_MS;
          return [next, next];
        });
        const wait = Math.min(WATCH_DEBOUNCE_MS, deadline - now);
        const timer = yield* Effect.sleep(Duration.millis(wait)).pipe(
          Effect.andThen(Ref.set(watchDeadline, null)),
          Effect.andThen(
            Effect.asVoid(Effect.forkIn(refreshIfSourceMoved(), lifetime)),
          ),
          Effect.forkIn(lifetime),
        );
        const previous = yield* Ref.getAndSet(watchTimer, timer);
        if (previous) yield* Fiber.interrupt(previous);
      });

      const watchedFilename = (name: string | undefined): boolean => {
        if (name === ZOTERO_DB_FILENAME) return true;
        return (
          Ref.getUnsafe(state).readMode !== "immutable" &&
          name === ZOTERO_WAL_FILENAME
        );
      };

      const fileExists = (path: string) =>
        fs.exists(path).pipe(Effect.orElseSucceed(() => false));

      const watchPath = Effect.fnUntraced(function* (
        path: string,
        onEvent: (event: FileSystem.WatchEvent) => void,
      ) {
        const ready = yield* Deferred.make<void, WatchFailed>();
        yield* fs
          .watch(path, {
            onReady: () => Deferred.doneUnsafe(ready, Exit.void),
          })
          .pipe(
            Stream.runForEach((event) => Effect.sync(() => onEvent(event))),
            recover(
              (cause) =>
                Effect.flatMap(
                  Deferred.fail(
                    ready,
                    WatchFailed.make({ path, cause: Cause.squash(cause) }),
                  ),
                  (starting) =>
                    starting
                      ? Effect.void
                      : logWarningCause(
                          "A Zotero database watch failed",
                          cause,
                        ),
                ),
              Effect.void,
            ),
            Effect.forkScoped,
          );
        yield* Deferred.await(ready);
      });

      const bindWatches = <E>(
        holder: Ref.Ref<Scope.Closeable | null>,
        watches: Effect.Effect<void, E, Scope.Scope>,
        failure: {
          message:
            | "Failed to watch Zotero WAL"
            | "Failed to watch the Zotero database";
          annotations?: { walPath: LogText };
        },
      ) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const scope = yield* Scope.make();
            const result = yield* Effect.result(
              restore(watches.pipe(Scope.provide(scope))).pipe(
                Effect.onInterrupt(() => Scope.close(scope, Exit.void)),
              ),
            );
            if (result._tag === "Failure") {
              yield* Scope.close(scope, Exit.void);
              yield* logWarningCause(
                failure.message,
                result.failure,
                failure.annotations,
              );
              return;
            }
            yield* Ref.set(holder, scope);
          }),
        );

      const syncWalWatcherHeld = Effect.fnUntraced(function* () {
        const current = yield* Ref.get(state);
        if (!current.sourcePath || current.readMode === "immutable") {
          yield* closeWalWatcher;
          return;
        }
        const walPath = join(dirname(current.sourcePath), ZOTERO_WAL_FILENAME);
        if (!(yield* fileExists(walPath))) {
          yield* closeWalWatcher;
          return;
        }
        if (yield* Ref.get(walWatcherScope)) return;
        yield* bindWatches(
          walWatcherScope,
          watchPath(walPath, () => enqueueWatchSignal({})),
          {
            message: "Failed to watch Zotero WAL",
            annotations: { walPath: logText("database", walPath) },
          },
        );
      });
      const syncWalWatcher = () =>
        syncWalWatcherHeld().pipe(Semaphore.withPermit(watchBinds));

      const enqueueWatchSignal = (signal: WatchSignal): void => {
        Queue.offerUnsafe(watchSignals, signal);
      };

      const bindMainWatchers = (current: {
        sourcePath: string;
        readMode: EffectiveReadMode;
      }) =>
        bindWatches(
          mainWatcherScope,
          Effect.gen(function* () {
            yield* watchPath(dirname(current.sourcePath), (event) => {
              const name = event.path;
              if (!watchedFilename(name)) return;
              enqueueWatchSignal({
                ...(name === ZOTERO_WAL_FILENAME && { filename: name }),
              });
            });
            yield* watchPath(current.sourcePath, () => enqueueWatchSignal({}));
          }),
          { message: "Failed to watch the Zotero database" },
        );

      const rebindWatchers = Effect.fnUntraced(function* () {
        const current = yield* Ref.get(state);
        if (!current.config?.autoRefresh) {
          yield* closeWatcherScopes;
          yield* cancelWatchTimer;
          return;
        }
        const { sourcePath, readMode, fingerprint } = current;
        if (!sourcePath || !readMode) return yield* closeWatcherScopes;
        const main = fingerprint?.main;
        const file = main?.exists
          ? `${main.dev} ${main.ino} ${sourcePath}`
          : sourcePath;
        // On macOS, the close of a folder watch can stop this thread for seconds.
        if ((yield* Ref.get(mainWatcherScope)) && watchedFile === file)
          yield* closeWalWatcher;
        else {
          yield* closeWatcherScopes;
          yield* bindMainWatchers({ sourcePath, readMode });
          watchedFile = file;
        }
        yield* syncWalWatcherHeld();
      }, Semaphore.withPermit(watchBinds));

      const checkDamagedClone = Effect.fnUntraced(function* (path: string) {
        if ((yield* Ref.get(servedClone)) !== path) return;
        if ((yield* Ref.getAndSet(checkedClone, path)) === path) return;
        const result = yield* Effect.result(ports.verifySnapshot(path, "full"));
        if (result._tag === "Success") {
          yield* logDebug("A database read snapshot passed the full check");
          return;
        }
        yield* logWarningCause(
          "A database read snapshot failed the full check",
          result.failure,
        );
        yield* enqueueRefresh({ check: "full" });
      });

      yield* Stream.fromQueue(damagedReads).pipe(
        Stream.runForEach((path) =>
          checkDamagedClone(path).pipe(
            Effect.ensuring(options.onDamageChecked?.() ?? Effect.void),
          ),
        ),
        Effect.forkIn(lifetime, { startImmediately: true }),
      );

      yield* Stream.fromQueue(watchSignals).pipe(
        Stream.runForEach((signal) => scheduleWatchedRefresh(signal)),
        Effect.forkIn(lifetime, { startImmediately: true }),
      );

      const configure = Effect.fnUntraced(function* (next: FileReadsConfig) {
        const previous = yield* Ref.modify(state, (current) => [
          current.config,
          { ...current, config: next },
        ]);
        if (yield* Ref.get(held)) return;
        if (!previous) {
          yield* enqueueRefresh();
          return;
        }
        if (next.autoRefresh !== previous.autoRefresh) {
          yield* logDebug("Auto-refresh setting changed", {
            next: next.autoRefresh,
          });
          yield* rebindWatchers();
        }
        if (
          next.databasePath !== previous.databasePath ||
          next.readMode !== previous.readMode
        ) {
          yield* logDebug("Database source changed", {
            databasePath: logText("database", next.databasePath),
            readMode: next.readMode,
          });
          const switched = yield* enqueueRefresh();
          yield* Effect.ignore(Deferred.await(switched));
        }
      });

      if (options.initial) yield* configure(options.initial);

      return Connection.of({
        borrow: Effect.andThen(Deferred.await(firstSettled), clients.borrow),
        changes,
        refresh: Effect.flatMap(enqueueRefresh(), (deferred) =>
          Deferred.await(deferred),
        ),
        configure: Effect.fn("Connection.configure")((next: ReadsConfig) => {
          const file = fileConfigOf(next);
          return file ? configure(file) : Effect.void;
        }),
        databaseGeneration: databaseGenerations.databaseGeneration,
        readCopy: (client) => readCopies.get(client) ?? null,
        identity: Effect.fn("Connection.identity")((client) =>
          Effect.map(Ref.get(state), ({ config }) =>
            fileSourceIdentity(
              databaseGenerations.databaseFile(client),
              config,
            ),
          ),
        ),
      });
    }),
  );
}
