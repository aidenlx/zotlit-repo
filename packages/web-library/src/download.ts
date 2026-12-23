import { Clock, Duration, Effect, Schema } from "effect";
import type { HttpClient } from "effect/http";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import {
  absentKeys,
  appendInbox,
  appendVersionPage,
  beginLibraryPass,
  clearInbox,
  clearVersionManifest,
  comparesInFull,
  holdsKeys,
  markFetched,
  sameLibrary,
  committedLibraries,
  committedNotesAccess,
  committedVersion,
  completeLibraryPass,
  drain,
  emptyReport,
  isGroupLastReadSetting,
  libraryIDOf,
  recordLocale,
  reconcileStagedLibraries,
  recordUnchanged,
  removeLibrarySteps,
  replaceStagedSettings,
  ReplicaWriter,
  resetVersionManifest,
  stageAccount,
  stageSettings,
  storedGroupLastReadSettings,
  storedGroupVersions,
  versionManifest,
  WAVE_SIZE,
  waves,
} from "@zotlit/db/replica";
import type {
  BuiltLibrary,
  DeltaSync,
  InboxList,
  LibraryChanges,
  ListedLibrary,
  ManifestPosition,
  RemoteLibrary,
  ReplicaRecords,
  WaveReport,
  WriterOptions,
} from "@zotlit/db/replica";
import { failureFacts } from "@zotlit/shared/log-text";
import { withLogCategory } from "@zotlit/shared/logging";
import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";
import type {
  Collection as WebApiCollection,
  Group as WebApiGroup,
  Item as WebApiItem,
  KeyDescription as WebApiKey,
} from "@zotlit/zotero-api";

import type {
  WebApiClient,
  WebApiClientOptions,
  WebApiDecode,
  WebApiSend,
} from "./api-client.ts";
import {
  decodeAnswer,
  isHeaderSafeKey,
  makeWebApiClient,
  MAX_CONCURRENT_REQUESTS,
} from "./api-client.ts";
import type { WebApiError, WebLibrarySyncError } from "./errors.ts";
import {
  describeStorageFailure,
  ReplicaStorageError,
  WebApiKeyInvalid,
  WebApiNoAccess,
  WebApiProtocolError,
} from "./errors.ts";

export const OBJECTS_PER_REQUEST = 50;
export const MAX_OBJECTS_PER_REQUEST = 100;
export const MAX_PASS_ATTEMPTS = 5;
export const RESTART_DELAYS_SECONDS = [2, 4, 8, 16] as const;

export type SyncObjectType = "collection" | "item";

export interface SyncProgress {
  readonly library: RemoteLibrary;
  readonly phase: "collections" | "items";
  readonly done: number;
  readonly total: number;
}

export type LibraryCount =
  | { readonly library: RemoteLibrary; readonly count: "pending" }
  | {
      readonly library: RemoteLibrary;
      readonly count: "known";
      readonly total: number;
    };

export interface DownloadOptions extends WebApiClientOptions {
  readonly budgetBytes?: number;
  readonly objectsPerRequest?: number;
  readonly waveSize?: number;
  readonly onProgress?: (progress: SyncProgress) => void;
  readonly onLibraryCount?: (count: LibraryCount) => void;
  readonly onLibraries?: (libraries: readonly RemoteLibrary[]) => void;
  readonly verified?: VerifiedKey | KeyLibraries;
  readonly build?: boolean;
  readonly writer?: WriterOptions;
}

type PassMode = "incremental" | "compare";

export interface VerifiedKey {
  readonly userID: number;
  readonly client: WebApiClient;
  readonly key: WebApiKey;
}

export interface KeyLibraries extends VerifiedKey {
  readonly readsLibraries: boolean;
  readonly groups: ReadonlyMap<number, number>;
}

export interface SyncAccount {
  readonly userID: number;
  readonly username: string;
}

export type LibraryDownload =
  | {
      readonly library: RemoteLibrary;
      readonly outcome: "unchanged";
      readonly version: number;
    }
  | {
      readonly library: RemoteLibrary;
      readonly outcome: "staged";
      readonly version: number;
      readonly fetched: number;
    }
  | { readonly library: RemoteLibrary; readonly outcome: "removed" }
  | {
      readonly library: RemoteLibrary;
      readonly outcome: "failed";
      readonly error: WebApiError | ReplicaStorageError;
    };

