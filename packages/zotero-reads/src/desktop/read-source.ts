import type { ConfiguredReadMode, EffectiveReadMode } from "#contract/rpc.ts";
import type { Scope, PlatformError } from "effect";
import {
  Deferred,
  Duration,
  Effect,
  FileSystem,
  Ref,
  Schedule,
  Schema,
} from "effect";
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { open, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  reflink,
  ReflinkUnsupportedError,
} from "@zotlit/obsidian-desktop/reflink.ts";
import { ZOTERO_DB_READ_TEMP_PREFIX } from "@zotlit/plugin-kernel/constants.ts";
import {
  isNotFound,
  isPlatformErrno,
  nodeFileSystemCall,
} from "@zotlit/plugin-kernel/errno.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { failureFacts } from "@zotlit/shared/log-text";

import { planReadParents } from "./read-parent.ts";
import type { VerifySnapshot } from "./snapshot-integrity.ts";

import { DbUnavailable } from "#contract/rpc.ts";

const isReflinkUnsupported = Schema.is(ReflinkUnsupportedError);

const CLONE_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 25;
const WAL_HEADER_BYTES = 32;
const MAIN_HEADER_BYTES = 100;
const JOURNAL_HEADER_BYTES = 8;
const JOURNAL_PREFIX_BYTES = 128 * 1024;
const HOT_JOURNAL_MIN_BYTES = 512n;
const JOURNAL_MAGIC = Buffer.from([
  0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7,
]);
const HASH_BUFFER_BYTES = 64 * 1024;

export type ReadFallbackReason = "reflink-unsupported" | "wal-not-replayed";

export interface SqliteUriOptions {
  mode?: "ro";
  immutable?: true;
}

export interface PreparedRead {
  path: string;
  uriOptions: SqliteUriOptions;
  effectiveMode: EffectiveReadMode;
  fingerprint: SourceFingerprint;
  reflinked: boolean;
  fallbackReason?: ReadFallbackReason;
}

type MainState =
  | { exists: false }
  | {
      exists: true;
      dev: bigint;
      ino: bigint;
      birthtimeNs: bigint;
      size: bigint;
      mtimeNs: bigint;
      ctimeNs: bigint;
    };

export type MainIdentity =
  | { exists: false }
  | (Extract<MainState, { exists: true }> & { header: Buffer });

export type WalGeneration =
  | { state: "absent" }
  | { state: "empty" }
  | { state: "unstable" }
  | { state: "present"; digest: string; header: Buffer; size: bigint };

type JournalGeneration =
  | { state: "absent" }
  | { state: "unstable" }
  | ({ state: "active" } & JournalIdentity)
  | ({ state: "inactive" } & JournalIdentity);

interface JournalIdentity {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  header: Buffer;
  prefixDigest: string;
}

interface SourcePair<Main extends MainState = MainIdentity> {
  main: Main;
  wal: WalGeneration;
  journal: JournalGeneration;
}

export interface SourceFingerprint extends SourcePair {
  path: string;
}

type TempReadMode = "reflink" | "copy";

interface AcquiredRead {
  readonly read: PreparedRead;
  readonly release: Effect.Effect<void>;
}

const logDebug = (message: string, annotations: Record<string, unknown> = {}) =>
  Effect.logDebug(message).pipe(
    Effect.annotateLogs(annotations),
    withLogCategory("database", "read-source"),
  );

const logWarning = (
  message: string,
  error: unknown,
  annotations: Record<string, unknown> = {},
) =>
  Effect.logWarning(message).pipe(
    Effect.annotateLogs(annotations),
    Effect.annotateLogs({ failure: failureFacts(error) }),
    withLogCategory("database", "read-source"),
  );

class UnstableSnapshotError extends Schema.TaggedError<
  UnstableSnapshotError,
  { readonly brand: unique symbol }
>()("UnstableSnapshotError", {}) {
  override get message(): string {
    return "Zotero database changed while preparing a read snapshot";
  }
}

const isUnstableSnapshotError = Schema.is(UnstableSnapshotError);

class ReadSnapshotError extends Schema.TaggedError<
  ReadSnapshotError,
  { readonly brand: unique symbol }
>()("ReadSnapshotError", { message: Schema.String }) {}

