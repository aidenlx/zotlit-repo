import type { EffectiveReadMode } from "#contract/rpc.ts";
import type { ZoteroReadsClient } from "#contract/rpc.ts";
import type { ChangeEvent, FileReadsConfig } from "#contract/rpc.ts";
import * as BrowserWorker from "@effect/platform-browser/BrowserWorker";
import type { FileSystem } from "effect";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Ref,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { RpcClient, RpcWorker } from "effect/rpc";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { isScopeClosed } from "@zotlit/plugin-kernel/effect-scope.ts";
import { layerHostLogPort } from "@zotlit/plugin-kernel/worker/effect-log-port.ts";
import type { NativeAddonStatus } from "@zotlit/plugin-kernel/worker/native-addon-status.ts";
import { failureFacts } from "@zotlit/shared/log-text";

import type { StreamOptions } from "./settle-on-stop.ts";
import {
  settledRequests,
  stoppedErrors,
  streamOrQueue,
  untilStopped,
} from "./settle-on-stop.ts";

import { makeStateFeed } from "#contract/change-feed.ts";
import { DbUnavailable, WorkerInitSchema, ZoteroReads } from "#contract/rpc.ts";
import {
  WORKER_CLOSED,
  WORKER_REQUEST_CONCURRENCY,
} from "#contract/worker-signal.ts";

const WORKER_CLOSE_TIMEOUT = Duration.seconds(5);

const WORKER_START_TIMEOUT = Duration.seconds(15);

const HEARTBEAT_INTERVAL = Duration.seconds(10);

const HEARTBEAT_TIMEOUT = Duration.seconds(15);

const HEARTBEAT_RETRY_TIMEOUT = Duration.seconds(5);

export type ClosingWorkers = Map<Worker, Deferred.Deferred<void>>;

export function watchWorkerClose(
  workers: ClosingWorkers,
  worker: Worker,
): Worker {
  const closed = Deferred.makeUnsafe<void>();
  worker.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.data === WORKER_CLOSED) Deferred.doneUnsafe(closed, Exit.void);
  });
  worker.addEventListener("error", () =>
    Deferred.doneUnsafe(closed, Exit.void),
  );
  workers.set(worker, closed);
  return worker;
}

export const terminateWhenClosed = Effect.fn("ZoteroReads.terminateWhenClosed")(
  function* (workers: ClosingWorkers) {
    const answered = yield* Effect.forEach(
      workers.values(),
      (closed) => Deferred.await(closed),
      { concurrency: "unbounded" },
    ).pipe(Effect.timeoutOption(WORKER_CLOSE_TIMEOUT));
    if (Option.isNone(answered))
      yield* Effect.logWarning(
        "Database worker did not confirm its close in time; terminating it",
      ).pipe(
        Effect.annotateLogs({
          timeoutMs: Duration.toMillis(WORKER_CLOSE_TIMEOUT),
        }),
        withLogCategory("zotero-reads"),
      );
    for (const worker of workers.keys()) worker.terminate();
    workers.clear();
  },
);

export interface WorkerConnection {
  readonly client: ZoteroReadsClient;
  readonly died: Effect.Effect<DbUnavailable>;
  readonly abandon: Effect.Effect<void>;
}

interface LiveConnection {
  readonly client: ZoteroReadsClient;
  readonly scope: Scope.Closeable;
  readonly abandon: Effect.Effect<void>;
  readonly stopped: Deferred.Deferred<DbUnavailable>;
}

interface ReadsRuntimeState {
  readonly current: LiveConnection | null;
  readonly state: "loading" | "ready" | "degraded";
  readonly lastError: DbUnavailable | null;
  readonly moved: boolean;
  readonly missingSignalled: boolean;
  readonly readMode: EffectiveReadMode | undefined;
}

export type ReapWorkerSnapshots = (gone: {
  readonly owner: string;
  readonly databasePaths: readonly string[];
}) => Effect.Effect<unknown, never, FileSystem.FileSystem>;

export interface ConnectWorkerOptions {
  readonly nativeAddon: NativeAddonStatus;
  readonly reapSnapshots?: ReapWorkerSnapshots;
  readonly deferOpen?: Effect.Effect<boolean>;
}