export interface DownloadReport {
  readonly account: SyncAccount;
  readonly libraries: readonly LibraryDownload[];
  readonly changes: DeltaSync | null;
  readonly built: readonly BuiltLibrary[];
  readonly listed: readonly RemoteLibrary[];
  readonly needsApply: boolean;
}

type NotThenable = { readonly then?: undefined } | undefined | void;

type Synchronous<A> = A &
  (Extract<A, PromiseLike<unknown>> extends never ? unknown : never) &
  (A extends void ? NotThenable : unknown);

export type ReplicaStage = <A>(
  write: (db: ZoteroWriteDatabase) => Synchronous<A>,
) => A;

export const stageOn =
  (db: ZoteroWriteDatabase): ReplicaStage =>
  (write) =>
    write(db);

function storage<A>(
  stage: ReplicaStage,
  write: (db: ZoteroWriteDatabase) => Synchronous<A>,
): Effect.Effect<A, ReplicaStorageError> {
  return Effect.try({
    try: () => stage(write),
    catch: (cause) =>
      ReplicaStorageError.make(
        describeStorageFailure(
          "The replica could not store the download",
          cause,
        ),
      ),
  });
}

function libraryPath(library: RemoteLibrary): string {
  return library.type === "user"
    ? `/users/${library.id}`
    : `/groups/${library.id}`;
}

function groupReadTimes(
  settings: Readonly<Record<string, { readonly value: unknown }>>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(settings)
      .filter(
        ([key, { value }]) =>
          isGroupLastReadSetting(key) && Number.isInteger(value),
      )
      .map(([key, { value }]) => [key, value as number]),
  );
}

export function libraryKey(library: RemoteLibrary) {
  return `${library.type}:${library.id}` as const;
}

function readsGroup(key: WebApiKey, groupID: number): boolean {
  const groups = key.access.groups ?? {};
  return !!(groups.all?.library || groups[String(groupID)]?.library);
}

function protocol(
  path: string,
  reason: WebApiProtocolError["reason"],
  message: string,
): WebApiProtocolError {
  return WebApiProtocolError.make({ message, path, reason });
}

class VersionChanged extends Schema.TaggedError<
  VersionChanged,
  { readonly brand: unique symbol }
>()("VersionChanged", {}) {}

function atAnchor(
  version: number,
  anchor: number,
): Effect.Effect<void, VersionChanged> {
  return version === anchor ? Effect.void : Effect.fail(VersionChanged.make());
}

type LibraryParams = ReturnType<typeof libraryParams>;

function libraryParams(library: RemoteLibrary) {
  return {
    libraryType: library.type === "user" ? "users" : "groups",
    libraryID: library.id,
  } as const;
}

interface BuildTarget {
  readonly writer: ReplicaWriter;
  readonly libraryID: number;
  readonly report: WaveReport;
}

interface LibraryRun {
  readonly budgetBytes: number;
  readonly objectsPerRequest: number;
  readonly waveSize: number;
  readonly build: BuildTarget | null;
  readonly inbox: { records: number };
  readonly stage: ReplicaStage;
  readonly client: WebApiClient;
  readonly library: RemoteLibrary;
  readonly group: WebApiGroup | undefined;
  readonly onProgress: ((progress: SyncProgress) => void) | undefined;
  readonly onLibraryCount: ((count: LibraryCount) => void) | undefined;
  readonly mode: PassMode;
  readonly notesAccess: boolean;
}

interface VersionList {
  readonly target: string;
  readonly send: (params: LibraryParams, since: number) => WebApiSend;
  readonly decode: WebApiDecode<
    Effect.Success<ReturnType<typeof decodeAnswer.itemVersions>>,
    Effect.Error<ReturnType<typeof decodeAnswer.itemVersions>>
  >;
}