function toDbUnavailable(cause: unknown): DbUnavailable {
  let error = cause;
  while (error instanceof Error && error.cause instanceof Error) {
    error = error.cause;
  }
  return DbUnavailable.make({
    message: error instanceof Error ? error.message : String(error),
  });
}

function bigintStat(path: string) {
  return nodeFileSystemCall("stat", path, () => stat(path, { bigint: true }));
}

export function buildSqliteUri(
  dbPath: string,
  options: SqliteUriOptions,
): string {
  const url = pathToFileURL(dbPath);
  if (options.mode) url.searchParams.set("mode", options.mode);
  if (options.immutable) url.searchParams.set("immutable", "1");
  return url.href;
}

export const prepareRead = Effect.fnUntraced(function* (
  configuredMode: ConfiguredReadMode,
  sourcePath: string,
  {
    owner,
    fingerprint = null,
  }: {
    owner?: string;
    fingerprint?: SourceFingerprint | null;
  } = {},
): Effect.fn.Return<
  PreparedRead,
  DbUnavailable,
  Scope.Scope | FileSystem.FileSystem
> {
  const pending = yield* makePendingRead();
  yield* Effect.addFinalizer(() => pending.cancel);
  yield* Effect.forkDetach(
    acquireRead(configuredMode, sourcePath, {
      owner,
      fingerprint,
    }).pipe(
      Effect.matchEffect({
        onFailure: (error) => pending.fail(error),
        onSuccess: (acquired) => pending.complete(acquired),
      }),
    ),
  );
  return yield* pending.result;
});

const makePendingRead = Effect.fnUntraced(function* () {
  const deferred = yield* Deferred.make<PreparedRead, DbUnavailable>();
  const state = yield* Ref.make({
    canceled: false,
    release: null as Effect.Effect<void> | null,
  });
  const complete = (acquired: AcquiredRead) =>
    Effect.gen(function* () {
      const abandoned = yield* Ref.modify(state, (current) =>
        current.canceled
          ? [true, current]
          : [false, { ...current, release: acquired.release }],
      );
      if (abandoned) yield* acquired.release;
      else yield* Deferred.succeed(deferred, acquired.read);
    });
  return {
    result: Deferred.await(deferred),
    complete,
    fail: (error: PrepareReadError) =>
      Effect.gen(function* () {
        const current = yield* Ref.get(state);
        if (!current.canceled)
          yield* Deferred.fail(deferred, toDbUnavailable(error));
      }),
    cancel: Effect.gen(function* () {
      const held = yield* Ref.modify(state, (current) => [
        current.release,
        { canceled: true, release: null },
      ]);
      if (held) yield* held;
    }),
  };
});

interface SnapshotOptions {
  readonly owner: string | undefined;
  readonly fingerprint: SourceFingerprint | null;
}

function acquireRead(
  configuredMode: ConfiguredReadMode,
  sourcePath: string,
  snapshot: SnapshotOptions,
): Effect.Effect<AcquiredRead, PrepareReadError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    if (configuredMode === "immutable") {
      const fallbackReason = yield* staleWalReason(sourcePath);
      const acquired = yield* prepareImmutableRead(sourcePath, snapshot);
      return fallbackReason
        ? {
            ...acquired,
            read: { ...acquired.read, fallbackReason },
          }
        : acquired;
    }
    if (configuredMode === "copy")
      return yield* prepareTempRead("copy", sourcePath, snapshot);

    const cloneFallback =
      configuredMode === "auto"
        ? Effect.gen(function* () {
            const fallbackReason: ReadFallbackReason =
              (yield* staleWalReason(sourcePath)) ?? "reflink-unsupported";
            const acquired = yield* prepareTempRead("copy", sourcePath, {
              ...snapshot,
              includeWal: false,
              immutable: true,
            });
            return { ...acquired, read: { ...acquired.read, fallbackReason } };
          })
        : prepareTempRead("copy", sourcePath, snapshot).pipe(
            Effect.map((acquired) => ({
              ...acquired,
              read: {
                ...acquired.read,
                fallbackReason: "reflink-unsupported" as const,
              },
            })),
          );
    return yield* prepareTempRead("reflink", sourcePath, snapshot).pipe(
      Effect.catchIf(
        (error) => isReflinkUnsupported(error),
        () => cloneFallback,
      ),
    );
  });
}