export const connectWorker = Effect.fnUntraced(function* (
  source: BlobPart,
  config: Effect.Effect<FileReadsConfig>,
  {
    nativeAddon,
    reapSnapshots,
    deferOpen = Effect.succeed(false),
  }: ConnectWorkerOptions,
): Effect.fn.Return<
  WorkerConnection,
  DbUnavailable,
  Scope.Scope | FileSystem.FileSystem
> {
  const hostScope = yield* Effect.scope;
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  const workers: ClosingWorkers = new Map();
  const logScope = yield* Ref.make<Scope.Closeable | null>(null);
  const died = yield* Deferred.make<DbUnavailable>();
  const snapshotOwner = SecureRandom.uuidV4Unsafe()
    .replaceAll("-", "")
    .slice(0, 12);
  const databasePaths = yield* Ref.make<ReadonlySet<string>>(new Set());
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const { databasePath } = yield* config;
      const paths = yield* Ref.updateAndGet(databasePaths, (before) => {
        const next = new Set(before);
        next.add(databasePath);
        return next;
      });
      if (!reapSnapshots) return;
      yield* reapSnapshots({
        owner: snapshotOwner,
        databasePaths: Array.from(paths),
      }).pipe(Effect.ignore, Effect.forkDetach);
    }),
  );
  yield* Effect.addFinalizer(() =>
    Effect.andThen(
      terminateWhenClosed(workers),
      Effect.sync(() => URL.revokeObjectURL(url)),
    ),
  );

  const spawn = () => {
    for (const worker of workers.keys()) worker.terminate();
    workers.clear();
    const worker = watchWorkerClose(
      workers,
      new Worker(url, {
        name: "zotlit-zotero-reads",
      }),
    );
    worker.addEventListener("error", (event) => {
      Deferred.doneUnsafe(
        died,
        Exit.succeed(
          DbUnavailable.make({
            message: `The database worker failed: ${event.message || "unknown error"}`,
          }),
        ),
      );
    });
    return worker;
  };

  const protocol = yield* Layer.build(
    RpcClient.layerProtocolWorker({
      size: 1,
      concurrency: WORKER_REQUEST_CONCURRENCY,
    }).pipe(
      Layer.provide(BrowserWorker.layer(spawn)),
      Layer.provide(
        RpcWorker.layerInitialMessage(
          WorkerInitSchema,
          Effect.gen(function* () {
            const current = yield* config;
            yield* Ref.update(databasePaths, (before) => {
              const next = new Set(before);
              next.add(current.databasePath);
              return next;
            });
            const { port1, port2 } = new MessageChannel();
            const nextScope = yield* Scope.fork(hostScope);
            yield* Scope.provide(
              Layer.build(
                layerHostLogPort(port1, {
                  malformedMessage:
                    "Ignored a malformed Zotero reads worker log record",
                  category: ["zotero-reads"],
                }),
              ),
              nextScope,
            );
            const previous = yield* Ref.getAndSet(logScope, nextScope);
            if (previous) yield* Scope.close(previous, Exit.void);
            return {
              ...current,
              snapshotOwner,
              deferOpen: yield* deferOpen,
              nativeAddon,
              logs: port2,
            };
          }),
        ),
      ),
    ),
  ).pipe(
    Effect.mapError((error) =>
      DbUnavailable.make({
        message: `The database worker did not start: ${error.message}`,
      }),
    ),
  );
  const client = yield* RpcClient.make(ZoteroReads).pipe(
    Effect.provideContext(protocol),
  );
  const abandon = Effect.sync(() => {
    for (const worker of workers.keys()) worker.terminate();
    workers.clear();
  });
  return { client, died: Deferred.await(died), abandon };
});