const VERSION_LISTS: Record<SyncObjectType, readonly VersionList[]> = {
  collection: [
    {
      target: "collections",
      send: (params, since) => (api) =>
        api.collectionVersions({
          params,
          query: { format: "versions", since },
          responseMode: "response-only",
        }),
      decode: decodeAnswer.collectionVersions,
    },
  ],
  item: [
    {
      target: "items/top",
      send: (params, since) => (api) =>
        api.topItemVersions({
          params,
          query: { format: "versions", since, includeTrashed: 1 },
          responseMode: "response-only",
        }),
      decode: decodeAnswer.topItemVersions,
    },
    ...(["note", "attachment", "annotation"] as const).map(
      (itemType): VersionList => ({
        target: "items",
        send: (params, since) => (api) =>
          api.itemVersions({
            params,
            query: { format: "versions", since, itemType, includeTrashed: 1 },
            responseMode: "response-only",
          }),
        decode: decodeAnswer.itemVersions,
      }),
    ),
  ],
};

interface ObjectKind<R extends { readonly key: string }> {
  readonly objectType: SyncObjectType;
  readonly plural: "items" | "collections";
  readonly read: (
    client: WebApiClient,
    request: { path: string; params: LibraryParams; keys: readonly string[] },
  ) => Effect.Effect<
    {
      readonly headers: {
        readonly "last-modified-version": number;
        readonly "total-results"?: number;
      };
      readonly body: readonly R[];
    },
    WebApiError | ReplicaStorageError
  >;
  readonly records: (wave: readonly R[]) => ReplicaRecords;
}

const ITEMS: ObjectKind<WebApiItem> = {
  objectType: "item",
  plural: "items",
  read: (client, { path, params, keys }) =>
    client.read({
      path,
      send: (api) =>
        api.items({
          params,
          query: {
            itemKey: keys.join(","),
            limit: keys.length,
            includeTrashed: 1,
          },
          responseMode: "response-only",
        }),
      decode: decodeAnswer.items,
    }),
  records: (items) => ({ items }),
};

const COLLECTIONS: ObjectKind<WebApiCollection> = {
  objectType: "collection",
  plural: "collections",
  read: (client, { path, params, keys }) =>
    client.read({
      path,
      send: (api) =>
        api.collections({
          params,
          query: { collectionKey: keys.join(","), limit: keys.length },
          responseMode: "response-only",
        }),
      decode: decodeAnswer.collections,
    }),
  records: (collections) => ({ collections }),
};

const fetchVersions = Effect.fnUntraced(function* (
  run: LibraryRun,
  objectType: SyncObjectType,
  { since, anchor }: { since: number; anchor: number },
) {
  const write = (op: (db: ZoteroWriteDatabase) => void) => {
    try {
      run.stage(op);
    } catch (cause) {
      throw ReplicaStorageError.make(
        describeStorageFailure(
          "The replica could not store the version map",
          cause,
        ),
      );
    }
  };
  const params = libraryParams(run.library);
  for (const [rank, list] of VERSION_LISTS[objectType].entries()) {
    const path = `${libraryPath(run.library)}/${list.target}`;
    const version = yield* run.client.readVersions({
      path,
      send: list.send(params, since),
      decode: list.decode,
      pages: {
        pageBytes: run.budgetBytes / 256,
        begin: () =>
          write((db) =>
            resetVersionManifest(db, run.library, { objectType, rank }),
          ),
        append: (page) =>
          write((db) =>
            appendVersionPage(db, run.library, { objectType, rank, page }),
          ),
      },
    });
    yield* atAnchor(version, anchor);
  }
  return yield* storage(run.stage, (db) =>
    versionManifest(db, run.library, { objectType }).counts(),
  );
});

const fetchBatch = Effect.fnUntraced(function* <
  R extends { readonly key: string },
>(
  run: LibraryRun,
  kind: ObjectKind<R>,
  { keys, anchor }: { keys: readonly string[]; anchor: number },
) {
  const path = `${libraryPath(run.library)}/${kind.plural}`;
  const params = libraryParams(run.library);
  const found = new Map<string, R>();
  let missing = [...keys];
  while (missing.length > 0) {
    const { headers, body: list } = yield* kind.read(run.client, {
      path,
      params,
      keys: missing,
    });
    yield* atAnchor(headers["last-modified-version"], anchor);
    const requested = new Set(missing);
    const objects = list.filter((object) => requested.has(object.key));
    const total = headers["total-results"];
    const before = found.size;
    for (const object of objects) found.set(object.key, object);
    if (total === undefined || total <= list.length) break;
    if (found.size === before) {
      return yield* protocol(
        path,
        "truncated",
        `The answer to ${path} held ${list.length} of ${total} objects and gave no new one`,
      );
    }
    missing = missing.filter((key) => !found.has(key));
  }
  return [...found.values()];
});