export const staleWalReason = Effect.fnUntraced(
  function* (sourcePath: string) {
    const wal = yield* walGeneration(`${sourcePath}-wal`);
    return wal.state === "present" || wal.state === "unstable"
      ? "wal-not-replayed"
      : undefined;
  },
  Effect.mapError((cause) => toDbUnavailable(cause)),
);

const prepareImmutableRead = Effect.fnUntraced(function* (
  sourcePath: string,
  snapshot: SnapshotOptions,
) {
  return yield* prepareTempRead("reflink", sourcePath, {
    ...snapshot,
    includeWal: false,
    immutable: true,
  }).pipe(
    Effect.catchIf(
      (error) => isReflinkUnsupported(error),
      () =>
        prepareTempRead("copy", sourcePath, {
          ...snapshot,
          includeWal: false,
          immutable: true,
        }),
    ),
  );
});

const prepareTempRead = Effect.fnUntraced(function* (
  mode: TempReadMode,
  sourcePath: string,
  options: SnapshotOptions & { includeWal?: boolean; immutable?: boolean },
) {
  const plan = yield* planParents(sourcePath);
  const tryParent = (
    index: number,
  ): Effect.Effect<AcquiredRead, PrepareReadError, FileSystem.FileSystem> => {
    const parent = plan.parents[index];
    if (parent === undefined)
      return Effect.fail(
        ReadSnapshotError.make({
          message: "No database read snapshot parent was available",
        }),
      );
    return cloneInto(sourcePath, { parent, mode, ...options }).pipe(
      Effect.tap(() =>
        logDebug("Prepared a database read snapshot", {
          reason: plan.reason,
          afterFallback: index > 0,
          mode,
        }),
      ),
      Effect.catchIf(
        (error) =>
          index < plan.parents.length - 1 && isSnapshotParentError(error),
        (error) =>
          logDebug("Database read snapshot parent unusable, falling back", {
            failure: failureFacts(error),
            reason: plan.reason,
          }).pipe(Effect.andThen(tryParent(index + 1))),
      ),
    );
  };
  return yield* tryParent(0);
});

class SnapshotParentError extends Schema.TaggedError<
  SnapshotParentError,
  { readonly brand: unique symbol }
>()("SnapshotParentError", { parent: Schema.String, cause: Schema.Defect() }) {
  override get message(): string {
    return `Cannot create a database read snapshot under ${this.parent}`;
  }
}

const isSnapshotParentError = Schema.is(SnapshotParentError);

type PrepareReadError =
  | DbUnavailable
  | ReadSnapshotError
  | ReflinkUnsupportedError
  | SnapshotParentError
  | PlatformError.PlatformError;

const planParents = Effect.fnUntraced(function* (sourcePath: string) {
  const [tempDevice, databaseDevice] = yield* Effect.all(
    [deviceId(tmpdir()), deviceId(dirname(sourcePath))],
    { concurrency: 1 },
  );
  return planReadParents({
    databasePath: sourcePath,
    tempDevice,
    databaseDevice,
  });
});

const deviceId = Effect.fnUntraced(function* (path: string) {
  return yield* bigintStat(path).pipe(
    Effect.map((stats) => stats.dev),
    Effect.catch((error) =>
      logDebug("Failed to read a volume id", {
        failure: failureFacts(error),
      }).pipe(Effect.as(0n)),
    ),
  );
});

