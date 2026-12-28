import type { SenderState } from "#core/unsent-annotation/delivery.ts";
import type {
  Beside,
  ServerCopy,
  Target,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import type {
  AnnotationList,
  AnnotationRecord,
  AnnotationRepositoryEvent,
  AnnotationSource,
  DatabaseAnnotationSource,
  DatabaseAnswer,
  WriteReadError,
} from "#obsidian/annotation-repository/core/model.ts";
import type { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import type { Stream } from "effect";
import { Effect, FiberSet } from "effect";

import type { Annotation, Attachment } from "@zotlit/db";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { UnsentSender } from "./sender.ts";
import { drawnRecord, rowUnits } from "./units.ts";
import type { UnsentAnnotations } from "./unsent-annotations.ts";

import { isTurnedDown, wordOf } from "#core/unsent-annotation/delivery.ts";
import { asksAboutDelete, shownFields } from "#core/unsent-annotation/model.ts";
import {
  databaseRows,
  databaseRowsResolver,
} from "#obsidian/annotation-repository/core/bridge.ts";
import {
  databaseAnnotationSource,
  toRecord,
} from "#obsidian/annotation-repository/core/model.ts";

export interface Row {
  readonly record: AnnotationRecord;
  readonly copy: ServerCopy;
}

/** The annotations of one PDF as Zotero has them. */
export interface SourceRows {
  readonly source: AnnotationSource;
  readonly contentType: string;
  readonly target: Target | null;
  /** The version of the library that the rows cover. */
  readonly libraryVersion: number;
  readonly byKey: ReadonlyMap<string, Row>;
}

export interface RowSource {
  rowsOf(attachmentKey: string): Effect.Effect<SourceRows, WriteReadError>;
  /** The rows of each PDF can be different now. */
  readonly changes: Stream.Stream<void>;
  readonly excerptPixelsChanged: AnnotationRepository["Service"]["excerptPixelsChanged"];
}

export interface Rows {
  readonly source: DatabaseAnnotationSource;
  readonly contentType: string;
  readonly userID: number | null;
  readonly libraryVersion: number;
  readonly byKey: ReadonlyMap<string, Row>;
  readonly removedButEdited: readonly string[];
}

interface Drawn {
  readonly rows: Rows;
  readonly records: readonly UnsentAnnotation[];
  readonly turnedDownDeletes: string;
  readonly list: AnnotationList;
  readonly byKey: ReadonlyMap<string, AnnotationRecord>;
}

export interface Found {
  readonly attachmentKey: string;
  readonly rows: Rows & { readonly userID: number };
  readonly row: Row | null;
  readonly shown: AnnotationRecord | null;
  /** What the user sees beside the record now, before a gesture changes it. */
  beside(record: UnsentAnnotation): Beside;
}

const besideIn =
  (sender: SenderState, row: Row | null) =>
  (record: UnsentAnnotation): Beside => ({
    row: row?.copy ?? null,
    turnedDown: isTurnedDown(record, wordOf(sender, record)),
  });

export const makeLists = Effect.fnUntraced(function* (deps: {
  readonly reads: ZoteroReads["Service"];
  readonly unsent: UnsentAnnotations["Service"];
  readonly sender: UnsentSender["Service"];
  readonly publish: (event: AnnotationRepositoryEvent) => void;
  readonly isEdited: (annotationKey: string) => boolean;
  readonly usedWithNoHold: (attachmentKey: string) => boolean;
}) {
  const { reads, unsent, sender, publish } = deps;
  const fibers = yield* FiberSet.make();
  const partition = {
    databaseGeneration: 0,
    databaseRows: databaseRowsResolver(reads, fibers),
  };
  const loaded = new Map<string, Rows>();
  const drawn = new Map<string, Drawn>();
  const holds = new Map<string, number>();
  let account: number | null = null;

  const kept = (attachmentKey: string) =>
    holds.has(attachmentKey) || deps.usedWithNoHold(attachmentKey);
  const drop = (attachmentKey: string) => {
    loaded.delete(attachmentKey);
    drawn.delete(attachmentKey);
  };

  const load = Effect.fnUntraced(function* (attachmentKey: string) {
    let answer: DatabaseAnswer;
    let generation: number;
    do {
      generation = partition.databaseGeneration;
      answer = yield* databaseRows(partition, attachmentKey);
    } while (generation !== partition.databaseGeneration);
    const { found, libraries, database } = answer;
    const source = yield* databaseAnnotationSource(
      attachmentKey,
      libraries,
      database,
    );
    const present = rowsOf(attachmentKey, found);
    const removed = [...(loaded.get(attachmentKey)?.byKey ?? [])].filter(
      ([key]) => !present.has(key) && deps.isEdited(key),
    );
    const rows: Rows = {
      source,
      contentType: found.attachment?.contentType ?? "",
      userID: found.accountUserID,
      libraryVersion:
        libraries.find(({ libraryID }) => libraryID === source.libraryID)
          ?.version ?? 0,
      byKey: new Map([...present, ...removed]),
      removedButEdited: removed.map(([key]) => key),
    };
    account = rows.userID ?? account;
    if (kept(attachmentKey)) loaded.set(attachmentKey, rows);
    if (rows.userID !== null)
      yield* unsent.retire(rows.userID, attachmentKey, rows.libraryVersion);
    return rows;
  });

  const draw = Effect.fnUntraced(function* (attachmentKey: string, rows: Rows) {
    const records = yield* unsent.records;
    const state = yield* sender.state;
    const turnedDownDeletes = records
      .filter(
        (record) =>
          record.attachmentKey === attachmentKey &&
          record.wish.kind === "delete" &&
          isTurnedDown(record, wordOf(state, record)),
      )
      .map(({ key }) => key)
      .join();
    const cached = drawn.get(attachmentKey);
    if (
      cached?.rows === rows &&
      cached.records === records &&
      cached.turnedDownDeletes === turnedDownDeletes
    )
      return cached;
    const over = drawnOver(attachmentKey, { rows, records, state });
    const next: Drawn = { rows, records, turnedDownDeletes, ...over };
    if (loaded.get(attachmentKey) === rows) drawn.set(attachmentKey, next);
    return next;
  });

  const read = Effect.fnUntraced(function* (attachmentKey: string) {
    yield* Effect.ignore(unsent.loaded);
    const rows = loaded.get(attachmentKey) ?? (yield* load(attachmentKey));
    return (yield* draw(attachmentKey, rows)).list;
  });

  const peek = Effect.fnUntraced(function* (
    attachmentKey: string,
  ): Effect.fn.Return<Held<AnnotationList> | null> {
    const rows = loaded.get(attachmentKey);
    if (!rows) return null;
    const { list } = yield* draw(attachmentKey, rows);
    return { value: list, status: "fresh", settled: Promise.resolve(list) };
  });

  const refresh = (attachmentKey: string) =>
    load(attachmentKey).pipe(
      Effect.flatMap((rows) => draw(attachmentKey, rows)),
      Effect.map(({ list }): AnnotationList | null => list),
      recover(
        (cause) =>
          Effect.logDebug("An attachment was not read again", cause).pipe(
            Effect.annotateLogs({ attachmentKey }),
          ),
        Effect.map(peek(attachmentKey), (held) => held?.value ?? null),
      ),
      Effect.tap(() =>
        Effect.sync(() =>
          publish({ _tag: "annotations-changed", attachmentKey }),
        ),
      ),
    );

  const find = Effect.fnUntraced(function* (
    annotationKey: string,
  ): Effect.fn.Return<Found | null> {
    for (const [attachmentKey, rows] of loaded) {
      const { userID } = rows;
      if (userID === null) continue;
      const row = rows.byKey.get(annotationKey) ?? null;
      const { byKey } = yield* draw(attachmentKey, rows);
      const shown = byKey.get(annotationKey) ?? null;
      const record = yield* unsent.find(userID, annotationKey);
      const state = yield* sender.state;
      if (row || shown || record?.attachmentKey === attachmentKey)
        return {
          attachmentKey,
          rows: { ...rows, userID },
          row,
          shown,
          beside: besideIn(state, row),
        };
    }
    return null;
  });

  const letGo = (attachmentKey: string) =>
    Effect.sync(() => {
      if (!kept(attachmentKey)) drop(attachmentKey);
    });

  const letRowGo = (annotationKey: string) => {
    for (const [attachmentKey, rows] of loaded) {
      if (!rows.removedButEdited.includes(annotationKey)) continue;
      const byKey = new Map(rows.byKey);
      byKey.delete(annotationKey);
      const removedButEdited = rows.removedButEdited.filter(
        (key) => key !== annotationKey,
      );
      loaded.set(attachmentKey, { ...rows, byKey, removedButEdited });
      publish({ _tag: "annotations-changed", attachmentKey });
      publish({ _tag: "annotation-changed", annotationKey });
    }
  };

  return {
    read,
    refresh,
    letRowGo,
    peek,
    find,
    letGo,
    rowsOf: (attachmentKey: string) =>
      Effect.gen(function* () {
        yield* Effect.ignore(unsent.loaded);
        return loaded.get(attachmentKey) ?? (yield* load(attachmentKey));
      }),
    account: () => account,
    hold: (attachmentKeys: Iterable<string>) =>
      Effect.sync((): Disposable => {
        const held = [...new Set(attachmentKeys)];
        for (const key of held) holds.set(key, (holds.get(key) ?? 0) + 1);
        const releases = new DisposableStack();
        releases.defer(() => {
          for (const key of held) {
            const left = (holds.get(key) ?? 1) - 1;
            if (left > 0) holds.set(key, left);
            else holds.delete(key);
            if (!kept(key)) drop(key);
          }
        });
        return releases;
      }),
    replicaChanged: Effect.gen(function* () {
      partition.databaseGeneration += 1;
      for (const attachmentKey of loaded.keys()) {
        if (kept(attachmentKey))
          yield* FiberSet.run(fibers, refresh(attachmentKey));
        else drop(attachmentKey);
      }
    }),
  };
});

function rowsOf(
  attachmentKey: string,
  {
    attachment,
    annotations,
    accountUserID: userID,
  }: {
    readonly attachment: Attachment | null;
    readonly annotations: readonly Annotation[];
    readonly accountUserID: number | null;
  },
): ReadonlyMap<string, Row> {
  const contentType = attachment?.contentType ?? "";
  return new Map(
    annotations.map((annotation) => {
      const record = toRecord(annotation, {
        attachmentKey,
        contentType,
        userID,
      });
      return [
        record.key,
        {
          record,
          copy: {
            version: annotation.syncedVersion,
            fields: rowUnits(annotation, record),
            trashed: false,
          },
        },
      ];
    }),
  );
}

export const ownRecord = ({
  key,
  type,
  attachmentKey,
}: Pick<
  UnsentAnnotation,
  "key" | "type" | "attachmentKey"
>): AnnotationRecord => ({
  key,
  type,
  parentKey: attachmentKey,
  color: null,
  comment: null,
  text: null,
  pageLabel: null,
  sortIndex: "",
  tags: [],
  position: { kind: "unknown", raw: {} },
  version: null,
  lock: null,
  templateMetadata: {
    dateAdded: null,
    dateModified: null,
    authorName: null,
    isExternal: false,
  },
});

function drawnOver(
  attachmentKey: string,
  {
    rows,
    records,
    state,
  }: Pick<Drawn, "rows" | "records"> & { readonly state: SenderState },
): Pick<Drawn, "list" | "byKey"> {
  const { source, contentType, userID } = rows;
  const byKey = new Map(
    [...rows.byKey].map(([key, { record }]) => [key, record]),
  );
  const over = records.filter(
    (record) =>
      record.attachmentKey === attachmentKey && record.target === userID,
  );
  for (const record of over) {
    const row = rows.byKey.get(record.key) ?? null;
    const fields = shownFields(record, besideIn(state, row)(record));
    const base = row?.record ?? ownRecord(record);
    if (!fields) {
      byKey.delete(record.key);
      continue;
    }
    const drawn = drawnRecord(base, fields, contentType);
    byKey.set(
      record.key,
      asksAboutDelete(record)
        ? { ...drawn, lock: { reason: "delete-question" } }
        : drawn,
    );
  }
  const annotations = [...byKey.values()];
  if (over.length > 0 || rows.removedButEdited.length > 0)
    annotations.sort((a, b) =>
      a.sortIndex < b.sortIndex ? -1 : a.sortIndex > b.sortIndex ? 1 : 0,
    );
  return { list: { source, annotations }, byKey };
}