const downloadObjects = Effect.fnUntraced(function* <
  R extends { readonly key: string },
>(
  run: LibraryRun,
  kind: ObjectKind<R>,
  {
    versions,
    anchor,
  }: { versions: { total: number; wanted: number }; anchor: number },
) {
  const { total, wanted } = versions;
  let done = total - wanted;
  const report = () =>
    run.onProgress?.({ library: run.library, phase: kind.plural, done, total });
  report();
  const width = Math.max(
    1,
    Math.floor(
      Math.min(
        run.objectsPerRequest,
        MAX_OBJECTS_PER_REQUEST,
        run.budgetBytes / (512 * 1024),
      ),
    ),
  );
  let after: ManifestPosition | null = null;
  while (done < total) {
    const listed: ManifestPosition[] = yield* storage(run.stage, (db) =>
      versionManifest(db, run.library, {
        objectType: kind.objectType,
      }).keysAfter(after, width * MAX_CONCURRENT_REQUESTS),
    );
    if (listed.length === 0) break;
    after = listed.at(-1)!;
    const keys = listed.map((entry) => entry.key);
    yield* Effect.forEach(
      [...waves(keys, width)],
      (keys) => fetchBatch(run, kind, { keys, anchor }),
      { concurrency: MAX_CONCURRENT_REQUESTS },
    ).pipe(
      Effect.flatMap((fetched) =>
        Effect.forEach(
          waves(fetched.flat(), run.waveSize),
          (wave) => hold(run, kind, wave),
          { concurrency: 1, discard: true },
        ),
      ),
    );
    done += listed.length;
    report();
  }
  return wanted;
});

function hold<R extends { readonly key: string }>(
  run: LibraryRun,
  kind: ObjectKind<R>,
  wave: readonly R[],
) {
  const { build } = run;
  if (build === null)
    return Effect.andThen(
      stageInbox(run, { list: kind.plural, values: wave }),
      storage(run.stage, (db) =>
        markFetched(db, run.library, {
          objectType: kind.objectType,
          keys: wave.map((record) => record.key),
        }),
      ),
    );
  return storage(run.stage, (db) =>
    drain(
      build.writer.wave(
        db,
        { libraryID: build.libraryID, ...kind.records(wave) },
        { report: build.report },
      ),
    ),
  );
}

function stageInbox(
  run: LibraryRun,
  { list, values }: { list: InboxList; values: readonly unknown[] },
) {
  run.inbox.records += values.length;
  return Effect.forEach(
    waves(values, run.waveSize),
    (wave) =>
      storage(run.stage, (db) =>
        appendInbox(db, run.library, { list, values: wave }),
      ),
    { concurrency: 1, discard: true },
  );
}

function removeAbsent(run: LibraryRun, build: BuildTarget) {
  return Effect.gen(function* () {
    const absent = yield* storage(run.stage, (db) => ({
      items: absentKeys(db, run.library, "item"),
      collections: absentKeys(db, run.library, "collection"),
    }));
    for (const kind of ["items", "collections"] as const)
      for (const keys of waves(absent[kind]))
        yield* storage(run.stage, (db) =>
          drain(
            build.writer.remove(
              db,
              { libraryID: build.libraryID, [kind]: keys },
              { report: build.report },
            ),
          ),
        );
  });
}

const fetchDeleted = Effect.fnUntraced(function* (
  run: LibraryRun,
  { since, anchor }: { since: number; anchor: number },
) {
  const path = `${libraryPath(run.library)}/deleted`;
  const { headers, body } = yield* run.client.read({
    path,
    send: (api) =>
      api.deleted({
        params: libraryParams(run.library),
        query: { since },
        responseMode: "response-only",
      }),
    decode: decodeAnswer.deleted,
  });
  yield* atAnchor(headers["last-modified-version"], anchor);
  const { collections, items, settings = [] } = body;
  return { collections, items, settings };
});

