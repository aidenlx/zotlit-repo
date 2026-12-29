import type { ReadsConfig, WebApiReadsConfig } from "#contract/rpc.ts";
import type {
  WebSyncProblem,
  WebSyncProgress,
  WebSyncStatus,
} from "#contract/web-worker-rpc.ts";
import type { Redacted } from "effect";
import {
  Cause,
  Clock,
  Context,
  DateTime,
  Deferred,
  Effect,
  Equal,
  Exit,
  Fiber,
  Layer,
  PubSub,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { HttpClient } from "effect/http";

import { closeState } from "@zotlit/db/replica";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { failureFacts, logText } from "@zotlit/shared/log-text";
import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";
import {
  closeSteps,
  deltaSteps,
  describeStorageFailure,
  downloadReplica,
  libraryKey,
  replicaLocale,
  storedAccountUserID,
  listKeyLibraries,
  makeRequestPause,
  verifyKey,
} from "@zotlit/web-library";
import type {
  AppliedLibrary as AppliedLibraryResult,
  DownloadReport,
  RequestPause,
  WebLibrarySyncError,
} from "@zotlit/web-library";
import { WEB_API_ORIGIN } from "@zotlit/zotero-api/origin";

import { Connection, webApiSourceIdentity } from "./connection.ts";
import { makeKeyPauses } from "./key-pauses.ts";
import type { ReplicaDriver } from "./replica-driver.ts";
import { plan, planAccount } from "./replica-plan.ts";
import type {
  ApplyRequest,
  Readable,
  ReplicaObserver,
} from "./replica-store.ts";
import { APPLY_SLICE_MILLIS, makeReplicaStore } from "./replica-store.ts";
import type { SourceCommand, SourceEvent } from "./web-api-machine.ts";
import {
  describe,
  makeSourceMachine,
  problemOfState,
  readState,
  unconsentedOf,
} from "./web-api-machine.ts";

import { makeChangeFeed } from "#contract/change-feed.ts";
import { DbUnavailable } from "#contract/rpc.ts";
import { webApiSourceId } from "#contract/source-identity.ts";

export interface ApplySlicing {
  readonly sliceMillis: number;
}

export const APPLY_SLICING: ApplySlicing = {
  sliceMillis: APPLY_SLICE_MILLIS,
};

export class WebLibrarySync extends Context.Service<
  WebLibrarySync,
  {
    readonly status: Effect.Effect<WebSyncStatus>;
    readonly removeReplica: Effect.Effect<void, DbUnavailable>;
    readonly progress: Stream.Stream<WebSyncProgress | null>;
    stopSync(syncId: number): Effect.Effect<boolean>;
  }
>()("zotlit/zotero-reads/WebLibrarySync") {}

export interface WebApiSourceOptions {
  readonly budgetBytes?: number;
  readonly objectsPerRequest?: number;
  readonly driver: Effect.Effect<ReplicaDriver, DbUnavailable>;
  readonly initial: WebApiReadsConfig;
  readonly slicing?: Partial<ApplySlicing>;
  readonly betweenSlices?: Effect.Effect<void>;
  readonly observer?: ReplicaObserver;
  readonly syncOnOpen?: boolean;
  readonly networkReturns?: Stream.Stream<unknown>;
}

interface RunningSync {
  readonly id: number;
  readonly done: Deferred.Deferred<void, DbUnavailable>;
  fiber?: Fiber.Fiber<void>;
  superseded?: boolean;
  applying?: boolean;
  buildsIndex?: boolean;
  stopped?: boolean;
}

const logDebug = (message: string, annotations: Record<string, unknown> = {}) =>
  Effect.logDebug(message).pipe(
    Effect.annotateLogs(annotations),
    withLogCategory("zotero-reads", "web-api"),
  );

const logWarning = (
  message: string,
  annotations: Record<string, unknown> = {},
) =>
  Effect.logWarning(message).pipe(
    Effect.annotateLogs(annotations),
    withLogCategory("zotero-reads", "web-api"),
  );

function messageOf(cause: unknown): string {
  return Error.isError(cause) ? cause.message : String(cause);
}

export function problemOf(error: WebLibrarySyncError): WebSyncProblem {
  const { message } = error;
  switch (error._tag) {
    case "WebApiKeyInvalid":
      return { _tag: "key-invalid", message };
    case "WebApiNoAccess":
      return { _tag: "no-access", message };
    case "WebApiNetworkError":
      return { _tag: "network", message };
    case "WebApiRateLimited":
      return { _tag: "rate-limited", message };
    case "WebApiProtocolError":
      return { _tag: "protocol", message };
    case "ReplicaStorageError":
      return { _tag: "storage", reason: error.reason, message };
  }
}

function failedLibraries(report: DownloadReport): WebSyncProblem | null {
  for (const download of report.libraries) {
    if (
      download.outcome === "failed" &&
      download.error._tag === "ReplicaStorageError" &&
      download.error.reason === "full"
    )
      return problemOf(download.error);
  }
  const libraries = report.libraries.flatMap((download) =>
    download.outcome === "failed"
      ? [{ library: download.library, message: download.error.message }]
      : [],
  );
  if (libraries.length === 0) return null;
  return {
    _tag: "libraries-failed",
    message: libraries
      .map(
        ({ library, message }) => `${library.type} ${library.id}: ${message}`,
      )
      .join("; "),
    libraries,
  };
}

function sameRemote(a: WebApiReadsConfig, b: WebApiReadsConfig): boolean {
  return a.baseUrl === b.baseUrl && Equal.equals(a.apiKey, b.apiKey);
}

export function layerWebApiSource(
  options: WebApiSourceOptions,
): Layer.Layer<Connection | WebLibrarySync, never, HttpClient.HttpClient> {
  return Layer.effectContext(
    Effect.gen(function* () {
      const lifetime = yield* Scope.Scope;
      const http = yield* HttpClient.HttpClient;
      const lifecycle = yield* Semaphore.make(1);
      let config = options.initial;
      const budgetBytes = options.budgetBytes ?? workerMemoryBudgetBytes();
      const slicing = { ...APPLY_SLICING, ...options.slicing };
      const machine = makeSourceMachine();
      let running: RunningSync | null = null;
      let lastSyncId = 0;
      let rateWaitUntil = 0;
      const endpointPauses = new Map<string, RequestPause>();
      const keyPauses = makeKeyPauses();
      const kept = <K>(map: Map<K, RequestPause>, key: K) =>
        Effect.suspend(() => {
          const known = map.get(key);
          if (known) return Effect.succeed(known);
          return Effect.tap(makeRequestPause, (made) =>
            Effect.sync(() => map.set(key, made)),
          );
        });
      const pausesOf = (
        settings: WebApiReadsConfig,
        apiKey: Redacted.Redacted<string>,
      ) =>
        Effect.gen(function* () {
          const baseUrl = settings.baseUrl ?? WEB_API_ORIGIN;
          return {
            endpoint: yield* kept(endpointPauses, baseUrl),
            credential: keyPauses.of(baseUrl, apiKey),
          };
        });

      const readable = yield* SubscriptionRef.make<Readable>(
        readState(machine.state),
      );
      const store = yield* makeReplicaStore({
        driver: options.driver,
        readable,
        onUnavailable: (problem) => step({ _tag: "open-failed", problem }),
        sliceMillis: slicing.sliceMillis,
        betweenSlices: options.betweenSlices,
        observer: options.observer,
      });

      const { publish, changes } = yield* makeChangeFeed(() => [
        { _tag: "state", ...readState(machine.state) },
      ]);

      const run = (command: SourceCommand) => {
        switch (command._tag) {
          case "publish":
            return publish(command.event);
          case "warn-sync-failed":
            return logWarning("Web Library sync failed", {
              problem: command.problem._tag,
            });
        }
      };
      const step = (event: SourceEvent) =>
        Effect.suspend(() => {
          const { before, commands } = machine.step(event);
          return Effect.andThen(
            SubscriptionRef.set(readable, readState(machine.state)),
            Effect.andThen(
              event._tag === "progress"
                ? Effect.void
                : logDebug("Web Library source transition", {
                    machine: "web-api-source",
                    from: describe(before),
                    event: event._tag,
                    to: describe(machine.state),
                  }),
              Effect.forEach(commands, (command) => run(command), {
                concurrency: 1,
                discard: true,
              }),
            ),
          );
        });
      const progressFeed = yield* PubSub.unbounded<WebSyncProgress | null>({
        replay: 1,
      });
      yield* Effect.addFinalizer(() => PubSub.shutdown(progressFeed));
      const progressTo = (progress: WebSyncProgress | null) => {
        machine.step({ _tag: "progress", progress });
        PubSub.publishUnsafe(progressFeed, progress);
      };

      const unavailableError = (problem: WebSyncProblem) =>
        DbUnavailable.make({ message: problem.message });

      const storage = <A>(what: string, run: () => A) =>
        Effect.try({ try: run, catch: (cause) => ({ cause }) }).pipe(
          Effect.catch(({ cause }) =>
            Effect.andThen(
              logWarning("A step on the replica file failed", {
                failure: failureFacts(cause),
              }),
              Effect.fail<WebSyncProblem>({
                _tag: "storage",
                ...describeStorageFailure(what, cause),
              }),
            ),
          ),
        );

      const indexBuilt = store.buildIndex.pipe(
        Effect.catch((problem) =>
          logWarning("The replica could not build its search index", {
            problem: problem._tag,
          }),
        ),
      );
      const chunksMoved = store.moveCommitted.pipe(
        Effect.catch((problem) =>
          logWarning("The replica could not move the chunks of its commit", {
            problem: problem._tag,
          }),
        ),
      );

      const changedBy = (applied: readonly AppliedLibraryResult[]) =>
        applied.some((library) => library.changed);

      const applyStaged = ({
        apply,
        building,
        report,
        locale,
        reconciled = true,
      }: {
        readonly apply: (
          request: ApplyRequest,
        ) => Effect.Effect<boolean, WebSyncProblem>;
        readonly building: boolean;
        readonly report: DownloadReport;
        readonly locale: string;
        readonly reconciled?: boolean;
      }) =>
        Effect.gen(function* () {
          const entry = running;
          if (entry) entry.applying = true;
          const nowResult = yield* DateTime.now;
          const now = toInstant(nowResult);
          const changes = report.changes ?? { libraries: [], removed: [] };
          return yield* apply({
            steps: (db) =>
              building
                ? closeSteps(db, report.built, {
                    now,
                    listed: reconciled ? report.listed : null,
                  })
                : deltaSteps(db, changes, {
                    now,
                    locale,
                    reconciled,
                  }),
            complete: reconciled,
            incremental: !building,
            visible: (applied) => building || changedBy(applied),
            onProgress: (next) =>
              progressTo({
                phase: "apply",
                done: next.applied,
                total: next.total,
              }),
            onWaiting: () => progressTo({ phase: "waiting" }),
            onCommit: step({ _tag: "committed" }),
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (entry) entry.applying = false;
              }),
            ),
          );
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              progressTo(null);
            }),
          ),
        );

      const settle = (
        event: SourceEvent & { readonly problem: WebSyncProblem },
      ) =>
        Effect.andThen(
          store.report().state === "unavailable" ? Effect.void : step(event),
          Effect.fail(DbUnavailable.make({ message: event.problem.message })),
        );
      const refuse = (problem: WebSyncProblem) =>
        settle({ _tag: "refused", problem });

      const failureOf = (cause: Cause.Cause<WebLibrarySyncError>) => {
        const failure = Cause.findErrorOption(cause);
        return failure._tag === "Some"
          ? problemOf(failure.value)
          : ({
              _tag: "storage",
              reason: "failed",
              message: messageOf(Cause.squash(cause)),
            } satisfies WebSyncProblem);
      };

      const syncOnce = Effect.gen(function* () {
        const settings = config;
        if (settings.apiKey === undefined)
          return yield* DbUnavailable.make({
            message: "The source has no Zotero API key, so it cannot sync",
          });
        const zoteroLocale = settings.zoteroLocale ?? "en-US";
        const opened = yield* Effect.result(store.open);
        if (opened._tag === "Failure")
          return yield* unavailableError(opened.failure);
        if (opened.success) yield* step({ _tag: "committed" });
        yield* chunksMoved;
        yield* indexBuilt;
        const facts = yield* Effect.result(
          storage("The replica could not read its libraries", () =>
            store.stage((db) => ({
              storedUserID: storedAccountUserID(db),
              replicaLocale: replicaLocale(db),
            })),
          ),
        );
        if (facts._tag === "Failure") return yield* refuse(facts.failure);
        const verified = yield* Effect.exit(
          verifyKey({
            apiKey: settings.apiKey,
            baseUrl: settings.baseUrl,
            pauses: yield* pausesOf(settings, settings.apiKey),
            networkReturns: options.networkReturns,
            onWait: (until) => {
              rateWaitUntil = until;
            },
          }),
        );
        if (Exit.isFailure(verified)) {
          if (Cause.hasInterruptsOnly(verified.cause))
            return yield* Effect.interrupt;
          return yield* refuse(failureOf(verified.cause));
        }
        const account = {
          ...facts.success,
          committed: store.report().committed.complete,
          keyUserID: verified.value.userID,
          consentedUserID: settings.consentedUserID,
        };
        const libraries =
          planAccount(account) === null
            ? yield* Effect.exit(listKeyLibraries(verified.value))
            : null;
        if (libraries !== null && Exit.isFailure(libraries)) {
          if (Cause.hasInterruptsOnly(libraries.cause))
            return yield* Effect.interrupt;
          return yield* refuse(failureOf(libraries.cause));
        }
        const decision = plan({
          ...account,
          readsLibraries: libraries === null || libraries.value.readsLibraries,
          zoteroLocale,
        });
        if (decision.kind === "await-consent") {
          yield* step({
            _tag: "awaiting-consent",
            keyUserID: decision.keyUserID,
            committed: account.committed,
          });
          yield* logDebug("The Web Library sync waits for the account", {
            keyUserID: decision.keyUserID,
          });
          return;
        }
        if (decision.kind === "no-access")
          return yield* refuse({
            _tag: "no-access",
            message:
              "The API key cannot read the personal library or any group library",
          });
        if (decision.kind === "refuse")
          return yield* refuse({
            _tag: "account-changed",
            message: `The API key belongs to Zotero user ${decision.keyUserID}; the consented account is ${String(decision.consentedUserID)}, and the replica holds user ${String(decision.storedUserID)}`,
            consentedUserID: decision.consentedUserID,
            storedUserID: decision.storedUserID,
            keyUserID: decision.keyUserID,
          });
        if (decision.kind === "rebuild")
          yield* logDebug("The Web Library Replica downloads again", {
            reason: decision.reason,
            zoteroLocale: logText("schemaWord", zoteroLocale),
          });
        const replacing =
          decision.kind === "rebuild" &&
          decision.reason === "language" &&
          account.committed;
        const firstBuild =
          decision.kind === "first-build" || decision.kind === "rebuild";
        if (decision.kind === "rebuild" && !replacing) {
          const emptied = yield* Effect.result(
            store.empty(
              decision.reason === "account"
                ? step({ _tag: "emptied" })
                : Effect.void,
            ),
          );
          if (emptied._tag === "Failure")
            return yield* unavailableError(emptied.failure);
        }
        const prepared = yield* Effect.result(
          replacing
            ? store.rebuild.begin({
                locale: zoteroLocale,
                userID: verified.value.userID,
              })
            : store.rebuild.drop,
        );
        if (prepared._tag === "Failure") return yield* refuse(prepared.failure);
        const target = replacing
          ? { stage: store.rebuild.stage, apply: store.rebuild.close }
          : { stage: store.stage, apply: store.apply };
        if (firstBuild && !replacing) yield* step({ _tag: "build-started" });
        yield* logDebug("Web Library sync started", { firstBuild });
        const counts = new Map<string, number>();
        const downloaded = new Map<string, Map<string, number>>();
        let planned: readonly string[] = [];
        const reportDownload = () => {
          let done = 0;
          for (const phases of downloaded.values())
            for (const count of phases.values()) done += count;
          let total = 0;
          for (const count of counts.values()) total += count;
          progressTo({
            phase: "download",
            done,
            total: planned.every((key) => counts.has(key)) ? total : null,
          });
        };
        const closed = firstBuild
          ? yield* Effect.result(
              storage("The replica could not read its build", () =>
                target.stage(closeState),
              ),
            )
          : null;
        if (closed?._tag === "Failure") return yield* refuse(closed.failure);
        const close = closed?._tag === "Success" ? closed.success : "none";
        let changed = false;
        if (close === "started") {
          const resumed = yield* Effect.result(
            applyStaged({
              apply: target.apply,
              building: true,
              report: {
                account: {
                  userID: verified.value.userID,
                  username: verified.value.key.username,
                },
                libraries: [],
                changes: null,
                built: [],
                listed: [],
                needsApply: true,
              },
              locale: zoteroLocale,
              reconciled: false,
            }),
          );
          if (resumed._tag === "Failure")
            return yield* settle({
              _tag: "failed",
              problem: resumed.failure,
              served: replacing && store.report().committed.complete,
            });
          changed = resumed.success;
        }
        const builds = firstBuild && close === "none";
        const now = yield* DateTime.now;
        const startedAt = toInstant(now);
        const download = yield* Effect.exit(
          downloadReplica(target.stage, {
            budgetBytes,
            objectsPerRequest: options.objectsPerRequest,
            apiKey: settings.apiKey,
            baseUrl: settings.baseUrl,
            verified: libraries?.value ?? verified.value,
            build: builds,
            writer: { now: startedAt, locale: zoteroLocale },
            onLibraries: (listed) => {
              planned = listed.map((library) => libraryKey(library));
            },
            onLibraryCount: (count) => {
              const key = libraryKey(count.library);
              downloaded.delete(key);
              if (count.count === "known") counts.set(key, count.total);
              else counts.delete(key);
              reportDownload();
            },
            onProgress: ({ library, phase, done }) => {
              const key = libraryKey(library);
              const phases = downloaded.get(key) ?? new Map<string, number>();
              phases.set(phase, done);
              downloaded.set(key, phases);
              reportDownload();
            },
          }),
        ).pipe(
          Effect.ensuring(
            Effect.andThen(
              Effect.sync(() => {
                progressTo(null);
              }),
              replacing ? Effect.void : store.downloadEnded,
            ),
          ),
        );
        let next: WebSyncProblem | null;
        if (Exit.isFailure(download)) {
          if (Cause.hasInterruptsOnly(download.cause))
            return yield* Effect.interrupt;
          next = failureOf(download.cause);
        } else {
          const report = download.value;
          const failed = failedLibraries(report);
          const building =
            builds &&
            report.libraries.some((library) => library.outcome !== "failed");
          const work =
            failed?._tag !== "storage" &&
            (!replacing || failed === null) &&
            (building || (!builds && (report.needsApply || close !== "none")));
          const applied = work
            ? yield* Effect.result(
                applyStaged({
                  apply: target.apply,
                  building,
                  report,
                  locale: zoteroLocale,
                  reconciled: close === "none" || failed === null,
                }),
              )
            : undefined;
          if (applied?._tag === "Failure") {
            next = applied.failure;
          } else {
            changed = changed || (applied?.success ?? false);
            next = failed;
          }
        }
        if (next)
          return yield* settle({
            _tag: "failed",
            problem: next,
            served:
              (replacing || changed || !builds) &&
              store.report().committed.complete,
          });
        if (store.report().state === "unavailable")
          return yield* DbUnavailable.make({
            message: "The replica is not available",
          });
        if (changed) {
          if (running) running.buildsIndex = true;
          yield* chunksMoved;
          yield* indexBuilt;
        }
        yield* step({ _tag: "finished", changed });
        yield* logDebug("Web Library sync finished", { changed });
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        lifecycle.withPermits(1),
      );

      const startSync = Effect.uninterruptible(
        Effect.gen(function* () {
          if (running) return running;
          const done = Deferred.makeUnsafe<void, DbUnavailable>();
          const entry: RunningSync = { id: ++lastSyncId, done };
          running = entry;
          yield* step({ _tag: "sync-started" });
          entry.fiber = yield* syncOnce.pipe(
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                running = null;
                rateWaitUntil = 0;
                if (
                  entry.stopped &&
                  Exit.isFailure(exit) &&
                  Cause.hasInterruptsOnly(exit.cause)
                )
                  yield* step({ _tag: "stopped" });
                yield* step({ _tag: "sync-ended" });
                yield* Deferred.done(
                  done,
                  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                    ? Exit.fail(
                        DbUnavailable.make({
                          message: "The sync stopped before it finished",
                        }),
                      )
                    : exit,
                );
              }),
            ),
            Effect.ignore,
            Effect.forkIn(lifetime, { startImmediately: true }),
          );
          return entry;
        }),
      );

      const refresh = Effect.gen(function* () {
        for (;;) {
          const entry = yield* startSync;
          const fetched = entry.buildsIndex === true;
          const exit = yield* Effect.exit(Deferred.await(entry.done));
          if (fetched || (Exit.isFailure(exit) && entry.superseded)) continue;
          return yield* exit;
        }
      });

      const removeReplica = Effect.gen(function* () {
        const before = running;
        if (before?.fiber) yield* Fiber.interrupt(before.fiber);
        const removed = yield* Effect.exit(
          store.remove(step({ _tag: "emptied" })).pipe(
            lifecycle.withPermits(1),
            Effect.mapError((problem) => unavailableError(problem)),
          ),
        );
        if (Exit.isFailure(removed)) return yield* removed;
        yield* logDebug("Web Library Replica removed");
      }).pipe(Effect.withSpan("WebLibrarySync.removeReplica"));

      const stopSync = Effect.fn("WebLibrarySync.stopSync")((syncId: number) =>
        Effect.suspend(() => {
          const entry = running;
          if (
            entry?.id !== syncId ||
            !entry.fiber ||
            entry.applying ||
            entry.buildsIndex ||
            entry.superseded
          )
            return Effect.as(
              logDebug("The Web Library sync did not stop: no download runs", {
                syncId,
                running: entry?.id ?? null,
                applying: entry?.applying ?? false,
              }),
              false,
            );
          entry.stopped = true;
          return Effect.as(
            Effect.andThen(
              Fiber.interrupt(entry.fiber),
              logDebug("The Web Library sync stopped on request"),
            ),
            true,
          );
        }),
      );

      const configure = Effect.fn("Connection.configure")(function* (
        next: ReadsConfig,
      ) {
        if (next.source !== "web-api") {
          yield* logWarning(
            "Ignored a database file configuration on the Web API source",
          );
          return;
        }
        const before = config;
        config = next;
        if (
          sameRemote(before, next) &&
          before.zoteroLocale === next.zoteroLocale &&
          before.consentedUserID === next.consentedUserID
        )
          return;
        const stale = running;
        if (stale?.fiber) {
          stale.superseded = true;
          yield* Fiber.interrupt(stale.fiber);
        }
        if (next.apiKey === undefined) return;
        yield* Effect.forkIn(Effect.ignore(refresh), lifetime);
      });

      const status = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const read = yield* Effect.result(store.libraries);
        const { lastApply, fileProblem, waitingForReaders } = store.report();
        const committed =
          read._tag === "Success"
            ? read.success
            : { libraries: [], groupVersions: {}, zoteroLocale: null };
        return {
          state: readState(machine.state).state,
          syncing: machine.state.activity.kind === "syncing",
          syncId: running?.id ?? null,
          waitingForReaders,
          problem:
            read._tag === "Failure"
              ? read.failure
              : problemOfState(machine.state),
          progress:
            machine.state.activity.kind === "syncing"
              ? machine.state.activity.progress
              : null,
          zoteroLocale: committed.zoteroLocale,
          unconsentedUserID: unconsentedOf(machine.state),
          ...(rateWaitUntil > now && {
            rateWaitUntil: toInstant(DateTime.makeUnsafe(rateWaitUntil)),
          }),
          libraries: committed.libraries,
          groupVersions: committed.groupVersions,
          ...(lastApply && { lastApply }),
          ...(fileProblem && { fileProblem }),
        } satisfies WebSyncStatus;
      });

      const opened = yield* Effect.result(store.open);
      if (opened._tag === "Success")
        yield* step({
          _tag: "opened",
          committed: store.report().committed.complete,
        });
      if (options.syncOnOpen ?? options.initial.apiKey !== undefined)
        yield* startSync;

      return Context.make(
        Connection,
        Connection.of({
          borrow: store.borrow,
          borrowWindowPaced: store.borrowWindowPaced,
          borrowRevocable: store.borrowRevocable,
          changes,
          refresh,
          configure,
          libraryRevision: store.libraryRevision,
          databaseGeneration: store.databaseGeneration,
          itemQueryState: store.itemQueryState,
          searchIndex: store.searchIndex,
          recentRows: Effect.map(
            store.searchIndex.state,
            (state) => state._tag === "Ready",
          ),
          identity: webApiSourceIdentity,
          pendingIdentity: Effect.sync(() => {
            if (readState(machine.state).state === "loading")
              return {
                kind: "web-api" as const,
                id: webApiSourceId(null),
                userID: null,
                username: null,
              };
            const { state, committed } = store.report();
            return state === "applying" || state === "publishing"
              ? committed.identity
              : null;
          }),
        }),
      ).pipe(
        Context.add(
          WebLibrarySync,
          WebLibrarySync.of({
            status,
            removeReplica,
            progress: Stream.unwrap(
              Effect.map(PubSub.subscribe(progressFeed), (subscription) =>
                Stream.fromSubscription(subscription),
              ),
            ),
            stopSync,
          }),
        ),
      );
    }),
  );
}
