import type { AnnotationLock } from "#core/annotation-repository/lock.ts";
import type {
  AnnotationList,
  WriteReadError,
} from "#obsidian/annotation-repository/core/model.ts";
import type { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import type { Scope } from "effect";
import { Effect, FiberSet, PubSub, Stream, SubscriptionRef } from "effect";

import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import type { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type {
  LocalAnnotations,
  LocalApiSource,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { Row, RowSource, SourceRows } from "./lists.ts";
import { rowsIn } from "./replica-rows.ts";
import { itemCopy } from "./units.ts";

import {
  databaseRows,
  databaseRowsResolver,
} from "#obsidian/annotation-repository/core/bridge.ts";
import {
  databaseAnnotationSource,
  fromLocalApi,
  LocalApiReadFailed,
} from "#obsidian/annotation-repository/core/model.ts";
import { excerptFingerprint } from "#obsidian/excerpt-image/contract.ts";
import { savedFingerprints } from "#obsidian/excerpt-image/saved-fingerprint.ts";

export interface LocalRows extends RowSource {
  readonly databaseServerID: SubscriptionRef.SubscriptionRef<string | null>;
}

interface LocalSourceRows extends SourceRows {
  readonly target: string | null;
}

export const localRows = Effect.gen(function* (): Effect.fn.Return<
  LocalRows,
  never,
  ZoteroReads | ZoteroLocalApi | ExcerptImageService | ZoteroPref | Scope.Scope
> {
  const reads = yield* ZoteroReads;
  const api = yield* ZoteroLocalApi;
  const fibers = yield* FiberSet.make();
  const databaseServerID = yield* SubscriptionRef.make<string | null>(null);
  const persistedExcerpt = yield* savedFingerprints;
  const pictures =
    yield* PubSub.unbounded<
      Stream.Success<RowSource["excerptPixelsChanged"]>
    >();
  const partition = {
    databaseGeneration: 0,
    databaseRows: databaseRowsResolver(reads, fibers),
  };

  const readRows = Effect.fnUntraced(function* (
    attachmentKey: string,
    running: LocalApiSource | null,
  ): Effect.fn.Return<LocalSourceRows, WriteReadError> {
    const { found, libraries, database } = yield* databaseRows(
      partition,
      attachmentKey,
    );
    const source = yield* databaseAnnotationSource(
      attachmentKey,
      libraries,
      database,
    );
    const rows: LocalSourceRows = {
      source,
      contentType: found.attachment?.contentType ?? "",
      target: database.serverID,
      libraryVersion: source.libraryRevision ?? 0,
      byKey: rowsIn(attachmentKey, found, ({ version }) => version),
    };
    if (running === null || running.serverID !== database.serverID) return rows;
    const listed = yield* api.readAnnotations(attachmentKey);
    if ("failure" in listed)
      return yield* LocalApiReadFailed.make({ failure: listed.failure });
    return {
      ...rows,
      source: running,
      libraryVersion: listed.value.libraryVersion,
      byKey: rowsOfApi(
        listed.value,
        (key) => rows.byKey.get(key)?.record.lock ?? null,
      ),
    };
  });

  const rowsOf = Effect.fnUntraced(function* (
    attachmentKey: string,
  ): Effect.fn.Return<LocalSourceRows, WriteReadError> {
    const generation = partition.databaseGeneration;
    const running = yield* api.demandSource;
    const read = yield* Effect.result(readRows(attachmentKey, running));
    const isOvertaken =
      generation !== partition.databaseGeneration ||
      (yield* api.demandSource)?.serverID !== running?.serverID;
    if (isOvertaken) return yield* rowsOf(attachmentKey);
    const rows = yield* Effect.fromResult(read);
    yield* SubscriptionRef.set(databaseServerID, rows.target);
    return rows;
  });

  const refreshDatabase = Effect.gen(function* () {
    const running = yield* api.demandSource;
    if (
      running &&
      running.serverID === (yield* SubscriptionRef.get(databaseServerID))
    )
      return;
    yield* reads.refresh.pipe(
      Effect.catch((error) =>
        Effect.logDebug("The Zotero database refresh failed").pipe(
          Effect.annotateLogs({ error }),
        ),
      ),
    );
  });

  return {
    rowsOf,
    isBehind: (present, last) =>
      present.source.kind === "zotero-db" &&
      present.target === last.target &&
      present.libraryVersion < last.libraryVersion,
    databaseServerID,
    tellPictures: Effect.fnUntraced(function* (last, present) {
      const moved = yield* movedPixels(
        persistedExcerpt,
        last && listOf(last),
        listOf(present),
      );
      const { source } = present;
      yield* PubSub.publishAll(
        pictures,
        moved.map((record) => ({ record, source })),
      );
    }),
    beforeRefresh: Effect.andThen(api.probe, refreshDatabase),
    changes: Stream.merge(
      Stream.tap(changed(reads), () =>
        Effect.sync(() => {
          partition.databaseGeneration += 1;
        }),
      ),
      Stream.tap(
        api.changes,
        Effect.fnUntraced(function* () {
          // The database can be behind the last save of Zotero.
          if (!(yield* api.demandSource)) yield* refreshDatabase;
        }),
      ),
    ),
    excerptPixelsChanged: Stream.fromPubSub(pictures),
  };
});

const listOf = ({ source, byKey }: SourceRows): AnnotationList => ({
  source,
  annotations: [...byKey.values()].map(({ record }) => record),
});

const rowsOfApi = (
  { annotations, items }: LocalAnnotations,
  lockOf: (key: string) => AnnotationLock | null,
): ReadonlyMap<string, Row> =>
  new Map(
    annotations.map((annotation) => {
      const { key } = annotation;
      const record = { ...fromLocalApi(annotation), lock: lockOf(key) };
      return [key, { record, copy: itemCopy(items.get(key)!) }];
    }),
  );

type PersistedExcerpt = Effect.Success<typeof savedFingerprints>;

const movedPixels = Effect.fnUntraced(function* (
  persistedExcerpt: PersistedExcerpt,
  superseded: AnnotationList | undefined,
  candidate: AnnotationList,
) {
  const stood = superseded
    ? fingerprintMap(superseded)
    : yield* persistedFingerprints(persistedExcerpt, candidate);
  return candidate.annotations.filter((record) => {
    const fingerprint = stood.get(record.key);
    return (
      fingerprint !== undefined && fingerprint !== excerptFingerprint(record)
    );
  });
});

const persistedFingerprints = Effect.fnUntraced(function* (
  persistedExcerpt: PersistedExcerpt,
  candidate: AnnotationList,
): Effect.fn.Return<ReadonlyMap<string, string>> {
  const stood = yield* Effect.forEach(
    candidate.annotations,
    (record) =>
      persistedExcerpt(record, candidate.source).pipe(
        recover(
          (cause) =>
            Effect.logDebug(
              "A persisted excerpt could not be read",
              cause,
            ).pipe(Effect.annotateLogs({ annotationKey: record.key })),
          Effect.succeed(null),
        ),
        Effect.map((fingerprint) => [record.key, fingerprint] as const),
      ),
    { concurrency: "unbounded" },
  );
  return new Map(
    stood.filter(
      (entry): entry is readonly [string, string] => entry[1] !== null,
    ),
  );
});

function fingerprintMap(list: AnnotationList): ReadonlyMap<string, string> {
  return new Map(
    list.annotations.map((record) => [record.key, excerptFingerprint(record)]),
  );
}