const stageAllSettings = (
  run: LibraryRun,
  remote: Readonly<Record<string, { readonly value: unknown }>>,
) =>
  storage(run.stage, (db) => {
    const gone = storedGroupLastReadSettings(db).filter(
      (key) => !(key in remote),
    );
    replaceStagedSettings(db, run.library, {
      ...groupReadTimes(remote),
      ...Object.fromEntries(gone.map((key) => [key, null])),
    });
  });

const reconcile = Effect.fnUntraced(function* (
  run: LibraryRun,
  anchor: number,
) {
  yield* Effect.logDebug(
    "The deletion log starts after the stored version; the library is compared in full",
  ).pipe(Effect.annotateLogs({ library: libraryKey(run.library) }));
  if (run.library.type === "user") {
    const path = `${libraryPath(run.library)}/settings`;
    const settings = yield* run.client.read({
      path,
      send: (api) =>
        api.settings({
          params: libraryParams(run.library),
          query: {},
          headers: {},
          responseMode: "response-only",
        }),
      decode: decodeAnswer.settings,
    });
    if (settings === undefined)
      return yield* protocol(
        path,
        "body",
        `The answer to ${path} holds no settings`,
      );
    yield* atAnchor(settings.headers["last-modified-version"], anchor);
    yield* stageAllSettings(run, settings.body);
  }
  yield* compareInFull(run, anchor);
  return null;
});

function countLibrary(
  run: LibraryRun,
  collections: { total: number },
  items: { total: number },
): void {
  run.onLibraryCount?.({
    library: run.library,
    count: "known",
    total: collections.total + items.total,
  });
}

const compareInFull = Effect.fnUntraced(function* (
  run: LibraryRun,
  anchor: number,
) {
  const window = { since: 0, anchor };
  let fetched = 0;
  run.onLibraryCount?.({ library: run.library, count: "pending" });
  const maps = {
    collection: yield* fetchVersions(run, "collection", window),
    item: yield* fetchVersions(run, "item", window),
  };
  countLibrary(run, maps.collection, maps.item);
  fetched += yield* downloadObjects(run, COLLECTIONS, {
    versions: maps.collection,
    anchor,
  });
  fetched += yield* downloadObjects(run, ITEMS, {
    versions: maps.item,
    anchor,
  });
  return fetched;
});

const beginPass = Effect.fnUntraced(function* (
  run: LibraryRun,
  {
    since,
    settings,
  }: {
    since: number;
    settings: {
      readonly headers: { readonly "last-modified-version": number };
      readonly body: Readonly<Record<string, { readonly value: unknown }>>;
    };
  },
) {
  const { stage, library } = run;
  const anchor = settings.headers["last-modified-version"];
  yield* storage(stage, (db) =>
    beginLibraryPass(db, {
      library,
      sinceVersion: since,
      targetVersion: anchor,
      notesAccess: run.notesAccess,
    }),
  );
  if (library.type === "user") {
    yield* run.mode === "incremental"
      ? storage(stage, (db) =>
          replaceStagedSettings(db, library, groupReadTimes(settings.body)),
        )
      : stageAllSettings(run, settings.body);
  }
  return anchor;
});

