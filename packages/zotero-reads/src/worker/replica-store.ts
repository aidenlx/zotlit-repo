import type { SearchIndexState } from "#contract/rpc.ts";
import type { SourceIdentity } from "#contract/source-identity.ts";
import type {
  ReplicaApplyTimes,
  WebSyncProblem,
  WebSyncStatus,
} from "#contract/web-worker-rpc.ts";
import {
  Clock,
  Deferred,
  Effect,
  Exit,
  FiberSet,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";

import { getLibraries } from "@zotlit/db";
import type { ZoteroDatabase, ZoteroWriteDatabase } from "@zotlit/db";
import {
  createReplica,
  readReplicaCommit,
  replicaLocale,
  replicaStamp,
  storedAccountUserID,
} from "@zotlit/db/replica";
import {
  createReplicaSearchTables,
  createUnitIndex,
  finishReplicaSearchIndex,
  isUnitIndexCurrent,
  markStaleUnitIndex,
  queueReplicaSearchRange,
  replicaItemIndexBuild,
  replicaSearchProgress,
  startReplicaItemIndexStep,
  storedReplicaItemIndex,
  writePendingItemRecords,
  writeUnitStep,
} from "@zotlit/db/search";
import { monotonicMillis } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { failureFacts } from "@zotlit/shared/log-text";
import { describeStorageFailure } from "@zotlit/web-library";
import type {
  AppliedLibrary,
  ApplyStep,
  ReplicaStage,
} from "@zotlit/web-library";

import type { OpenClient, RevocableBorrow } from "./connection.ts";
import { makeClientRef } from "./connection.ts";
import type { ClosedGate } from "./read-gate.ts";
import { makeReadGate } from "./read-gate.ts";
import type {
  BesideReaders,
  FullTextIndex,
  ReplicaDriver,
  ReplicaHandle,
  ReplicaWrites,
} from "./replica-driver.ts";
import { REPLICA_PAGE_SIZE } from "./replica-driver.ts";

import {
  DbUnavailable,
  progressStep,
  READY,
  sameSearchIndexState,
} from "#contract/rpc.ts";
import { webApiSourceId } from "#contract/source-identity.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";

export const APPLY_SLICE_MILLIS = 8;

const ITEM_INDEX_ROWS = 32;

export const replicaStoreStamp = (fullText: FullTextIndex | undefined) =>
  replicaStamp({
    pageSize: REPLICA_PAGE_SIZE,
    fullText: fullText !== undefined,
  });

export interface Readable {
  readonly state: "loading" | "ready" | "degraded";
  readonly error: DbUnavailable | null;
}

export interface ReplicaObserver {
  readonly staged: (writes: ReplicaWrites) => void;
  readonly applied: (writes: ReplicaWrites, times: ReplicaApplyTimes) => void;
  readonly maintained?: (writes: ReplicaWrites) => void;
  readonly swapped?: (writes: ReplicaWrites) => void;
}

export interface ReplicaStoreOptions {
  readonly driver: Effect.Effect<ReplicaDriver, DbUnavailable>;
  readonly readable: SubscriptionRef.SubscriptionRef<Readable>;
  readonly onUnavailable?: (problem: WebSyncProblem) => Effect.Effect<void>;
  readonly sliceMillis?: number;
  readonly betweenSlices?: Effect.Effect<void>;
  readonly observer?: ReplicaObserver;
}

export interface CommittedReplica {
  readonly complete: boolean;
  readonly libraries: WebSyncStatus["libraries"];
  readonly groupVersions: WebSyncStatus["groupVersions"];
  readonly zoteroLocale: string | null;
  readonly identity: SourceIdentity | null;
}

export interface ApplyRequest {
  readonly steps: (
    db: ZoteroDatabase,
  ) => Iterator<ApplyStep | void, readonly AppliedLibrary[]>;
  readonly incremental?: boolean;
  readonly visible: (applied: readonly AppliedLibrary[]) => boolean;
  readonly onProgress?: (step: ApplyStep) => void;
  readonly onWaiting?: () => void;
  readonly onCommit?: Effect.Effect<void>;
  readonly complete?: boolean;
}

export type ReplicaStoreState =
  | "closed"
  | "open"
  | "applying"
  | "publishing"
  | "recovering"
  | "unavailable";

export interface ReplicaStoreReport {
  readonly state: ReplicaStoreState;
  readonly committed: CommittedReplica;
  readonly lastApply: ReplicaApplyTimes | null;
  readonly fileProblem: WebSyncProblem | null;
  readonly waitingForReaders: boolean;
}

export interface RebuildTarget {
  readonly locale: string;
  readonly userID: number;
}

export interface ReplicaRebuild {
  readonly begin: (
    target: RebuildTarget,
  ) => Effect.Effect<void, WebSyncProblem>;
  readonly stage: ReplicaStage;
  readonly close: (
    request: ApplyRequest,
  ) => Effect.Effect<boolean, WebSyncProblem>;
  readonly drop: Effect.Effect<void, WebSyncProblem>;
}

export interface ReplicaStore {
  readonly open: Effect.Effect<boolean, WebSyncProblem>;
  readonly borrow: Effect.Effect<ZoteroDatabase, DbUnavailable, Scope.Scope>;
  readonly borrowWindowPaced: Effect.Effect<
    ZoteroDatabase,
    DbUnavailable,
    Scope.Scope
  >;
  readonly borrowRevocable: Effect.Effect<
    RevocableBorrow,
    DbUnavailable,
    Scope.Scope
  >;
  readonly stage: ReplicaStage;
  readonly rebuild: ReplicaRebuild;
  readonly apply: (
    request: ApplyRequest,
  ) => Effect.Effect<boolean, WebSyncProblem>;
  readonly downloadEnded: Effect.Effect<void>;
  /** Ends the moves that a prepared commit left, also one before a stop. */
  readonly moveCommitted: Effect.Effect<void, WebSyncProblem>;
  readonly buildIndex: Effect.Effect<void, WebSyncProblem>;
  readonly libraries: Effect.Effect<CommittedReplica, WebSyncProblem>;
  readonly report: () => ReplicaStoreReport;
  readonly empty: (
    announce?: Effect.Effect<void>,
  ) => Effect.Effect<void, WebSyncProblem>;
  readonly remove: (
    announce?: Effect.Effect<void>,
  ) => Effect.Effect<void, WebSyncProblem>;
  readonly libraryRevision: (
    client: ZoteroDatabase,
    libraryID: number,
  ) => object;
  readonly databaseGeneration: (client: ZoteroDatabase) => number;
  readonly itemQueryState: (
    client: ZoteroDatabase,
    readsSearchIndex: boolean,
  ) => string;
  readonly searchIndex: {
    readonly countRequest: Effect.Effect<void, never, Scope.Scope>;
    readonly state: Effect.Effect<SearchIndexState>;
    readonly changes: Stream.Stream<SearchIndexState>;
  };
}

type Phase =
  | { readonly _tag: "Closed" }
  | { readonly _tag: "Open"; readonly handle: ReplicaHandle }
  | { readonly _tag: "Applying"; readonly handle: ReplicaHandle }
  | { readonly _tag: "Publishing"; readonly handle: ReplicaHandle }
  | {
      readonly _tag: "Recovering";
      readonly handle: ReplicaHandle;
      readonly done: Deferred.Deferred<void>;
    }
  | { readonly _tag: "Unavailable"; readonly problem: WebSyncProblem };

interface StoreState {
  readonly phase: Phase;
  readonly build: ReplicaHandle | null;
  readonly committed: CommittedReplica;
  readonly lastApply: ReplicaApplyTimes | null;
  readonly fileProblem: WebSyncProblem | null;
}

const NOTHING_COMMITTED: CommittedReplica = {
  complete: false,
  libraries: [],
  groupVersions: {},
  zoteroLocale: null,
  identity: null,
};

const REPORTED: Record<Phase["_tag"], ReplicaStoreState> = {
  Closed: "closed",
  Open: "open",
  Applying: "applying",
  Publishing: "publishing",
  Recovering: "recovering",
  Unavailable: "unavailable",
};

const logWarning = (
  message: string,
  annotations: Record<string, unknown> = {},
) =>
  Effect.logWarning(message).pipe(
    Effect.annotateLogs(annotations),
    withLogCategory("zotero-reads", "web-api"),
  );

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

const unavailableProblem = (cause: DbUnavailable): WebSyncProblem => ({
  _tag: "storage",
  reason: "failed",
  message: cause.message,
});

function writesOf(writer: ReplicaHandle): ReplicaWrites {
  return { statements: writer.statements(), changes: writer.changes() };
}

function since(writer: ReplicaHandle, before: ReplicaWrites): ReplicaWrites {
  return {
    statements: writer.statements() - before.statements,
    changes: writer.changes() - before.changes,
  };
}

function handleOf(phase: Phase): ReplicaHandle | null {
  return "handle" in phase ? phase.handle : null;
}

interface FileMark {
  readonly stamp: number;
  readonly complete: boolean;
}

const encodeMark = ({ stamp, complete }: FileMark) =>
  stamp * 2 + (complete ? 1 : 0);

const decodeMark = (mark: number): FileMark => ({
  stamp: Math.floor(mark / 2),
  complete: mark % 2 === 1,
});

function readMark(db: ZoteroDatabase): number {
  return Number(
    db.get<{ user_version: number }>("pragma user_version")?.user_version ?? 0,
  );
}

type ReplicaFile = (typeof REPLICA_FILES)[number];

const otherFile = (file: ReplicaFile): ReplicaFile =>
  file === REPLICA_FILES[0] ? REPLICA_FILES[1] : REPLICA_FILES[0];

export function readGeneration(db: ZoteroDatabase): number {
  return Number(
    db.get<{ value: unknown }>(
      "select value from replicaSyncMeta where key = 'generation'",
    )?.value ?? 0,
  );
}

function createFile(
  db: ZoteroWriteDatabase,
  {
    stamp,
    fullText,
    generation,
  }: {
    readonly stamp: number;
    readonly fullText: FullTextIndex | undefined;
    readonly generation: number;
  },
): void {
  db.transaction((tx) => {
    createReplica(tx);
    if (fullText) createReplicaSearchTables(tx, fullText.tokenizerVersion);
    tx.run(
      `insert into replicaSyncMeta (key, value) values ('generation', ${generation})`,
    );
    tx.run(`pragma user_version = ${encodeMark({ stamp, complete: false })}`);
  });
}

function createIn(
  driver: ReplicaDriver,
  file: ReplicaFile,
  mark: { readonly stamp: number; readonly generation: number },
): ReplicaHandle {
  const created = driver.open(file);
  try {
    createFile(created.db, { ...mark, fullText: driver.fullText });
  } catch (cause) {
    created.close();
    throw cause;
  }
  return created;
}

interface MarkedFile {
  readonly file: ReplicaFile;
  readonly handle: ReplicaHandle;
  readonly complete: boolean;
}

interface ServedFile extends MarkedFile {
  readonly created: boolean;
}

function openServed(
  driver: ReplicaDriver,
  stamp: number,
  building: ReplicaFile | null,
): ServedFile {
  const marked: MarkedFile[] = [];
  try {
    for (const file of REPLICA_FILES) {
      if (file === building || !driver.exists(file)) continue;
      const handle = driver.open(file);
      let found: FileMark;
      try {
        found = decodeMark(readMark(handle.db));
      } catch (cause) {
        handle.close();
        throw cause;
      }
      if (found.stamp === stamp)
        marked.push({ file, handle, complete: found.complete });
      else {
        handle.close();
        driver.remove(file);
      }
    }
    const [first, second] = marked;
    if (!first) {
      const file = REPLICA_FILES.find((name) => name !== building)!;
      return {
        file,
        handle: createIn(driver, file, { stamp, generation: 1 }),
        complete: false,
        created: true,
      };
    }
    if (!second) return { ...first, created: false };
    if (first.complete !== second.complete) {
      const [served, build] = first.complete
        ? [first, second]
        : [second, first];
      build.handle.close();
      return { ...served, created: false };
    }
    const [served, older] =
      readGeneration(first.handle.db) >= readGeneration(second.handle.db)
        ? [first, second]
        : [second, first];
    older.handle.close();
    marked.length = 0;
    marked.push(served);
    driver.remove(older.file);
    return { ...served, created: false };
  } catch (cause) {
    for (const { handle } of marked) handle.close();
    throw cause;
  }
}

function openBuild(
  driver: ReplicaDriver,
  {
    file,
    stamp,
    generation,
    target,
  }: {
    readonly file: ReplicaFile;
    readonly stamp: number;
    readonly generation: number;
    readonly target: RebuildTarget;
  },
): ReplicaHandle {
  if (driver.exists(file)) {
    const held = driver.open(file);
    let continues: boolean;
    try {
      const found = decodeMark(readMark(held.db));
      continues =
        found.stamp === stamp &&
        !found.complete &&
        readGeneration(held.db) === generation &&
        storedAccountUserID(held.db) === target.userID &&
        replicaLocale(held.db) === target.locale;
    } catch (cause) {
      held.close();
      throw cause;
    }
    if (continues) return held;
    held.close();
    driver.remove(file);
  }
  return createIn(driver, file, { stamp, generation });
}

let commitsOfEveryStore = 0;

export const makeReplicaStore = Effect.fnUntraced(function* (
  options: ReplicaStoreOptions,
): Effect.fn.Return<ReplicaStore, never, Scope.Scope> {
  const { readable, observer } = options;
  const onUnavailable = options.onUnavailable ?? (() => Effect.void);
  const sliceMillis = options.sliceMillis ?? APPLY_SLICE_MILLIS;
  const betweenSlices = options.betweenSlices ?? Effect.yieldNow;
  const gate = yield* makeReadGate;
  const runFork = yield* FiberSet.makeRuntime();
  let fileGeneration = 0;
  const clientGenerations = new WeakMap<ZoteroDatabase, number>();
  const revisions = new WeakMap<ZoteroDatabase, Map<number, object>>();
  const revisionsOf = (client: ZoteroDatabase) => {
    let libraries = revisions.get(client);
    if (!libraries) {
      libraries = new Map();
      revisions.set(client, libraries);
    }
    return libraries;
  };
  const libraryRevision = (client: ZoteroDatabase, libraryID: number) => {
    const libraries = revisionsOf(client);
    let revision = libraries.get(libraryID);
    if (!revision) {
      revision = {};
      libraries.set(libraryID, revision);
    }
    return revision;
  };
  const commits = new WeakMap<ZoteroDatabase, number>();
  const commitOf = (client: ZoteroDatabase) => {
    let commit = commits.get(client);
    if (commit === undefined) {
      commit = ++commitsOfEveryStore;
      commits.set(client, commit);
    }
    return commit;
  };
  const readsRowsOf = (reader: ZoteroDatabase, writer: ZoteroDatabase) => {
    revisions.set(reader, revisionsOf(writer));
    commits.set(reader, commitOf(writer));
  };
  let indexWrites = 0;
  let driver: ReplicaDriver | null = null;
  let stamp = 0;
  let servedFile: ReplicaFile = REPLICA_FILES[0];
  let state: StoreState = {
    phase: { _tag: "Closed" },
    build: null,
    committed: NOTHING_COMMITTED,
    lastApply: null,
    fileProblem: null,
  };
  let moved = Deferred.makeUnsafe<void>();
  const searchIndex = yield* SubscriptionRef.make<SearchIndexState>({
    _tag: "Idle",
  });
  const setSearch = (next: SearchIndexState) =>
    SubscriptionRef.update(searchIndex, (before) =>
      sameSearchIndexState(before, next) ? before : next,
    );
  const searchClosed = setSearch({ _tag: "Idle" });
  const readyWhenCurrent = (writer: ReplicaHandle, tokenizerVersion: number) =>
    Effect.gen(function* () {
      const before = yield* SubscriptionRef.get(searchIndex);
      if (before._tag === "Building" || before._tag === "Incomplete") return;
      const current =
        before._tag === "Ready" ||
        (yield* storage("The replica could not read its item index", () =>
          storedReplicaItemIndex(writer.db, tokenizerVersion),
        ).pipe(Effect.orElseSucceed(() => "stale"))) === "current";
      if (current) yield* setSearch(READY);
    });
  const unitsUpdating = (updating: boolean) =>
    SubscriptionRef.update(searchIndex, (before): SearchIndexState =>
      before._tag === "Ready" && before.updating !== updating
        ? { _tag: "Ready", updating }
        : before,
    );

  const move = (next: Partial<StoreState>) => {
    state = { ...state, ...next };
    const waiting = moved;
    moved = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(waiting, Exit.void);
  };

  const transitions = {
    served: (handle: ReplicaHandle, committed: CommittedReplica) =>
      move({ phase: { _tag: "Open", handle }, committed }),
    began: (handle: ReplicaHandle) =>
      move({ phase: { _tag: "Applying", handle } }),
    committed: (handle: ReplicaHandle) =>
      move({ phase: { _tag: "Publishing", handle } }),
    measured: (lastApply: ReplicaApplyTimes) => move({ lastApply }),
    rolledBack: (handle: ReplicaHandle) =>
      move({ phase: { _tag: "Open", handle } }),
    rollbackFailed: (handle: ReplicaHandle, done: Deferred.Deferred<void>) =>
      move({ phase: { _tag: "Recovering", handle, done } }),
    closed: () =>
      move({ phase: { _tag: "Closed" }, committed: NOTHING_COMMITTED }),
    removed: () =>
      move({
        phase: { _tag: "Closed" },
        committed: NOTHING_COMMITTED,
        lastApply: null,
        fileProblem: null,
      }),
    unavailable: (problem: WebSyncProblem) =>
      move({
        phase: { _tag: "Unavailable", problem },
        committed: NOTHING_COMMITTED,
      }),
    checkpointed: (fileProblem: WebSyncProblem | null) => move({ fileProblem }),
    reread: (committed: CommittedReplica) => move({ committed }),
  };

  const notOpen = (message: string) =>
    SubscriptionRef.getUnsafe(readable).error ??
    DbUnavailable.make({ message });

  const wrap = (db: ZoteroDatabase) =>
    Effect.sync((): OpenClient => {
      clientGenerations.set(db, fileGeneration);
      return { client: db, close: Effect.void };
    });

  const clients = yield* makeClientRef(
    Effect.suspend(() => {
      const handle = handleOf(state.phase);
      return handle
        ? wrap(handle.db)
        : Effect.fail(notOpen("The replica is not open"));
    }),
  );

  const serve = (db: ZoteroDatabase) =>
    Effect.flatMap(wrap(db), (next) => clients.swap(next));

  const lastCommitOf = (db: ZoteroDatabase, complete: boolean) =>
    storage("The replica could not read its last commit", () => {
      const { libraries, groupVersions, zoteroLocale, account } =
        readReplicaCommit(db);
      return {
        complete,
        libraries: libraries
          .filter((library) => library.lastSync !== null)
          .map((library) => ({
            library: library.library,
            committedVersion: library.committedVersion,
            lastSync: library.lastSync,
            retained: library.retained,
          })),
        groupVersions,
        zoteroLocale,
        identity: {
          kind: "web-api",
          id: webApiSourceId(account.userID),
          userID: account.userID,
          username: account.username,
        },
      } satisfies CommittedReplica;
    }).pipe(
      Effect.tapError((problem) =>
        logWarning("The replica could not read its last commit", {
          problem: problem._tag,
        }),
      ),
    );

  const loadDriver = Effect.suspend(() =>
    driver
      ? Effect.succeed(driver)
      : Effect.tap(
          Effect.mapError(options.driver, (cause) => unavailableProblem(cause)),
          (loaded) =>
            Effect.sync(() => {
              driver = loaded;
              stamp = replicaStoreStamp(loaded.fullText);
            }),
        ),
  );

  const becomeUnavailable = (problem: WebSyncProblem) =>
    Effect.gen(function* () {
      transitions.unavailable(problem);
      yield* clients.reset;
      yield* searchClosed;
      yield* onUnavailable(problem);
    });

  const openFile = (replacing: ReplicaHandle | null = null) =>
    Effect.gen(function* () {
      const loaded = yield* loadDriver;
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const current = handleOf(state.phase);
          if (current && current !== replacing) return;
          const building = state.build ? otherFile(servedFile) : null;
          const {
            file,
            handle: opened,
            complete,
            created,
          } = yield* storage("The replica could not open", () =>
            openServed(loaded, stamp, building),
          );
          servedFile = file;
          if (created || fileGeneration === 0) fileGeneration++;
          const fullText = complete ? loaded.fullText : undefined;
          const queued = fullText
            ? yield* storage(
                "The replica could not open its item index",
                () => {
                  const build = replicaItemIndexBuild(
                    opened.db,
                    fullText.tokenizerVersion,
                  );
                  if (build !== null)
                    markStaleUnitIndex(opened.db, fullText.tokenizerVersion);
                  return build;
                },
              ).pipe(Effect.tapError(() => Effect.sync(() => opened.close())))
            : null;
          const committed = yield* Effect.andThen(
            serve(opened.db),
            lastCommitOf(opened.db, complete),
          ).pipe(Effect.tapError(() => Effect.sync(() => opened.close())));
          transitions.served(opened, committed);
          if (fullText)
            yield* setSearch(queued ? { _tag: "Building", ...queued } : READY);
        }),
      );
    }).pipe(Effect.tapError((problem) => becomeUnavailable(problem)));

  const closeQuietly = (writer: ReplicaHandle, why: string) =>
    Effect.sync(() => writer.close()).pipe(
      Effect.catchDefect((cause) =>
        logWarning("The replica could not close its file", {
          why,
          failure: failureFacts(cause),
        }),
      ),
    );

  const closeHandle = Effect.gen(function* () {
    const closing = handleOf(state.phase);
    transitions.closed();
    closing?.close();
    yield* clients.reset;
    yield* searchClosed;
  });

  const closeBuild = (why: string) =>
    Effect.suspend(() => {
      const build = state.build;
      if (!build) return Effect.void;
      move({ build: null });
      return closeQuietly(build, why);
    });

  const removeFiles = Effect.gen(function* () {
    yield* closeHandle;
    yield* closeBuild("a removal");
    const loaded = yield* Effect.mapError(
      loadDriver,
      (cause): WebSyncProblem => ({
        ...cause,
        message: `The replica could not be removed: ${cause.message}`,
      }),
    );
    yield* storage("The replica could not be removed", () => {
      for (const file of REPLICA_FILES) loaded.remove(file);
    });
    transitions.removed();
  }).pipe(Effect.tapError((problem) => becomeUnavailable(problem)));

  const reopen = (
    writer: ReplicaHandle,
    why: string,
    problem: WebSyncProblem,
  ) =>
    Effect.gen(function* () {
      yield* closeQuietly(writer, why);
      yield* logWarning("The replica opens its file again", {
        after: why,
        problem: problem._tag,
      });
      yield* openFile(writer);
    });

  const recover = (
    writer: ReplicaHandle,
    what: string,
    done: Deferred.Deferred<void>,
  ) =>
    storage(`The replica could not roll back ${what}`, () => {
      if (writer.inTransaction()) writer.run("rollback");
    }).pipe(
      Effect.tap(() => Effect.sync(() => transitions.rolledBack(writer))),
      Effect.catch((rollback) =>
        Effect.andThen(
          Effect.sync(() => {
            if (state.phase._tag !== "Recovering")
              transitions.rollbackFailed(writer, done);
          }),
          reopen(writer, "a failed rollback", rollback),
        ),
      ),
      Effect.ensuring(Effect.sync(() => Deferred.doneUnsafe(done, Exit.void))),
    );

  const admitted = (): DbUnavailable | "wait" | "admit" => {
    const source = SubscriptionRef.getUnsafe(readable);
    if (source.state === "degraded")
      return (
        source.error ??
        DbUnavailable.make({ message: "The replica is not available" })
      );
    if (source.state === "loading") return "wait";
    const { phase } = state;
    if (phase._tag === "Unavailable")
      return DbUnavailable.make({ message: phase.problem.message });
    if (phase._tag === "Closed") return notOpen("The replica is not open");
    if (phase._tag === "Recovering" || !state.committed.complete) return "wait";
    return "admit";
  };

  const waitForChange = Effect.suspend(() => {
    const next = moved;
    return SubscriptionRef.getUnsafe(readable).state === "loading"
      ? Stream.runHead(
          Stream.filter(
            SubscriptionRef.changes(readable),
            (source) => source.state !== "loading",
          ),
        )
      : Deferred.await(next);
  });

  const admitThrough = <A>(enter: Effect.Effect<A, never, Scope.Scope>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        while (true) {
          const before = admitted();
          if (before === "wait") {
            yield* restore(waitForChange);
            continue;
          }
          if (before !== "admit") return yield* before;
          const entry = yield* Scope.make();
          const entered = yield* restore(Scope.provide(enter, entry)).pipe(
            Effect.onInterrupt(() => Scope.close(entry, Exit.void)),
          );
          if (admitted() === "admit") {
            yield* Effect.addFinalizer(() => Scope.close(entry, Exit.void));
            return entered;
          }
          yield* Scope.close(entry, Exit.void);
        }
      }),
    );

  const writeOn = <A>(
    writer: ReplicaHandle,
    write: (db: ZoteroWriteDatabase) => A,
    broken: () => void,
  ): A => {
    let written: A | undefined;
    const before = observer ? writesOf(writer) : null;
    try {
      writer.db.transaction((tx) => {
        written = write(tx);
      });
    } catch (cause) {
      if (writer.inTransaction()) broken();
      throw cause;
    }
    if (before) observer?.staged(since(writer, before));
    return written!;
  };

  const stage: ReplicaStage = (write) => {
    const { phase } = state;
    if (phase._tag !== "Open") throw new Error("The replica is not open");
    const writer = phase.handle;
    return writeOn(writer, write, () => {
      const done = Deferred.makeUnsafe<void>();
      transitions.rollbackFailed(writer, done);
      runFork(
        gate
          .exclusive(recover(writer, "a staging write", done))
          .pipe(Effect.ignore),
      ).addObserver(() => Deferred.doneUnsafe(done, Exit.void));
    });
  };

  const stageIndex: ReplicaStage = (write) => {
    try {
      return stage(write);
    } finally {
      indexWrites++;
    }
  };

  const dropBroken = (build: ReplicaHandle) => {
    try {
      if (build.inTransaction()) build.run("rollback");
    } catch {
      if (state.build === build) move({ build: null });
      runFork(closeQuietly(build, "a failed rollback of the rebuild"));
    }
  };

  const stageBuild: ReplicaStage = (write) => {
    const build = state.build;
    if (!build) throw new Error("The replica has no rebuild");
    return writeOn(build, write, () => dropBroken(build));
  };

  let indexComplete: ReplicaHandle | null = null;

  const serving = (handle: ReplicaHandle) =>
    state.phase._tag === "Open" && state.phase.handle === handle;

  const nextBuildStep = Effect.andThen(
    options.betweenSlices ?? Effect.void,
    gate.buildTurn,
  );

  const buildItems = (handle: ReplicaHandle, tokenizerVersion: number) =>
    Effect.gen(function* () {
      const started = yield* storage(
        "The replica could not read its item index",
        () => stageIndex((db) => replicaItemIndexBuild(db, tokenizerVersion)),
      );
      if (started === null) return 0;
      yield* setSearch({ _tag: "Building", ...started });
      let steps = 0;
      for (;;) {
        if (!serving(handle)) return null;
        const cleared = yield* storage(
          "The replica could not clear its item index",
          () =>
            stageIndex((db) => startReplicaItemIndexStep(db, tokenizerVersion)),
        );
        if (!cleared) break;
        steps++;
        yield* nextBuildStep;
      }
      for (;;) {
        if (!serving(handle)) return null;
        const queued = yield* storage(
          "The replica could not queue its item index",
          () => stageIndex(queueReplicaSearchRange),
        );
        if (!queued) break;
        steps++;
        yield* nextBuildStep;
      }
      const progress = yield* storage(
        "The replica could not count its item index",
        () => stage(replicaSearchProgress),
      );
      const { total } = progress;
      let { done } = progress;
      yield* setSearch({ _tag: "Building", done, total });
      for (;;) {
        if (!serving(handle)) return null;
        const written = yield* storage(
          "The replica could not write its item index",
          () =>
            stageIndex((db) =>
              db.transaction((tx) =>
                writePendingItemRecords(tx, ITEM_INDEX_ROWS),
              ),
            ),
        );
        if (written === 0) break;
        const before = progressStep({ done, total });
        done += written;
        if (progressStep({ done, total }) !== before)
          yield* setSearch({ _tag: "Building", done, total });
        steps++;
        yield* nextBuildStep;
      }
      yield* storage("The replica could not finish its item index", () =>
        stageIndex(finishReplicaSearchIndex),
      );
      yield* setSearch(READY);
      return steps;
    }).pipe(
      Effect.tapError((problem) =>
        serving(handle)
          ? setSearch({ _tag: "Incomplete", problem: problem.message })
          : Effect.void,
      ),
    );

  const moveCommitted = Effect.gen(function* () {
    const { phase } = state;
    if (phase._tag !== "Open") return;
    const { besideReaders } = phase.handle;
    if (!besideReaders) return;
    const step = storage(
      "The replica could not move the chunks of its last commit",
      besideReaders.moveCommitted,
    );
    while (yield* step) yield* betweenSlices;
  });

  const buildIndex = Effect.gen(function* () {
    const fullText = driver?.fullText;
    const { phase } = state;
    if (
      !fullText ||
      phase._tag !== "Open" ||
      !state.committed.complete ||
      phase.handle === indexComplete
    )
      return;
    const { handle } = phase;
    const { tokenizerVersion } = fullText;
    yield* gate.buildTurn;
    if (!serving(handle)) return;
    yield* storage("The replica could not create its unit index", () =>
      stageIndex((db) => {
        if (!isUnitIndexCurrent(db, tokenizerVersion))
          createUnitIndex(db, tokenizerVersion);
      }),
    );
    const items = yield* buildItems(handle, tokenizerVersion);
    if (items === null) return;
    let ranges = 0;
    for (;;) {
      if (!serving(handle)) return;
      const written = yield* storage(
        "The replica could not write its unit index",
        () => stageIndex(writeUnitStep),
      );
      if (written === 0) break;
      if (ranges === 0) yield* unitsUpdating(true);
      ranges++;
      yield* nextBuildStep;
    }
    indexComplete = handle;
    if (items + ranges === 0) return;
    handle.releaseMemory();
    yield* checkpointOf(handle, "a search index build");
  }).pipe(Effect.ensuring(unitsUpdating(false)));

  const checkpointOf = (writer: ReplicaHandle, after: string) =>
    storage(`The replica could not checkpoint its file after ${after}`, () =>
      writer.checkpoint(),
    ).pipe(
      Effect.tap(() => Effect.sync(() => transitions.checkpointed(null))),
      Effect.catch((problem) =>
        Effect.andThen(
          Effect.sync(() => transitions.checkpointed(problem)),
          logWarning("The replica could not checkpoint its file", {
            after,
            problem: problem._tag,
          }),
        ),
      ),
    );

  const downloadEnded = Effect.suspend(() => {
    const { phase } = state;
    if (phase._tag !== "Open") return Effect.void;
    const writer = phase.handle;
    const before = observer ? writesOf(writer) : null;
    return Effect.gen(function* () {
      yield* checkpointOf(writer, "a download");
      if (before) observer?.maintained?.(since(writer, before));
      const committed = yield* Effect.result(
        lastCommitOf(writer.db, state.committed.complete),
      );
      if (committed._tag === "Failure")
        return yield* becomeUnavailable(committed.failure);
      if (handleOf(state.phase) === writer)
        transitions.reread(committed.success);
      yield* Effect.yieldNow;
    });
  });

  const prepared = (prepareCommit: () => boolean) => {
    const step = storage(
      "The replica could not prepare the commit of the apply",
      prepareCommit,
    );
    return Effect.interruptible(
      Effect.gen(function* () {
        while (yield* step) yield* betweenSlices;
      }),
    );
  };

  const applyIn = (
    writer: ReplicaHandle,
    request: ApplyRequest,
    {
      markComplete,
      around = (written) => written,
    }: {
      readonly markComplete: boolean;
      readonly around?: (
        written: Effect.Effect<void, WebSyncProblem>,
      ) => Effect.Effect<void, WebSyncProblem>;
    },
  ) =>
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const elapsed = monotonicMillis(clock);
      let done: readonly AppliedLibrary[] | null = null;
      let spent = false;
      const before = observer ? writesOf(writer) : null;
      const beganAt = clock.currentTimeMillisUnsafe();
      const began = elapsed();
      const steps = yield* storage(
        "The replica could not begin the apply",
        () => {
          writer.run("begin immediate");
          return request.steps(writer.db);
        },
      );
      let lastProgress: ApplyStep | undefined;
      const slice = storage("The replica could not apply the download", () => {
        const start = elapsed();
        do {
          const next = steps.next();
          if (next.done) {
            done = next.value;
            spent = elapsed() - start >= sliceMillis;
            return;
          }
          if (next.value === undefined) continue;
          if (next.value.commit) {
            writer.run("commit");
            writer.run("begin immediate");
          }
          if (
            next.value.applied !== lastProgress?.applied ||
            next.value.total !== lastProgress.total
          ) {
            request.onProgress?.(next.value);
            lastProgress = next.value;
          }
        } while (elapsed() - start < sliceMillis);
      });
      const written = Effect.gen(function* () {
        yield* Effect.interruptible(
          Effect.gen(function* () {
            while (true) {
              yield* slice;
              if (done !== null) return;
              yield* betweenSlices;
            }
          }),
        );
        yield* spent ? betweenSlices : Effect.yieldNow;
      });
      yield* around(written);
      yield* storage("The replica could not commit the apply", () => {
        if (markComplete)
          writer.run(
            `pragma user_version = ${encodeMark({ stamp, complete: true })}`,
          );
        writer.commitApply();
      });
      return {
        applied: done!,
        times: {
          beganAt,
          committedAt: clock.currentTimeMillisUnsafe(),
          applyMillis: elapsed() - began,
        },
        writes: before ? since(writer, before) : null,
      };
    });

  const whileReadersReadLastCommit =
    (
      writer: ReplicaHandle,
      { openLastCommit, prepareCommit }: BesideReaders,
      { letReadersIn }: ClosedGate,
    ) =>
    (written: Effect.Effect<void, WebSyncProblem>) =>
      Effect.acquireUseRelease(
        storage("The replica could not open its last commit", openLastCommit),
        ({ db }) =>
          Effect.suspend(() => {
            readsRowsOf(db, writer.db);
            return serve(db).pipe(
              Effect.andThen(
                letReadersIn(Effect.andThen(written, prepared(prepareCommit))),
              ),
            );
          }),
        (reader) =>
          Effect.andThen(
            serve(writer.db),
            Effect.sync(() => reader.close()),
          ),
      );

  const publish = (
    writer: ReplicaHandle,
    {
      changed,
      complete,
      touched,
    }: {
      readonly changed: boolean;
      readonly complete: boolean;
      readonly touched: readonly AppliedLibrary[] | undefined;
    },
  ) =>
    Effect.gen(function* () {
      const previous = writer.db;
      const renewed = yield* Effect.gen(function* () {
        const db = changed
          ? yield* storage("The replica could not renew its client", () =>
              writer.renew(),
            )
          : writer.db;
        const committed = yield* lastCommitOf(db, complete);
        if (changed) {
          const prior = revisions.get(previous);
          if (
            prior &&
            touched !== undefined &&
            touched.length > 0 &&
            touched.every(({ library }) => library.type === "group")
          ) {
            const groups = new Set(touched.map(({ library }) => library.id));
            const retained = new Map<number, object>();
            for (const { libraryID, groupID } of getLibraries(db)) {
              const revision = prior.get(libraryID);
              if (revision && (groupID === null || !groups.has(groupID))) {
                retained.set(libraryID, revision);
              }
            }
            revisions.set(db, retained);
          }
          yield* serve(db);
        }
        return committed;
      }).pipe(Effect.result);
      if (renewed._tag === "Success")
        return { writer, committed: renewed.success };
      yield* reopen(
        writer,
        "a commit that it could not publish",
        renewed.failure,
      );
      const reopened = handleOf(state.phase)!;
      return { writer: reopened, committed: state.committed };
    });

  const apply = (request: ApplyRequest) =>
    Effect.gen(function* () {
      yield* open;
      return yield* gate.exclusiveTimed(
        (closed) =>
          Effect.gen(function* () {
            const { phase } = state;
            if (phase._tag !== "Open")
              return yield* Effect.fail<WebSyncProblem>({
                _tag: "storage",
                reason: "failed",
                message: "The replica is not open",
              });
            const writer = phase.handle;
            transitions.began(writer);
            const exit = yield* Effect.exit(
              applyIn(writer, request, {
                markComplete:
                  !state.committed.complete && request.complete !== false,
                ...(request.incremental &&
                  state.committed.complete &&
                  writer.besideReaders && {
                    around: whileReadersReadLastCommit(
                      writer,
                      writer.besideReaders,
                      closed,
                    ),
                  }),
              }),
            );
            if (Exit.isFailure(exit)) {
              const recovered = yield* Effect.exit(
                recover(writer, "the apply", Deferred.makeUnsafe<void>()),
              );
              if (Exit.isFailure(recovered))
                return yield* Effect.failCause(recovered.cause);
              return yield* Effect.failCause(exit.cause);
            }
            if (driver?.fullText && request.complete !== false)
              yield* readyWhenCurrent(writer, driver.fullText.tokenizerVersion);
            transitions.committed(writer);
            const { applied, times, writes } = exit.value;
            const changed = request.visible(applied);
            const wasComplete = state.committed.complete;
            const published = yield* publish(writer, {
              changed,
              complete: state.committed.complete || request.complete !== false,
              touched: request.incremental ? applied : undefined,
            });
            transitions.served(published.writer, published.committed);
            if (
              published.committed.complete &&
              (changed || !wasComplete) &&
              request.onCommit
            )
              yield* request.onCommit;
            yield* Effect.yieldNow;
            const beforeCheckpoint = published.writer.statements();
            yield* checkpointOf(published.writer, "an apply");
            const checkpointed =
              published.writer.statements() - beforeCheckpoint;
            const measured: ReplicaApplyTimes = {
              sequence: (state.lastApply?.sequence ?? 0) + 1,
              ...times,
              closedMillis: closed.millis(),
            };
            transitions.measured(measured);
            if (writes)
              observer?.applied(
                {
                  statements: writes.statements + checkpointed,
                  changes: writes.changes,
                },
                measured,
              );
            return changed;
          }),
        request.onWaiting,
      );
    });

  const servedBuild = gate.exclusive(
    Effect.uninterruptible(
      Effect.gen(function* () {
        yield* closeBuild("a complete rebuild");
        yield* closeHandle;
        fileGeneration++;
        yield* openFile();
        return true;
      }),
    ),
  );

  const open: Effect.Effect<boolean, WebSyncProblem> = Effect.suspend(() => {
    const { phase, build } = state;
    if (phase._tag === "Recovering")
      return Effect.andThen(Deferred.await(phase.done), open);
    if (!handleOf(phase)) return Effect.as(openFile(), false);
    if (!build) return Effect.succeed(false);
    return Effect.flatMap(
      storage("The replica could not read its rebuild", () =>
        decodeMark(readMark(build.db)),
      ),
      (found) => (found.complete ? servedBuild : Effect.succeed(false)),
    );
  });

  const libraries = Effect.suspend(() => {
    const { phase, committed } = state;
    return phase._tag === "Unavailable"
      ? Effect.fail(phase.problem)
      : Effect.succeed(committed);
  });

  const notBuilding = (message: string) =>
    Effect.fail<WebSyncProblem>({ _tag: "storage", reason: "failed", message });

  const beginRebuild = (target: RebuildTarget) =>
    Effect.gen(function* () {
      yield* open;
      const loaded = yield* loadDriver;
      const { phase } = state;
      if (phase._tag !== "Open" || !state.committed.complete)
        return yield* notBuilding("The replica has no complete file to serve");
      yield* closeBuild("a new rebuild");
      const served = phase.handle;
      const build = yield* storage(
        "The replica could not open its rebuild",
        () =>
          openBuild(loaded, {
            file: otherFile(servedFile),
            stamp,
            generation: readGeneration(served.db) + 1,
            target,
          }),
      );
      move({ build });
    });

  const swap = (
    build: ReplicaHandle,
    request: ApplyRequest,
    {
      committed,
      times,
      writes,
    }: {
      readonly committed: CommittedReplica;
      readonly times: Omit<ReplicaApplyTimes, "sequence" | "closedMillis">;
      readonly writes: ReplicaWrites | null;
    },
  ) =>
    gate.exclusiveTimed(
      (closed) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const previous = handleOf(state.phase);
            const previousFile = servedFile;
            const before = writesOf(build);
            if (previous) yield* closeQuietly(previous, "a rebuild");
            fileGeneration++;
            yield* serve(build.db);
            servedFile = otherFile(previousFile);
            move({
              phase: { _tag: "Open", handle: build },
              committed,
              build: null,
            });
            yield* storage("The replica could not remove its old file", () =>
              driver?.remove(previousFile),
            ).pipe(
              Effect.catch((problem) =>
                logWarning("The replica could not remove its old file", {
                  problem: problem._tag,
                }),
              ),
            );
            if (driver?.fullText) yield* setSearch(READY);
            if (request.onCommit) yield* request.onCommit;
            yield* checkpointOf(build, "a rebuild");
            const swapped = since(build, before);
            const measured: ReplicaApplyTimes = {
              sequence: (state.lastApply?.sequence ?? 0) + 1,
              ...times,
              closedMillis: closed.millis(),
            };
            transitions.measured(measured);
            observer?.swapped?.(swapped);
            if (writes)
              observer?.applied(
                {
                  statements: writes.statements + swapped.statements,
                  changes: writes.changes,
                },
                measured,
              );
          }),
        ),
      request.onWaiting,
    );

  const closeRebuild = (request: ApplyRequest) =>
    Effect.gen(function* () {
      const build = state.build;
      if (!build) return yield* notBuilding("The replica has no rebuild");
      const complete = request.complete !== false;
      const exit = yield* Effect.exit(
        applyIn(build, request, { markComplete: complete }),
      );
      if (Exit.isFailure(exit)) {
        dropBroken(build);
        return yield* Effect.failCause(exit.cause);
      }
      if (!complete) return request.visible(exit.value.applied);
      const committed = yield* lastCommitOf(build.db, true).pipe(
        Effect.tapError(() => closeBuild("an unreadable rebuild")),
      );
      yield* swap(build, request, { ...exit.value, committed });
      return true;
    });

  const dropRebuild = Effect.gen(function* () {
    yield* closeBuild("a dropped rebuild");
    const loaded = yield* loadDriver;
    if (!handleOf(state.phase)) return;
    const file = otherFile(servedFile);
    yield* storage("The replica could not remove its rebuild", () => {
      if (loaded.exists(file)) loaded.remove(file);
    });
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      handleOf(state.phase)?.close();
      state.build?.close();
      move({ build: null });
      transitions.closed();
      driver?.close();
      driver = null;
    }),
  );

  return {
    open,
    borrow: Effect.andThen(
      admitThrough(gate.enter("worker-paced")),
      clients.borrow,
    ),
    borrowWindowPaced: Effect.andThen(
      admitThrough(gate.enter("window-paced")),
      clients.borrow,
    ),
    borrowRevocable: Effect.gen(function* () {
      const revoke = yield* admitThrough(gate.enterRevocable);
      return { client: yield* clients.borrow, revoked: Deferred.await(revoke) };
    }),
    stage,
    rebuild: {
      begin: beginRebuild,
      stage: stageBuild,
      close: closeRebuild,
      drop: dropRebuild,
    },
    apply,
    downloadEnded,
    moveCommitted,
    buildIndex,
    libraries,
    report: () => ({
      state: REPORTED[state.phase._tag],
      committed: state.committed,
      lastApply: state.lastApply,
      fileProblem: state.fileProblem,
      waitingForReaders: gate.waiting(),
    }),
    empty: (announce = Effect.void) =>
      gate.exclusive(
        Effect.gen(function* () {
          yield* announce;
          yield* removeFiles;
          yield* openFile();
        }),
      ),
    remove: (announce = Effect.void) =>
      gate.exclusive(Effect.andThen(announce, removeFiles)),
    libraryRevision,
    databaseGeneration: (client) => {
      const generation = clientGenerations.get(client);
      if (generation === undefined)
        throw DbUnavailable.make({
          message: "The client was not opened by this connection",
        });
      return generation;
    },
    itemQueryState: (client, readsSearchIndex) => {
      const rows = `replica:${commitOf(client)}`;
      if (!readsSearchIndex) return rows;
      return `${rows}:${indexWrites}:${SubscriptionRef.getUnsafe(searchIndex)._tag}`;
    },
    searchIndex: {
      countRequest: gate.countRequest,
      state: SubscriptionRef.get(searchIndex),
      changes: SubscriptionRef.changes(searchIndex).pipe(
        Stream.changesWith(sameSearchIndexState),
        Stream.drop(1),
      ),
    },
  } satisfies ReplicaStore;
});