const cloneInto = Effect.fnUntraced(function* (
  sourcePath: string,
  {
    parent,
    mode,
    includeWal = true,
    immutable = false,
    owner,
    fingerprint,
  }: SnapshotOptions & {
    parent: string;
    mode: TempReadMode;
    includeWal?: boolean;
    immutable?: boolean;
  },
) {
  const usable =
    fingerprint?.path === sourcePath &&
    journalIsSafe(fingerprint.journal) &&
    (!includeWal || fingerprint.wal.state !== "unstable")
      ? fingerprint
      : null;
  const isUnstable = (error: unknown) => isUnstableSnapshotError(error);
  const attempt = (known: SourceFingerprint | null) =>
    Effect.gen(function* () {
      const dir = yield* createSnapshotDir(parent, owner);
      return yield* cloneAttempt(sourcePath, {
        dir,
        mode,
        includeWal,
        immutable,
        known,
      }).pipe(
        Effect.onError(() => removeAttemptDir(dir)),
        Effect.catch((error) =>
          Effect.gen(function* () {
            const cloneUnsupported =
              mode === "reflink" && isNativeCloneCapabilityError(error);
            yield* logDebug("Database read snapshot attempt failed", {
              failure: failureFacts(error),
              mode,
              cloneUnsupported,
            });
            if (cloneUnsupported)
              return yield* ReflinkUnsupportedError.make({ cause: error });
            if (isParentWriteFailure(error))
              return yield* SnapshotParentError.make({ parent, cause: error });
            return yield* error;
          }),
        ),
      );
    });
  return yield* attempt(usable).pipe(
    Effect.catchIf(isUnstable, () =>
      Effect.andThen(
        Effect.sleep(Duration.millis(RETRY_BACKOFF_MS)),
        attempt(null).pipe(
          Effect.retry({
            schedule: Schedule.spaced(Duration.millis(RETRY_BACKOFF_MS)),
            times: CLONE_ATTEMPTS - 2,
            while: isUnstable,
          }),
        ),
      ),
    ),
    Effect.catchIf(isUnstable, () =>
      Effect.fail(
        ReadSnapshotError.make({
          message: "Zotero database changed while preparing a read snapshot",
        }),
      ),
    ),
  );
});

const cloneAttempt = Effect.fnUntraced(function* (
  sourcePath: string,
  {
    dir,
    mode,
    includeWal,
    immutable,
    known,
  }: {
    dir: string;
    mode: TempReadMode;
    includeWal: boolean;
    immutable: boolean;
    known: SourceFingerprint | null;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = join(dir, basename(sourcePath));
  const walPath = `${sourcePath}-wal`;
  const journalPath = `${sourcePath}-journal`;
  const before: SourcePair = known
    ? {
        main: known.main,
        wal: includeWal ? known.wal : { state: "absent" },
        journal: known.journal,
      }
    : yield* snapshotPair(sourcePath, {
        walPath,
        journalPath,
        includeWal,
      });
  const observedEffect = Effect.gen(function* () {
    if (!journalIsSafe(before.journal)) return {};
    yield* Effect.all(
      [
        copySource(mode, sourcePath, path),
        includeWal && before.wal.state !== "absent"
          ? copySource(mode, walPath, `${path}-wal`)
          : Effect.void,
      ],
      { concurrency: "unbounded" },
    );
    const acquired = yield* snapshotStates(path, {
      walPath: `${path}-wal`,
      journalPath: `${path}-journal`,
      includeWal,
    });
    const after = yield* snapshotPair(sourcePath, {
      walPath,
      journalPath,
      includeWal,
    }).pipe(Effect.catchTag("ReadSnapshotError", () => Effect.undefined));
    return { acquired, after };
  });
  const observed = yield* observedEffect;
  const matches =
    observed.after !== undefined &&
    observed.acquired !== undefined &&
    sourcePairsEqual(before, observed.after, mainIdentitiesEqual) &&
    sourcePairContentsEqual(before, observed.acquired);
  yield* logDebug("Database read snapshot fingerprint checked", {
    verdict: matches ? "unchanged" : "changed",
    beforeJournalState: before.journal.state,
    beforeWalState: before.wal.state,
    beforeWalSize: walGenerationSize(before.wal),
    acquiredWalState: observed.acquired?.wal.state,
    acquiredWalSize: walGenerationSize(observed.acquired?.wal),
    afterJournalState: observed.after?.journal.state,
    afterWalState: observed.after?.wal.state,
    afterWalSize: walGenerationSize(observed.after?.wal),
  });
  if (!matches) return yield* UnstableSnapshotError.make();
  const uriOptions: SqliteUriOptions = immutable
    ? { mode: "ro", immutable: true }
    : { mode: "ro" };
  const effectiveMode: EffectiveReadMode = immutable ? "immutable" : mode;
  return {
    read: {
      path,
      uriOptions,
      effectiveMode,
      fingerprint: known ?? { path: sourcePath, ...before },
      reflinked: mode === "reflink",
    },
    release: removeReadDir(dir).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
    ),
  };
});