const runPass = Effect.fnUntraced(function* (run: LibraryRun) {
  const { stage, client, library, group, build } = run;
  run.inbox.records = 0;
  if (build === null)
    yield* storage(stage, (db) => {
      clearInbox(db, library);
      clearVersionManifest(db, library, { ifPresent: true });
    });
  const keysBefore =
    build !== null &&
    (yield* storage(stage, (db) => holdsKeys(db, build.libraryID)));
  run.onLibraryCount?.({ library, count: "pending" });
  const since =
    run.mode === "incremental"
      ? ((yield* storage(stage, (db) => committedVersion(db, library))) ?? 0)
      : 0;
  const settingsPath = `${libraryPath(library)}/settings`;
  const params = libraryParams(library);
  const anchor = yield* client
    .read({
      path: settingsPath,
      send: (api) =>
        since > 0
          ? api.settings({
              params,
              query: { since },
              headers: { "if-modified-since-version": since },
              responseMode: "response-only",
            })
          : api.settings({
              params,
              query: {},
              headers: {},
              responseMode: "response-only",
            }),
      decode: decodeAnswer.settings,
    })
    .pipe(
      Effect.flatMap((settings) =>
        settings === undefined
          ? Effect.succeed(null)
          : beginPass(run, { since, settings }),
      ),
    );
  if (anchor === null) {
    run.onLibraryCount?.({ library, count: "known", total: 0 });
    if (group === undefined) {
      const now = yield* Clock.currentTimeMillis;
      yield* storage(stage, (db) =>
        recordUnchanged(
          db,
          library,
          Temporal.Instant.fromEpochMilliseconds(now),
        ),
      );
      return { outcome: "unchanged", version: since } as const;
    }
    yield* storage(stage, (db) =>
      beginLibraryPass(db, {
        library,
        sinceVersion: since,
        targetVersion: since,
        notesAccess: run.notesAccess,
      }),
    );
    return { outcome: "staged", version: since, fetched: 0 } as const;
  }
  const deleted = (lists: {
    items: readonly string[];
    collections: readonly string[];
  }) =>
    Effect.andThen(
      stageInbox(run, { list: "deletedItems", values: lists.items }),
      stageInbox(run, {
        list: "deletedCollections",
        values: lists.collections,
      }),
    );
  const absent = () =>
    Effect.flatMap(
      storage(stage, (db) => ({
        items: absentKeys(db, library, "item"),
        collections: absentKeys(db, library, "collection"),
      })),
      deleted,
    );
  let fetched: number;
  if (run.mode !== "incremental") {
    fetched = yield* compareInFull(run, anchor);
    if (build === null) yield* absent();
    else if (keysBefore) yield* removeAbsent(run, build);
  } else {
    const window = { since, anchor };
    const collectionVersions = yield* fetchVersions(run, "collection", window);
    const itemVersions = yield* fetchVersions(run, "item", window);
    countLibrary(run, collectionVersions, itemVersions);
    const collections = yield* downloadObjects(run, COLLECTIONS, {
      versions: collectionVersions,
      anchor,
    });
    const items = yield* downloadObjects(run, ITEMS, {
      versions: itemVersions,
      anchor,
    });
    fetched = collections + items;
    const listed = yield* fetchDeleted(run, window).pipe(
      Effect.catchIf(
        (error) =>
          error._tag === "WebApiProtocolError" &&
          error.reason === "deleteLogExpired",
        () => reconcile(run, anchor),
      ),
    );
    if (listed === null) yield* absent();
    else {
      yield* deleted(listed);
      if (library.type === "user")
        yield* storage(stage, (db) =>
          stageSettings(
            db,
            library,
            Object.fromEntries(
              listed.settings
                .filter(isGroupLastReadSetting)
                .map((key) => [key, null]),
            ),
          ),
        );
    }
  }
  if (build)
    yield* storage(stage, (db) =>
      drain(
        build.writer.closePass(db, build.libraryID, { report: build.report }),
      ),
    );
  yield* storage(stage, (db) => {
    if (build) completeLibraryPass(db, library);
    clearVersionManifest(db, library);
  });
  return {
    outcome: "staged",
    version: anchor,
    fetched,
  } as const;
});

const syncLibrary = Effect.fnUntraced(function* (
  run: LibraryRun,
): Effect.fn.Return<LibraryDownload> {
  const label = libraryKey(run.library);
  for (let attempt = 1; ; attempt++) {
    const result = yield* runPass(run).pipe(
      Effect.onError(() =>
        storage(run.stage, (db) => {
          clearVersionManifest(db, run.library, { ifPresent: true });
          if (run.build === null) clearInbox(db, run.library);
        }).pipe(Effect.ignore),
      ),
      Effect.map((value): LibraryDownload => ({
        ...value,
        library: run.library,
      })),
      Effect.catchTag("VersionChanged", () =>
        attempt < MAX_PASS_ATTEMPTS
          ? Effect.as(
              Effect.logDebug(
                "The library changed during the sync; the pass starts again",
              ).pipe(
                Effect.annotateLogs({ library: label, attempt }),
                Effect.andThen(
                  Effect.sleep(
                    Duration.seconds(RESTART_DELAYS_SECONDS[attempt - 1]!),
                  ),
                ),
              ),
              null,
            )
          : Effect.fail(
              protocol(
                libraryPath(run.library),
                "libraryChanging",
                `The library ${label} changed during each of ${attempt} passes`,
              ),
            ),
      ),
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning("The library could not be downloaded").pipe(
            Effect.annotateLogs({
              library: label,
              failure: failureFacts(error),
            }),
            Effect.andThen(
              Effect.sync(() =>
                run.onLibraryCount?.({
                  library: run.library,
                  count: "known",
                  total: 0,
                }),
              ),
            ),
          ),
          { library: run.library, outcome: "failed", error } as LibraryDownload,
        ),
      ),
    );
    if (result !== null) return result;
  }
});