export const makeWorkerReads = Effect.fnUntraced(function* (
  connect: Effect.Effect<WorkerConnection, DbUnavailable, Scope.Scope>,
): Effect.fn.Return<ZoteroReadsClient, never, Scope.Scope> {
  const hostScope = yield* Effect.scope;
  const runtime = yield* Ref.make<ReadsRuntimeState>({
    current: null,
    state: "loading",
    lastError: null,
    moved: false,
    missingSignalled: false,
    readMode: undefined,
  });
  const { publish, changes } = yield* makeStateFeed(() => {
    const current = Ref.getUnsafe(runtime);
    return {
      state: current.state,
      error: current.lastError,
      readMode: current.readMode,
      moved: current.moved,
      missing: current.missingSignalled,
    };
  });
  const connecting = yield* Semaphore.make(1);

  const die = (
    connection: LiveConnection,
    error: DbUnavailable,
    transportGone = false,
  ) =>
    connecting.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.modify(runtime, (before) =>
          before.current !== connection
            ? [false, before]
            : [
                true,
                {
                  ...before,
                  current: null,
                  state: "degraded" as const,
                  lastError: error,
                },
              ],
        );
        if (!current) return;
        yield* Deferred.succeed(connection.stopped, error);
        yield* Effect.logError("Database worker stopped").pipe(
          Effect.annotateLogs({ failure: failureFacts(error) }),
          withLogCategory("zotero-reads"),
        );
        yield* transportGone ? connection.abandon : Effect.void;
        yield* Scope.close(connection.scope, Exit.void);
        yield* publish({ _tag: "degraded", error });
      }),
    );

  const relay = (event: ChangeEvent): Effect.Effect<void> =>
    Effect.gen(function* () {
      switch (event._tag) {
        case "state": {
          yield* Ref.update(runtime, (before) => ({
            ...before,
            state: event.state,
            lastError: event.error,
            readMode: event.readMode,
            moved: event.moved ?? false,
            missingSignalled:
              event.state === "ready" ? false : before.missingSignalled,
          }));
          if (event.state === "ready")
            return yield* publish({
              _tag: "changed",
              ...(event.readMode && { readMode: event.readMode }),
            });
          if (event.state === "degraded" && event.error)
            return yield* publish({
              _tag: "degraded",
              error: event.error,
              ...(event.served && { served: true }),
            });
          return;
        }
        case "changed":
          yield* Ref.update(runtime, (before) => ({
            ...before,
            state: "ready" as const,
            lastError: null,
            moved: false,
            missingSignalled: false,
            readMode: event.readMode,
          }));
          break;
        case "degraded":
          yield* Ref.update(runtime, (before) => ({
            ...before,
            state: "degraded" as const,
            lastError: event.error,
            readMode: undefined,
          }));
          break;
        case "refresh-failed":
          yield* Ref.update(runtime, (before) => ({
            ...before,
            lastError: event.error,
            moved: event.moved,
          }));
          break;
        case "db-file-missing": {
          const first = yield* Ref.modify(runtime, (before) =>
            before.missingSignalled
              ? [false, before]
              : [true, { ...before, missingSignalled: true }],
          );
          if (!first) return;
          break;
        }
        case "refreshing":
        case "search-index":
        case "search-file-replaced":
        case "citations-state-changed":
        case "pdf-file-changed":
          break;
      }
      return yield* publish(event);
    });

  const connectNew = Effect.gen(function* () {
    const scope = yield* Scope.fork(hostScope);
    const result = yield* Scope.provide(connect, scope).pipe(
      Effect.timeoutOrElse({
        duration: WORKER_START_TIMEOUT,
        orElse: () =>
          Effect.fail(
            DbUnavailable.make({
              message: "The database worker did not start in time",
            }),
          ),
      }),
      Effect.onInterrupt(() => Scope.close(scope, Exit.void)),
      Effect.exit,
    );
    if (Exit.isFailure(result)) {
      yield* Scope.close(scope, Exit.void);
      const error = Cause.findErrorOption(result.cause);
      const reason =
        error._tag === "Some"
          ? error.value
          : DbUnavailable.make({ message: Cause.pretty(result.cause) });
      yield* Ref.update(runtime, (before) => ({
        ...before,
        state: "degraded" as const,
        lastError: reason,
      }));
      yield* Effect.logError("Database worker did not start").pipe(
        Effect.annotateLogs({ failure: failureFacts(reason) }),
        withLogCategory("zotero-reads"),
      );
      yield* publish({ _tag: "degraded", error: reason });
      return yield* reason;
    }
    const connection: LiveConnection = {
      client: result.value.client,
      scope,
      abandon: result.value.abandon,
      stopped: yield* Deferred.make<DbUnavailable>(),
    };
    yield* Ref.update(runtime, (before) => ({
      ...before,
      current: connection,
    }));
    const lost = (message: string, transportGone = false) =>
      Effect.forkIn(
        die(connection, DbUnavailable.make({ message }), transportGone),
        hostScope,
      );
    yield* Effect.forkIn(
      Effect.flatMap(result.value.died, (error) =>
        Effect.forkIn(die(connection, error), hostScope),
      ),
      scope,
    );
    yield* Effect.forkIn(
      Effect.gen(function* () {
        for (;;) {
          yield* Effect.sleep(HEARTBEAT_INTERVAL);
          const answered = (timeout: Duration.Duration) =>
            connection.client.Ping().pipe(
              Effect.timeoutOption(timeout),
              Effect.map((answer) => answer._tag === "Some"),
              Effect.orElseSucceed(() => true),
            );
          if (
            !(yield* answered(HEARTBEAT_TIMEOUT)) &&
            !(yield* answered(HEARTBEAT_RETRY_TIMEOUT))
          ) {
            return yield* lost("The database worker stopped responding");
          }
        }
      }),
      scope,
    );
    yield* Effect.forkIn(
      Stream.runForEach(connection.client.Changes(), (event) =>
        relay(event),
      ).pipe(
        Effect.matchCauseEffect({
          onFailure: (cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : lost(
                  `The database worker connection broke: ${Cause.pretty(cause)}`,
                  true,
                ),
          onSuccess: () => lost("The database worker connection ended", true),
        }),
      ),
      scope,
    );
    return connection;
  });

  const ensureConnected = connecting
    .withPermits(1)(
      Effect.gen(function* () {
        if (isScopeClosed(hostScope))
          return yield* DbUnavailable.make({
            message: "The database worker stopped",
          });
        const current = yield* Ref.get(runtime);
        return current.current ?? (yield* connectNew);
      }),
    )
    .pipe(
      Effect.forkIn(hostScope),
      Effect.flatMap((fiber) =>
        Fiber.join(fiber).pipe(
          Effect.onInterrupt(() => Fiber.interrupt(fiber)),
        ),
      ),
    );

  yield* Effect.ignore(ensureConnected);

  const stoppedError = stoppedErrors(ZoteroReads);

  const live = (tag: string) =>
    Effect.gen(function* () {
      const current = yield* Ref.get(runtime);
      if (current.current) return current.current;
      return yield* stoppedError(
        tag,
        current.lastError ??
          DbUnavailable.make({ message: "No database worker" }),
      );
    });

  const onConnection = <A, E>(
    tag: string,
    connection: LiveConnection,
    request: Effect.Effect<A, E>,
  ) =>
    untilStopped(request, {
      stopped: connection.stopped,
      onStop: (reason) => stoppedError(tag, reason),
      scope: hostScope,
    });

  const reads = settledRequests(ZoteroReads, (tag) =>
    Effect.map(live(tag), (connection) => ({
      client: connection.client,
      stop: {
        stopped: connection.stopped,
        onStop: (reason: DbUnavailable) => stoppedError(tag, reason),
        scope: hostScope,
      },
    })),
  );
  return {
    ...reads,
    Changes: (_payload: unknown, options?: StreamOptions) =>
      streamOrQueue(changes, options),
    Configure: (payload, options) =>
      Effect.flatMap(ensureConnected, (connection) =>
        onConnection(
          "Configure",
          connection,
          connection.client.Configure(payload, options),
        ),
      ),
    Refresh: (payload, options) =>
      Effect.flatMap(ensureConnected, (connection) =>
        onConnection(
          "Refresh",
          connection,
          connection.client.Refresh(payload, options),
        ),
      ),
  } as ZoteroReadsClient;
});