const createSnapshotDir = Effect.fnUntraced(function* (
  parent: string,
  owner: string | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeDirectory(parent, { recursive: true }).pipe(
    Effect.andThen(
      fs.makeTempDirectory({
        directory: parent,
        prefix: `${ZOTERO_DB_READ_TEMP_PREFIX}${process.pid}-${owner ? `${owner}-` : ""}`,
      }),
    ),
    Effect.mapError((cause) => SnapshotParentError.make({ parent, cause })),
  );
});

const PARENT_WRITE_ERRNOS: readonly string[] = ["ENOSPC", "EDQUOT", "EROFS"];

function isParentWriteFailure(error: unknown): boolean {
  return PARENT_WRITE_ERRNOS.some((code) => isPlatformErrno(error, code));
}

const copySource = Effect.fnUntraced(function* (
  mode: TempReadMode,
  sourcePath: string,
  targetPath: string,
) {
  if (mode === "copy") {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.copyFile(sourcePath, targetPath);
  }
  return yield* nodeFileSystemCall("reflink", targetPath, () =>
    reflink(sourcePath, targetPath),
  ).pipe(
    Effect.mapError((error) =>
      isReflinkUnsupported(error.cause) ? error.cause : error,
    ),
  );
});

export const checkClone = (
  read: PreparedRead,
  verifySnapshot: VerifySnapshot,
): Effect.Effect<void, DbUnavailable> =>
  Effect.andThen(
    read.reflinked
      ? readThrough(read.path).pipe(
          Effect.mapError((cause) => toDbUnavailable(cause)),
        )
      : Effect.void,
    verifySnapshot(read.path, "quick"),
  );

export const snapshotSource = Effect.fnUntraced(
  function* (sourcePath: string) {
    const pair = yield* snapshotPair(sourcePath, {
      walPath: `${sourcePath}-wal`,
      journalPath: `${sourcePath}-journal`,
    });
    return { path: sourcePath, ...pair };
  },
  Effect.mapError((cause) => toDbUnavailable(cause)),
);

export function sourceFingerprintsEqual(
  a: SourceFingerprint,
  b: SourceFingerprint,
): boolean {
  return a.path === b.path && sourcePairsEqual(a, b, mainIdentitiesEqual);
}

function observePair<Main extends MainState, E>(
  sourcePath: string,
  {
    walPath,
    journalPath,
    includeWal = true,
  }: { walPath: string; journalPath: string; includeWal?: boolean },
  observeMain: (path: string) => Effect.Effect<Main, E>,
) {
  return Effect.gen(function* () {
    const journalBefore = yield* journalGeneration(journalPath);
    const [main, wal] = yield* Effect.all(
      [
        observeMain(sourcePath),
        includeWal
          ? walGeneration(walPath)
          : Effect.succeed({ state: "absent" } as const),
      ],
      { concurrency: 1 },
    );
    const journalAfter = yield* journalGeneration(journalPath);
    const journal = bracketedJournal(journalBefore, journalAfter);
    return { main, wal, journal };
  });
}

const snapshotPair = (
  sourcePath: string,
  options: { walPath: string; journalPath: string; includeWal?: boolean },
) => observePair(sourcePath, options, mainIdentity);

const snapshotStates = (
  sourcePath: string,
  options: { walPath: string; journalPath: string; includeWal?: boolean },
) => observePair(sourcePath, options, mainState);

function bracketedJournal(
  before: JournalGeneration,
  after: JournalGeneration,
): JournalGeneration {
  return journalGenerationsEqual(before, after)
    ? before
    : { state: "unstable" };
}

function sourcePairsEqual<Main extends MainState = MainIdentity>(
  a: SourcePair<Main>,
  b: SourcePair<Main>,
  mainsEqual: (a: Main, b: Main) => boolean,
): boolean {
  return (
    mainsEqual(a.main, b.main) &&
    walGenerationsEqual(a.wal, b.wal) &&
    journalIsSafe(a.journal) &&
    journalIsSafe(b.journal) &&
    journalGenerationsEqual(a.journal, b.journal)
  );
}