const checkKey = (client: WebApiClient) =>
  client
    .read({
      path: "/keys/current",
      send: (api) => api.currentKey({ responseMode: "response-only" }),
      decode: decodeAnswer.currentKey,
    })
    .pipe(
      Effect.catchTag("WebApiNoAccess", () =>
        Effect.fail(
          WebApiKeyInvalid.make({
            message: "The Zotero Web API does not accept this API key",
          }),
        ),
      ),
    );

const listGroups = Effect.fnUntraced(function* (
  client: WebApiClient,
  key: WebApiKey,
) {
  const groups = key.access.groups ?? {};
  if (!Object.values(groups).some((access) => access.library)) {
    return new Map<number, number>();
  }
  const path = `/users/${key.userID}/groups`;
  const { headers, body: versions } = yield* client.read({
    path,
    send: (api) =>
      api.groupVersions({
        params: { userID: key.userID },
        query: { format: "versions" },
        responseMode: "response-only",
      }),
    decode: decodeAnswer.groupVersions,
  });
  const listed = Object.keys(versions).length;
  const total = headers["total-results"];
  if (total !== listed) {
    return yield* protocol(
      path,
      "truncated",
      `The answer to ${path} held ${listed} groups and gave Total-Results ${total}`,
    );
  }
  return new Map(
    Object.entries(versions)
      .map(([id, version]) => [Number(id), version] as const)
      .filter(([id]) => readsGroup(key, id)),
  );
});

const fetchGroup = Effect.fnUntraced(function* (
  client: WebApiClient,
  groupID: number,
) {
  const path = `/groups/${groupID}`;
  const group = yield* client.read({
    path,
    send: (api) =>
      api.group({ params: { groupID }, responseMode: "response-only" }),
    decode: decodeAnswer.group,
  });
  if (group.id !== groupID) {
    return yield* protocol(
      path,
      "body",
      `The answer to ${path} is another group`,
    );
  }
  return group;
});

export const verifyKey = Effect.fnUntraced(function* (
  options: WebApiClientOptions,
): Effect.fn.Return<VerifiedKey, WebLibrarySyncError, HttpClient.HttpClient> {
  if (!isHeaderSafeKey(options.apiKey))
    return yield* WebApiKeyInvalid.make({
      message: "The Zotero Web API does not accept this API key",
    });
  const client = yield* makeWebApiClient(options);
  const key = yield* checkKey(client);
  return { userID: key.userID, client, key };
});

export const listKeyLibraries = Effect.fnUntraced(function* (
  verified: VerifiedKey,
): Effect.fn.Return<KeyLibraries, WebLibrarySyncError> {
  const groups = yield* listGroups(verified.client, verified.key);
  return {
    ...verified,
    readsLibraries: !!verified.key.access.user?.library || groups.size > 0,
    groups,
  };
});

const hasGroups = (key: VerifiedKey | KeyLibraries): key is KeyLibraries =>
  "groups" in key;

export function listedLibraries({
  key,
  groups,
}: Pick<KeyLibraries, "key" | "groups">): ListedLibrary[] {
  return [
    ...(key.access.user?.library
      ? [
          {
            type: "user",
            id: key.userID,
            notesAccess: !!key.access.user.notes,
          } as const,
        ]
      : []),
    ...[...groups.keys()].map(
      (id) => ({ type: "group", id, notesAccess: true }) as const,
    ),
  ];
}

