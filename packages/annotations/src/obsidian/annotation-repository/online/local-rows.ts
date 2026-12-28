import type { AnnotationLock } from "#core/annotation-repository/lock.ts";
import type { WriteReadError } from "#obsidian/annotation-repository/core/model.ts";
import type { Scope } from "effect";
import { Effect, FiberSet, Stream, SubscriptionRef } from "effect";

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

export interface LocalRows extends RowSource {
  readonly databaseServerID: SubscriptionRef.SubscriptionRef<string | null>;
}

interface LocalSourceRows extends SourceRows {
  readonly target: string | null;
}

export const localRows = Effect.gen(function* (): Effect.fn.Return<
  LocalRows,
  never,
  ZoteroReads | ZoteroLocalApi | Scope.Scope
> {
  const reads = yield* ZoteroReads;
  const api = yield* ZoteroLocalApi;
  const fibers = yield* FiberSet.make();
  const databaseServerID = yield* SubscriptionRef.make<string | null>(null);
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

  return {
    rowsOf,
    databaseServerID,
    beforeRefresh: Effect.gen(function* () {
      yield* api.probe;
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
    }),
    changes: Stream.merge(
      Stream.tap(changed(reads), () =>
        Effect.sync(() => {
          partition.databaseGeneration += 1;
        }),
      ),
      api.changes,
    ),
    excerptPixelsChanged: Stream.never,
  };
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