function sourcePairContentsEqual(
  a: SourcePair<MainState>,
  b: SourcePair<MainState>,
): boolean {
  return (
    mainContentsEqual(a.main, b.main) &&
    walGenerationsEqual(a.wal, b.wal) &&
    journalIsSafe(a.journal) &&
    journalIsSafe(b.journal)
  );
}

const mainState = Effect.fnUntraced(function* (path: string) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* openFile(path);
      const stats = yield* fileStat(file);
      return {
        exists: true as const,
        dev: stats.dev,
        ino: stats.ino,
        birthtimeNs: stats.birthtimeNs,
        size: stats.size,
        mtimeNs: stats.mtimeNs,
        ctimeNs: stats.ctimeNs,
      };
    }),
  ).pipe(
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed({ exists: false as const }),
    ),
  );
});

const mainIdentity = Effect.fnUntraced(function* (path: string) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* openFile(path);
      const before = yield* fileStat(file);
      const header = Buffer.alloc(MAIN_HEADER_BYTES);
      const { bytesRead } = yield* fileRead(file, header, 0);
      const stats = yield* fileStat(file);
      if (!sameFileState(before, stats))
        return yield* ReadSnapshotError.make({
          message: "SQLite database changed while it was fingerprinted",
        });
      return {
        exists: true,
        dev: stats.dev,
        ino: stats.ino,
        birthtimeNs: stats.birthtimeNs,
        size: stats.size,
        mtimeNs: stats.mtimeNs,
        ctimeNs: stats.ctimeNs,
        header: header.subarray(0, bytesRead),
      };
    }),
  ).pipe(
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed({ exists: false as const }),
    ),
  );
});

export function mainIdentitiesEqual(a: MainIdentity, b: MainIdentity): boolean {
  return (
    mainStatesEqual(a, b) &&
    (!a.exists || !b.exists || a.header.equals(b.header))
  );
}

function mainStatesEqual(a: MainState, b: MainState): boolean {
  if (!a.exists || !b.exists) return a.exists === b.exists;
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function mainContentsEqual(a: MainState, b: MainState): boolean {
  if (!a.exists || !b.exists) return a.exists === b.exists;
  return a.size === b.size;
}

const walGeneration = Effect.fnUntraced(function* (path: string) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* openFile(path);
      const before = yield* fileStat(file);
      if (before.size === 0n) {
        const after = yield* fileStat(file);
        return after.size === 0n
          ? { state: "empty" as const }
          : { state: "unstable" as const };
      }

      const header = Buffer.alloc(WAL_HEADER_BYTES);
      const verification = Buffer.alloc(WAL_HEADER_BYTES);
      const firstRead = yield* fileRead(file, header, 0);
      const digest = yield* fileDigest(file);
      const secondRead = yield* fileRead(file, verification, 0);
      const after = yield* fileStat(file);
      if (
        firstRead.bytesRead === WAL_HEADER_BYTES &&
        secondRead.bytesRead === WAL_HEADER_BYTES &&
        sameFileState(before, after) &&
        header.equals(verification)
      ) {
        return {
          state: "present" as const,
          digest,
          header,
          size: after.size,
        };
      }
      return { state: "unstable" as const };
    }),
  ).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        isNotFound(error)
          ? { state: "absent" as const }
          : { state: "unstable" as const },
      ),
    ),
  );
});

function walGenerationsEqual(a: WalGeneration, b: WalGeneration): boolean {
  if (a.state !== b.state || a.state === "unstable") return false;
  if (a.state !== "present" || b.state !== "present") return true;
  return (
    a.size === b.size && a.header.equals(b.header) && a.digest === b.digest
  );
}

