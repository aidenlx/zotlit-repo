import type {
  ItemQueryAnswer,
  ItemQueryJob,
  ItemQueryTypedJob,
} from "#contract/item-query.ts";
import type {
  QueryAnswerPart,
  QueryFailed,
  ReadsConfig,
  WorkLabelSource,
} from "#contract/rpc.ts";
import type { DbUnavailable } from "#contract/rpc.ts";
import type { SourceIdentity } from "#contract/source-identity.ts";
import {
  Cause,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  FileSystem,
  Layer,
  Option,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";

import {
  fetchAnnotationSources,
  fetchAttachmentSources,
  fetchItemFacets,
  fetchNoteSource,
  hydrationReadBytes,
  getAccountUserID,
  getAnnotationsByKey,
  getAnnotationsByParent,
  getAnnotViewAttachments,
  getAttachmentAnnotationCount,
  getAttachmentByItemId,
  getAttachmentByKey,
  getAttachmentFile,
  getAttachmentPage,
  getAttachmentsByKey,
  getAttachmentsByParents,
  getChildNotesByParentIDs,
  getAllTagNames,
  getCollectionIDByKey,
  getIndexedItemIDsByCollection,
  getIndexedItemCount,
  getItemDisplayRefsByIDs,
  getItemRefByID,
  getItemsByID,
  getItemsByKey,
  getItemTypeByKey,
  getLibraries,
  getLibraryTagNames,
  getNotesByKey,
  getNoteItemIDsByCollection,
  getNoteItemIDsByLibrary,
  getNoteRefsByItemIDs,
  getRelatedKeysByItemID,
  getZoteroDatabaseIdentity,
  isChildItemFields,
  resolveIndexedKeyLibrary,
} from "@zotlit/db";
import type { Attachment, Item, ZoteroDatabase } from "@zotlit/db";
import type { SearchPort } from "@zotlit/item-query";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import {
  onlineReadLimits,
  payloadMemoryBytes,
} from "@zotlit/shared/worker-memory";

import { withChangedItems } from "./changed-items.ts";
import { CITEKEY_WINDOW, makeCitationLookup } from "./citation-lookup.ts";
import { Connection, read, toDbUnavailable } from "./connection.ts";
import { readIndexedItemIDs } from "./item-scan.ts";
import { ItemSearch } from "./item-search.ts";
import {
  hydrationPageCosts,
  itemsByIndexedKeys,
} from "./items-by-indexed-keys.ts";
import { listCollectionChoices } from "./membership.ts";
import type { SnapshotRevision } from "./snapshot/export.ts";
import { exportItemSnapshot } from "./snapshot/export.ts";

import {
  ReadTooLarge,
  SnapshotExpired,
  SnapshotId,
  ZoteroReads,
} from "#contract/rpc.ts";

const isReadTooLarge = Schema.is(ReadTooLarge);

const COLLECTION_SCOPE_QUERIES = {
  "literature-items": getIndexedItemIDsByCollection,
  notes: getNoteItemIDsByCollection,
} as const;

interface QueryRead {
  readonly budgetBytes?: number;
  readonly client: ZoteroDatabase;
  readonly libraryRevision?: (libraryID: number) => object;
  readonly recentRows?: true;
  readonly identity: Effect.Effect<SourceIdentity, DbUnavailable>;
  readonly search?: SearchPort;
}

export interface QueryJobRunner {
  readonly run: (
    job: ItemQueryTypedJob,
    read: QueryRead,
  ) => Effect.Effect<
    ItemQueryAnswer,
    never,
    FileSystem.FileSystem | Scope.Scope
  >;
  readonly answer: (
    job: ItemQueryJob,
    read: QueryRead,
  ) => Stream.Stream<QueryAnswerPart, QueryFailed, FileSystem.FileSystem>;
  readonly cancelled: (job: ItemQueryTypedJob) => ItemQueryAnswer;
}

export const DEFAULT_SLICE_SIZE = 500;

export interface HandlersOptions {
  readonly budgetBytes?: number;
  sliceSize?: number;
  citationWindowSize?: number;
  applyLogLevel?: (level: ReadsConfig["logLevel"]) => Effect.Effect<void>;
  queryJobs?: QueryJobRunner;
  snapshotRevision: SnapshotRevision;
  itemSearch: Layer.Layer<ItemSearch, never, Connection>;
  onSnapshotReleased?: (snapshot: SnapshotId) => Effect.Effect<void>;
}

function sliced<I, O>(
  client: ZoteroDatabase,
  slices: Iterable<I[]>,
  query: (client: ZoteroDatabase, slice: I[]) => O,
): Stream.Stream<O, DbUnavailable> {
  return Stream.fromIterable(slices, { chunkSize: 1 }).pipe(
    Stream.mapEffect((slice) => read(client, (c) => query(c, slice))),
  );
}

function attachmentsByIndexedKeys(
  client: ZoteroDatabase,
  indexedKeys: readonly string[],
): Attachment[] {
  const selectors = indexedKeys.map((indexedKey) =>
    resolveIndexedKeyLibrary(client, indexedKey),
  );
  const byLibrary = new Map<number, Map<string, Attachment>>();
  for (const [libraryID, group] of Map.groupBy(
    selectors.filter((selector) => selector !== null),
    (selector) => selector.libraryID,
  )) {
    const keys = group.map((selector) => selector.key);
    byLibrary.set(
      libraryID,
      new Map(
        getAttachmentsByKey(client, libraryID, keys).map((attachment) => [
          attachment.key,
          attachment,
        ]),
      ),
    );
  }
  return selectors.flatMap((selector) => {
    const attachment =
      selector && byLibrary.get(selector.libraryID)?.get(selector.key);
    return attachment ? [attachment] : [];
  });
}

function workLabelSource(
  item: Item,
  fields: {
    readonly title?: string | null;
    readonly shortTitle?: string | null;
    readonly date?: string | null;
  },
): WorkLabelSource {
  return {
    libraryID: item.libraryID,
    creators: item.creators,
    primaryCreatorType: item.primaryCreatorType,
    title: fields.title ?? null,
    shortTitle: fields.shortTitle ?? null,
    date: fields.date ?? null,
  };
}

const noAdapter = (job: { readonly id: string }) =>
  cannotFail(
    "Each host that sends Query Jobs gives the Worker its Item Query adapter",
    new Error(`No Item Query adapter runs the Query Job ${job.id}`),
  );

const noQueryJobs: QueryJobRunner = {
  run: noAdapter,
  answer: (job) => Stream.fromEffect(noAdapter(job)),
  cancelled: (job) => {
    throw new Error(`No Item Query adapter ran the Query Job ${job.id}`);
  },
};

interface Pinned {
  readonly client: ZoteroDatabase;
  readonly scope: Scope.Closeable;
  readonly counters: Ref.Ref<{
    readonly active: number;
    readonly ended: boolean;
  }>;
}

export function handlersLayer(options: HandlersOptions) {
  const budget = options.budgetBytes;
  const sliceSize = Math.max(
    1,
    Math.min(
      options.sliceSize ?? DEFAULT_SLICE_SIZE,
      budget === undefined ? Infinity : Math.floor(budget / 65536),
    ),
  );
  function* slicesOf<I>(inputs: readonly I[]) {
    for (let i = 0; i < inputs.length; i += sliceSize)
      yield inputs.slice(i, i + sliceSize);
  }

  const admitRead = (bytes: number) => {
    if (budget !== undefined && bytes > onlineReadLimits.hydrationBytes)
      throw ReadTooLarge.make({ reason: "request" });
  };

  const idEntries = <L, E>(
    client: ZoteroDatabase,
    itemIDs: readonly number[],
    {
      lookup,
      entry,
      size,
    }: {
      size?: "note-refs" | "child-notes";
      lookup: (client: ZoteroDatabase, ids: readonly number[]) => L;
      entry: (itemID: number, found: L) => E;
    },
  ): Stream.Stream<E[], DbUnavailable | ReadTooLarge> => {
    const pages = Stream.fromIterable(slicesOf(itemIDs), { chunkSize: 1 });
    const hydrate = (ids: number[]) =>
      read(client, (c) => {
        const found = lookup(c, ids);
        return ids.map((id) => entry(id, found));
      });
    if (!size || budget === undefined)
      return pages.pipe(Stream.mapEffect((ids) => hydrate(ids)));
    const bounded = (
      ids: number[],
    ): Stream.Stream<E[], DbUnavailable | ReadTooLarge> =>
      Stream.unwrap(
        Effect.map(
          read(client, (c) => hydrationReadBytes(c, { kind: size, ids })),
          (bytes) => {
            if (bytes <= onlineReadLimits.hydrationBytes)
              return Stream.fromEffect(hydrate(ids));
            if (ids.length === 1)
              return Stream.fail(ReadTooLarge.make({ reason: "record" }));
            const middle = Math.ceil(ids.length / 2);
            return Stream.concat(
              bounded(ids.slice(0, middle)),
              bounded(ids.slice(middle)),
            );
          },
        ),
      );
    return pages.pipe(Stream.flatMap((ids) => bounded(ids)));
  };

  const itemSearchLayer = options.itemSearch;

  const handlers = ZoteroReads.toLayer(
    Effect.gen(function* () {
      const connection = yield* Connection;
      const fs = yield* FileSystem.FileSystem;
      const itemSearch = yield* Effect.flatMap(
        Layer.build(itemSearchLayer),
        (context) => Effect.provideContext(ItemSearch, context),
      );
      const configuring = yield* Semaphore.make(1);
      const configure = (config: ReadsConfig) =>
        itemSearch
          .configure(config)
          .pipe(
            Effect.andThen(connection.configure(config)),
            Effect.andThen(
              Effect.suspend(
                () => options.applyLogLevel?.(config.logLevel) ?? Effect.void,
              ),
            ),
            configuring.withPermits(1),
          );
      const citationLookup = yield* makeCitationLookup(
        connection,
        options.citationWindowSize ?? CITEKEY_WINDOW,
      );
      const pinned = new Map<SnapshotId, Pinned>();
      const queryJobs = yield* FiberMap.make<string>();
      const queryJobRunner = options.queryJobs ?? noQueryJobs;
      const querySlots = yield* Semaphore.make(2);

      const releasePinned = (entry: Pinned) =>
        Ref.modify(entry.counters, (before) => [
          before.ended && before.active === 1,
          { ...before, active: before.active - 1 },
        ]).pipe(
          Effect.flatMap((shouldClose) =>
            shouldClose ? Scope.close(entry.scope, Exit.void) : Effect.void,
          ),
        );

      const borrow = (
        snapshot: SnapshotId | undefined,
      ): Effect.Effect<
        ZoteroDatabase,
        DbUnavailable | SnapshotExpired,
        Scope.Scope
      > => {
        if (snapshot === undefined) return connection.borrow;
        return Effect.acquireRelease(
          Effect.gen(function* () {
            const entry = pinned.get(snapshot);
            if (!entry) return yield* SnapshotExpired.make({ snapshot });
            yield* Ref.update(entry.counters, (before) => ({
              ...before,
              active: before.active + 1,
            }));
            return entry;
          }),
          (entry) => releasePinned(entry),
        ).pipe(Effect.map((entry) => entry.client));
      };

      const runQueryJob = (
        job: ItemQueryTypedJob,
        snapshot: SnapshotId | undefined,
      ) => {
        const { borrowYielding } = connection;
        if (snapshot !== undefined || borrowYielding === undefined)
          return Effect.scoped(
            Effect.flatMap(borrow(snapshot), (client) =>
              Effect.flatMap(queryRead(client), (read) =>
                queryJobRunner.run(job, read),
              ),
            ),
          );
        const once = Effect.scoped(
          Effect.flatMap(borrowYielding, ({ client, revoked }) =>
            Effect.raceFirst(
              Effect.asSome(
                Effect.flatMap(queryRead(client), (read) =>
                  queryJobRunner.run(job, read),
                ),
              ),
              Effect.as(revoked, Option.none()),
            ),
          ),
        );
        return Effect.gen(function* () {
          for (;;) {
            const answer = yield* once;
            if (Option.isSome(answer)) return answer.value;
            yield* Effect.logDebug(
              "Query Job started again after a sync commit",
            ).pipe(Effect.annotateLogs({ job: job.id }));
          }
        });
      };

      const withClient = <A>(
        snapshot: SnapshotId | undefined,
        f: (client: ZoteroDatabase) => A,
      ) =>
        Effect.scoped(
          Effect.flatMap(borrow(snapshot), (client) =>
            Effect.try({
              try: () => {
                const answer = f(client);
                if (
                  budget !== undefined &&
                  payloadMemoryBytes(answer, onlineReadLimits.unaryReplyBytes) >
                    onlineReadLimits.unaryReplyBytes
                )
                  throw ReadTooLarge.make({ reason: "request" });
                return answer;
              },
              catch: (cause) =>
                isReadTooLarge(cause) ? cause : toDbUnavailable(cause),
            }),
          ),
        );

      const withClientStream = <A>(
        snapshot: SnapshotId | undefined,
        f: (
          client: ZoteroDatabase,
        ) => Stream.Stream<A[], DbUnavailable | ReadTooLarge>,
      ) =>
        Stream.unwrap(
          Effect.map(borrow(snapshot), (client) =>
            budget === undefined
              ? f(client)
              : f(client).pipe(
                  Stream.flatMap((rows) => {
                    const pageBytes = onlineReadLimits.streamRowBytes;
                    function* pages() {
                      let start = 0;
                      let bytes = 64;
                      for (const [i, row] of rows.entries()) {
                        const size = 16 + payloadMemoryBytes(row, pageBytes);
                        if (size + 64 > pageBytes) {
                          yield Effect.fail(
                            ReadTooLarge.make({ reason: "record" }),
                          );
                          return;
                        }
                        if (bytes + size > pageBytes) {
                          yield Effect.succeed(rows.slice(start, i));
                          start = i;
                          bytes = 64;
                        }
                        bytes += size;
                      }
                      yield Effect.succeed(
                        start !== 0 ? rows.slice(start) : rows,
                      );
                    }
                    return Stream.fromIterable(pages(), { chunkSize: 1 }).pipe(
                      Stream.mapEffect((page) => page),
                    );
                  }),
                ),
          ),
        );

      const queryRead = (client: ZoteroDatabase) =>
        Effect.gen(function* (): Effect.fn.Return<QueryRead> {
          const revision = connection.libraryRevision;
          const recentRows =
            connection.recentRows !== undefined &&
            (yield* connection.recentRows);
          return {
            client,
            identity: connection.identity(client),
            search: {
              find: itemSearch.find,
              findNext: itemSearch.findNext,
              namedPapers: itemSearch.namedPapers,
              marks: itemSearch.marks,
            },
            budgetBytes: options.budgetBytes,
            ...(revision && {
              libraryRevision: (id: number) => revision(client, id),
            }),
            ...(recentRows && { recentRows }),
          };
        });

      return ZoteroReads.of({
        CancelItemQuery: ({ id }) => FiberMap.remove(queryJobs, id),
        ItemQuery: ({ job, snapshot }) =>
          Effect.gen(function* () {
            const fiber = yield* FiberMap.run(
              queryJobs,
              job.id,
              querySlots.withPermits(1)(
                runQueryJob(job, snapshot).pipe(
                  Effect.provideService(FileSystem.FileSystem, fs),
                ),
              ),
            );
            const exit = yield* Fiber.await(fiber).pipe(
              Effect.onInterrupt(() => Fiber.interrupt(fiber)),
            );
            if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
              return queryJobRunner.cancelled(job);
            return yield* exit;
          }),
        QueryAnswer: ({ job, snapshot }) =>
          Stream.unwrap(
            Effect.gen(function* () {
              yield* querySlots.takeScoped(1);
              const client = yield* borrow(snapshot);
              const queryReadResult = yield* queryRead(client);
              return queryJobRunner.answer(job, queryReadResult);
            }),
          ).pipe(Stream.provideService(FileSystem.FileSystem, fs)),
        CitationLookup: citationLookup.lookup,
        CitedItems: citationLookup.citedItems,
        Libraries: ({ snapshot }) => withClient(snapshot, getLibraries),

        ConnectionReadout: ({ snapshot }) =>
          withClient(snapshot, (client) => ({
            itemCount: getIndexedItemCount(client),
          })),

        ItemHydrationSizes: ({ indexedKeys, snapshot }) =>
          withClient(snapshot, (client) =>
            hydrationPageCosts(client, indexedKeys, budget),
          ),

        ItemsByIndexedKeys: ({ indexedKeys, snapshot }) =>
          withClient(snapshot, (client) =>
            itemsByIndexedKeys(client, indexedKeys, budget),
          ),

        ItemFamily: ({ itemID, snapshot }) =>
          withClient(snapshot, (client) => {
            const item = getItemsByID(client, [itemID])[0];
            if (!item) return { relatedItems: [], childNotes: [] };
            return {
              relatedItems: getItemsByKey(
                client,
                getRelatedKeysByItemID(client, itemID),
                { libraryID: item.libraryID },
              ),
              childNotes: getChildNotesByParentIDs(client, [itemID]),
            };
          }),

        NoteSource: (payload) =>
          withClient(payload.snapshot, (client) => {
            const item = getItemsByID(client, [payload.itemID])[0];
            if (!item) return null;
            return fetchNoteSource(client, item, {
              ...("username" in payload && {
                username: payload.username ?? null,
              }),
            });
          }),

        ItemFacets: ({ items, snapshot }) =>
          withClientStream(snapshot, (client) =>
            sliced(client, slicesOf(items), (c, slice) => {
              const facets = fetchItemFacets(c, slice);
              return slice.map(({ itemID }) => ({
                itemID,
                facets: facets.get(itemID)!,
              }));
            }),
          ),

        AnnotationSources: (payload) =>
          withClient(payload.snapshot, (client) => {
            if (budget !== undefined)
              admitRead(
                hydrationReadBytes(client, {
                  kind: "annotation-keys",
                  libraryID: payload.libraryID,
                  keys: payload.keys,
                }),
              );
            return fetchAnnotationSources(
              client,
              getAnnotationsByKey(client, payload.keys, payload.libraryID),
              { ...("username" in payload && { username: payload.username }) },
            );
          }),

        AnnotationsOfAttachment: ({ attachmentKey, snapshot }) =>
          withClient(snapshot, (client) => {
            const library = resolveIndexedKeyLibrary(client, attachmentKey);
            const attachment = library
              ? getAttachmentByKey(client, library.key, library.libraryID)
              : null;
            if (attachment && budget !== undefined)
              admitRead(
                hydrationReadBytes(client, {
                  kind: "attachment-annotations",
                  ids: [attachment.itemID],
                }),
              );
            return {
              attachment,
              annotations: attachment
                ? getAnnotationsByParent(client, attachment.itemID)
                : [],
              accountUserID: getAccountUserID(client),
            };
          }),

        AnnotationsOfAttachments: ({ attachmentKeys, snapshot }) =>
          withClient(snapshot, (client) => {
            const accountUserID = getAccountUserID(client);
            const attachments = attachmentKeys.map((attachmentKey) => {
              const library = resolveIndexedKeyLibrary(client, attachmentKey);
              const attachment = library
                ? getAttachmentByKey(client, library.key, library.libraryID)
                : null;
              return { attachmentKey, attachment };
            });
            if (budget !== undefined) {
              const unique = new Map<number, number>();
              for (const { attachment } of attachments)
                if (attachment)
                  unique.set(
                    attachment.itemID,
                    (unique.get(attachment.itemID) ?? 0) + 1,
                  );
              let bytes = 0;
              for (const [id, copies] of unique) {
                bytes +=
                  copies *
                  hydrationReadBytes(client, {
                    kind: "attachment-annotations",
                    ids: [id],
                  });
                admitRead(bytes);
              }
            }
            return attachments.map(({ attachmentKey, attachment }) => ({
              attachmentKey,
              attachment,
              annotations: attachment
                ? getAnnotationsByParent(client, attachment.itemID)
                : [],
              accountUserID,
            }));
          }),

        AttachmentsOf: ({ itemIDs, snapshot }) =>
          withClient(snapshot, (client) =>
            getAttachmentsByParents(client, itemIDs),
          ),

        DisplayRefs: ({ itemIDs, snapshot }) =>
          withClientStream(snapshot, (client) =>
            idEntries(client, itemIDs, {
              lookup: getItemDisplayRefsByIDs,
              entry: (itemID, refs) => ({
                itemID,
                ref: refs.get(itemID) ?? null,
              }),
            }),
          ),

        NoteBodies: ({ libraryID, keys, snapshot }) =>
          withClient(snapshot, (client) => {
            if (budget !== undefined)
              admitRead(
                hydrationReadBytes(client, {
                  kind: "note-bodies",
                  libraryID,
                  keys,
                }),
              );
            return getNotesByKey(client, libraryID, keys);
          }),

        WorkLabels: ({ indexedKeys, snapshot }) =>
          withClient(snapshot, (client) => {
            const labels = new Map<string, WorkLabelSource>();
            for (const [indexedKey, item] of itemsByIndexedKeys(
              client,
              indexedKeys,
            )) {
              const fields = item.fields;
              if (isChildItemFields(fields)) continue;
              labels.set(indexedKey, workLabelSource(item, fields));
            }
            return labels;
          }),

        AttachmentPathIndex: ({ snapshot }) =>
          withClientStream(snapshot, (client) =>
            Stream.unfold(0, (afterItemID) =>
              Effect.map(
                read(client, (c) =>
                  getAttachmentPage(c, { afterItemID, limit: sliceSize }),
                ),
                (page) =>
                  page.length === 0
                    ? undefined
                    : ([page, page.at(-1)!.itemID] as const),
              ),
            ),
          ),

        Changes: () => {
          const changes = withChangedItems(connection, connection.changes);
          return itemSearch.changes === undefined
            ? changes
            : Stream.merge(changes, itemSearch.changes, {
                haltStrategy: "left",
              });
        },

        Snapshot: () =>
          Stream.unwrap(
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const scope = yield* Scope.make();
                const client = yield* restore(
                  Scope.provide(connection.borrow, scope),
                ).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
                const id = SnapshotId.make(SecureRandom.uuidV4Unsafe());
                const entry: Pinned = {
                  client,
                  scope,
                  counters: yield* Ref.make({
                    active: 0,
                    ended: false,
                  }),
                };
                pinned.set(id, entry);
                yield* Effect.addFinalizer(() =>
                  Effect.gen(function* () {
                    pinned.delete(id);
                    const shouldClose = yield* Ref.modify(
                      entry.counters,
                      (before) => [
                        before.active === 0,
                        { ...before, ended: true },
                      ],
                    );
                    if (shouldClose) yield* Scope.close(scope, Exit.void);
                    yield* options.onSnapshotReleased?.(id) ?? Effect.void;
                  }),
                );
                return Stream.concat(Stream.make(id), Stream.never);
              }),
            ),
          ),

        Refresh: () => connection.refresh,
        Configure: configure,
        SearchIndexStatus: () => itemSearch.status,

        Ping: () => Effect.void,

        AttachmentFile: ({ attachmentKey, snapshot }) =>
          withClient(snapshot, (client) => {
            const library = resolveIndexedKeyLibrary(client, attachmentKey);
            return library
              ? getAttachmentFile(client, library.libraryID, library.key)
              : null;
          }),

        AttachmentsByKeys: ({ libraryID, keys, snapshot }) =>
          withClient(snapshot, (client) =>
            getAttachmentsByKey(client, libraryID, keys),
          ),

        DatabaseIdentity: ({ snapshot }) =>
          withClient(snapshot, getZoteroDatabaseIdentity),

        SourceIdentity: ({ snapshot }) =>
          Effect.gen(function* () {
            const pending =
              snapshot === undefined && connection.pendingIdentity
                ? yield* connection.pendingIdentity
                : null;
            if (pending) return pending;
            return yield* Effect.scoped(
              Effect.flatMap(borrow(snapshot), (client) =>
                connection.identity(client),
              ),
            );
          }),

        ItemType: ({ indexedKey, snapshot }) =>
          withClient(snapshot, (client) => {
            const selector = resolveIndexedKeyLibrary(client, indexedKey);
            if (!selector) return null;
            const itemType = getItemTypeByKey(
              client,
              selector.libraryID,
              selector.key,
            );
            return itemType === null ? null : { ...selector, itemType };
          }),

        ItemSnapshot: ({ selection, provenance, vaultTargets, snapshot }) =>
          withClient(snapshot, (client) =>
            exportItemSnapshot(client, selection, {
              provenance,
              ...(vaultTargets && { vaultTargets }),
              revision: options.snapshotRevision,
            }),
          ),
        AnnotViewAttachments: ({ libraryID, key, standalone, snapshot }) =>
          withClient(snapshot, (client) => {
            if (!standalone)
              return getAnnotViewAttachments(client, key, libraryID);
            const attachment = getAttachmentByKey(client, key, libraryID);
            return attachment
              ? [
                  {
                    itemID: attachment.itemID,
                    indexedKey: attachment.indexedKey,
                    path: attachment.path,
                    annotCount: getAttachmentAnnotationCount(
                      client,
                      attachment.itemID,
                    ),
                  },
                ]
              : [];
          }),

        ReaderTargetKeys: ({ attachmentID, selected, snapshot }) =>
          withClient(snapshot, (client) => {
            const attachment = getAttachmentByItemId(client, attachmentID);
            if (!attachment) return null;
            return {
              attachmentKey: attachment.indexedKey,
              itemKey:
                attachment.parentItemID !== 0
                  ? (getItemRefByID(client, attachment.parentItemID)
                      ?.indexedKey ?? null)
                  : null,
              selected: getAnnotationsByParent(client, attachment.itemID)
                .filter((annotation) => selected.includes(annotation.itemID))
                .map((annotation) => annotation.indexedKey),
            };
          }),

        AttachmentsAt: ({ itemID, snapshot }) =>
          withClient(snapshot, (client) => {
            const attachment = getAttachmentByItemId(client, itemID);
            return attachment
              ? [attachment]
              : getAttachmentsByParents(client, [itemID]);
          }),

        AttachmentSources: (payload) =>
          withClient(payload.snapshot, (client) => {
            const attachments = attachmentsByIndexedKeys(
              client,
              payload.attachmentKeys,
            );
            return fetchAttachmentSources(client, attachments, {
              ...("username" in payload && { username: payload.username }),
            });
          }),

        ScopeItemIDs: ({ kind, libraryID, collectionKey, snapshot }) =>
          Effect.scoped(
            Effect.gen(function* () {
              const client = yield* borrow(snapshot);
              if (collectionKey === undefined) {
                return kind === "literature-items"
                  ? yield* readIndexedItemIDs(client, libraryID)
                  : yield* read(client, (c) =>
                      getNoteItemIDsByLibrary(c, libraryID),
                    );
              }
              return yield* read(client, (c) => {
                const collection = { libraryID, collectionKey };
                if (getCollectionIDByKey(c, collection) === undefined)
                  return null;
                return COLLECTION_SCOPE_QUERIES[kind](c, collection);
              });
            }),
          ),

        NoteRefs: ({ itemIDs, snapshot }) =>
          withClientStream(snapshot, (client) =>
            idEntries(client, itemIDs, {
              size: "note-refs",
              lookup: getNoteRefsByItemIDs,
              entry: (itemID, refs) => {
                const ref = refs.get(itemID);
                return {
                  itemID,
                  note: ref && !ref.trashed ? ref.note : null,
                  trashed: ref?.trashed ?? false,
                };
              },
            }),
          ),

        ChildNoteRefs: ({ itemIDs, snapshot }) =>
          withClientStream(snapshot, (client) =>
            idEntries(client, itemIDs, {
              size: "child-notes",
              lookup: (c, ids) => ({
                refs: getItemDisplayRefsByIDs(c, ids),
                notes: Map.groupBy(
                  getChildNotesByParentIDs(c, ids),
                  (note) => note.parentItemID,
                ),
              }),
              entry: (itemID, { refs, notes }) => ({
                itemID,
                ref: refs.get(itemID) ?? null,
                notes: notes.get(itemID) ?? [],
              }),
            }),
          ),

        TagNames: ({ libraryID, snapshot }) =>
          withClient(snapshot, (client) =>
            libraryID === undefined
              ? getAllTagNames(client)
              : getLibraryTagNames(client, libraryID),
          ),

        CollectionPaths: ({ libraryIDs, snapshot }) =>
          withClient(snapshot, (client) =>
            listCollectionChoices(
              client,
              libraryIDs.map((libraryID) => ({ libraryID })),
            ).map(({ path }) => path),
          ),

        SearchItems: (request) => itemSearch.search(request),
        SearchUnits: (request) => itemSearch.searchUnits(request),
      });
    }),
  );
  return handlers;
}