export const downloadReplica = Effect.fnUntraced(
  function* (
    stage: ReplicaStage,
    {
      onProgress,
      onLibraries,
      onLibraryCount,
      verified,
      build = false,
      writer: writerOptions = {},
      budgetBytes = workerMemoryBudgetBytes(),
      objectsPerRequest = OBJECTS_PER_REQUEST,
      waveSize = WAVE_SIZE,
      ...clientOptions
    }: DownloadOptions,
  ): Effect.fn.Return<
    DownloadReport,
    WebLibrarySyncError,
    HttpClient.HttpClient
  > {
    const checked = verified ?? (yield* verifyKey(clientOptions));
    const { client, key } = checked;
    const readsUser = !!key.access.user?.library;
    const groupVersions = hasGroups(checked)
      ? checked.groups
      : yield* listGroups(client, key);
    if (!readsUser && groupVersions.size === 0) {
      return yield* WebApiNoAccess.make({
        message:
          "The API key cannot read the personal library or any group library",
        path: "/keys/current",
      });
    }
    const account = { userID: key.userID, username: key.username };
    const renamed = yield* storage(stage, (db) => stageAccount(db, account));
    const listed = listedLibraries({ key, groups: groupVersions });
    yield* storage(stage, (db) => {
      reconcileStagedLibraries(db, listed);
      if (!build) clearInbox(db);
    });
    const writer = build
      ? yield* storage(stage, (db) => {
          const locale = recordLocale(db, writerOptions.locale);
          return new ReplicaWriter(db, "build", { ...writerOptions, locale });
        })
      : null;

    const libraries: LibraryDownload[] = [];
    const built: BuiltLibrary[] = [];
    const changes: LibraryChanges[] = [];
    const removed: RemoteLibrary[] = [];
    const stored = yield* storage(stage, (db) => storedGroupVersions(db));
    const unread = yield* storage(stage, (db) =>
      committedLibraries(db, key.userID).filter(
        (library) => !listed.some((read) => sameLibrary(read, library)),
      ),
    );
    for (const library of unread) {
      if (writer)
        yield* storage(stage, (db) =>
          drain(removeLibrarySteps(db, writer, { library })),
        );
      else removed.push(library);
      libraries.push({ library, outcome: "removed" });
    }

    const runs: { library: RemoteLibrary; groupVersion?: number }[] = [
      ...(readsUser
        ? [{ library: { type: "user", id: key.userID } as const }]
        : []),
      ...[...groupVersions].map(([id, version]) => ({
        library: { type: "group", id } as const,
        groupVersion: version,
      })),
    ];
    onLibraries?.(runs.map(({ library }) => library));
    const inbox = { records: 0 };
    for (const { library, groupVersion } of runs) {
      const group =
        groupVersion !== undefined &&
        (writer !== null || stored.get(library.id) !== groupVersion)
          ? yield* fetchGroup(client, library.id).pipe(Effect.result)
          : undefined;
      if (group !== undefined && group._tag === "Failure") {
        onLibraryCount?.({ library, count: "known", total: 0 });
        libraries.push({ library, outcome: "failed", error: group.failure });
        continue;
      }
      const { notesAccess } = listed.find((read) =>
        sameLibrary(read, library),
      )!;
      const target = writer
        ? yield* storage(stage, (db) => ({
            writer,
            libraryID: libraryIDOf(db, library, group?.success),
            report: emptyReport(),
          }))
        : null;
      const mode: PassMode = writer
        ? "compare"
        : yield* storage(stage, (db) =>
            (committedVersion(db, library) ?? 0) > 0 &&
            (committedNotesAccess(db, library) !== notesAccess ||
              comparesInFull(db, library))
              ? "compare"
              : "incremental",
          );
      const download = yield* syncLibrary({
        stage,
        client,
        library,
        group: group?.success,
        onProgress,
        onLibraryCount,
        mode,
        budgetBytes,
        objectsPerRequest,
        waveSize,
        notesAccess,
        build: target,
        inbox,
      });
      libraries.push(download);
      if (download.outcome !== "staged") continue;
      if (target)
        built.push({
          library,
          version: download.version,
          report: target.report,
        });
      else
        changes.push({
          library,
          ...(group?.success ? { group: group.success } : {}),
          targetVersion: download.version,
          notesAccess,
          records: inbox.records,
        });
    }
    const delta =
      writer || (changes.length === 0 && removed.length === 0 && !renamed)
        ? null
        : { libraries: changes, removed };
    return {
      account,
      libraries,
      changes: delta,
      built,
      listed: listed.map(({ type, id }) => ({ type, id })),
      needsApply: writer ? built.length > 0 : delta !== null,
    };
  },
  withLogCategory("zotlit", "web-library"),
);