const journalGeneration = Effect.fnUntraced(function* (path: string) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const pathBefore = yield* bigintStat(path);
      const file = yield* openFile(path);
      const before = yield* fileStat(file);
      const header = Buffer.alloc(JOURNAL_HEADER_BYTES);
      const verification = Buffer.alloc(JOURNAL_HEADER_BYTES);
      const firstRead = yield* fileRead(file, header, 0);
      const prefixDigest = yield* fileDigest(file, JOURNAL_PREFIX_BYTES);
      const secondRead = yield* fileRead(file, verification, 0);
      const after = yield* fileStat(file);
      const pathAfter = yield* bigintStat(path);
      if (
        !sameFileState(pathBefore, before) ||
        !sameFileState(before, after) ||
        !sameFileState(after, pathAfter) ||
        firstRead.bytesRead !== secondRead.bytesRead ||
        !header.equals(verification)
      ) {
        return { state: "unstable" as const };
      }
      const observedHeader = header.subarray(0, firstRead.bytesRead);
      return {
        state:
          after.size > HOT_JOURNAL_MIN_BYTES &&
          observedHeader.equals(JOURNAL_MAGIC)
            ? ("active" as const)
            : ("inactive" as const),
        dev: after.dev,
        ino: after.ino,
        size: after.size,
        mtimeNs: after.mtimeNs,
        ctimeNs: after.ctimeNs,
        header: observedHeader,
        prefixDigest,
      };
    }),
  ).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        isNotFound(error)
          ? { state: "absent" as const }
          : { state: "unstable" as const },
      ),
    ),
  );
});

function journalIsSafe(journal: JournalGeneration): boolean {
  return journal.state === "absent" || journal.state === "inactive";
}

function journalGenerationsEqual(
  a: JournalGeneration,
  b: JournalGeneration,
): boolean {
  if (a.state !== b.state || a.state === "unstable" || b.state === "unstable")
    return false;
  if (a.state === "absent" || b.state === "absent") return true;
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.header.equals(b.header) &&
    a.prefixDigest === b.prefixDigest
  );
}

function sameFileState(
  a: {
    dev: bigint;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
  },
  b: {
    dev: bigint;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
  },
): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function openFile(path: string) {
  return Effect.acquireRelease(
    nodeFileSystemCall("open", path, () => open(path, "r")),
    (file) =>
      nodeFileSystemCall("close", path, () => file.close()).pipe(
        Effect.catch((error) =>
          logWarning("Failed to close a read source file", error),
        ),
      ),
  );
}

function fileStat(file: FileHandle) {
  return nodeFileSystemCall("stat", String(file.fd), () =>
    file.stat({ bigint: true }),
  );
}

function fileRead(file: FileHandle, buffer: Buffer, position: number) {
  return nodeFileSystemCall("read", String(file.fd), () =>
    file.read(buffer, 0, buffer.byteLength, position),
  );
}

const readThrough = Effect.fnUntraced(function* (path: string) {
  yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* openFile(path);
      const buffer = Buffer.allocUnsafe(HASH_BUFFER_BYTES);
      let position = 0;
      while (true) {
        const { bytesRead } = yield* fileRead(file, buffer, position);
        if (bytesRead === 0) break;
        position += bytesRead;
      }
    }),
  );
});

const fileDigest = Effect.fnUntraced(function* (
  file: FileHandle,
  limit = Number.POSITIVE_INFINITY,
) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(HASH_BUFFER_BYTES);
  let position = 0;
  while (position < limit) {
    const { bytesRead } = yield* fileRead(
      file,
      buffer.subarray(0, Math.min(HASH_BUFFER_BYTES, limit - position)),
      position,
    );
    if (bytesRead === 0) break;
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  return hash.digest("hex");
});

export function walGenerationSize(
  wal: WalGeneration | undefined,
): `${bigint}` | undefined {
  return wal?.state === "present" ? `${wal.size}` : undefined;
}

function isNativeCloneCapabilityError(error: unknown): boolean {
  if (isReflinkUnsupported(error)) return true;
  if (process.platform !== "darwin" && process.platform !== "linux") {
    return true;
  }
  return (
    isPlatformErrno(error, "EXDEV") ||
    isPlatformErrno(error, "ENOTSUP") ||
    isPlatformErrno(error, "EOPNOTSUPP")
  );
}

const removeReadDir = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .remove(path, { recursive: true, force: true })
    .pipe(
      Effect.catch((error) =>
        logWarning("Failed to remove database read temp", error),
      ),
    );
});

const removeAttemptDir = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .remove(path, { recursive: true, force: true })
    .pipe(
      Effect.catch((error) =>
        logWarning("Failed to remove failed database read temp", error),
      ),
    );
});
