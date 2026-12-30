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
  WriteReadError,
} from "#obsidian/annotation-repository/core/model.ts";
import type { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import type { Stream } from "effect";
import { Effect, Fiber, FiberMap, FiberSet, Option } from "effect";

import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";

import type { UnsentSender } from "./sender.ts";
import { drawnRecord } from "./units.ts";
import type { UnsentAnnotations } from "./unsent-annotations.ts";

import { questionUpdatedByRow } from "#core/unsent-annotation/answers.ts";
import { isTurnedDown, wordOf } from "#core/unsent-annotation/delivery.ts";
import { asksAboutDelete, shownFields } from "#core/unsent-annotation/model.ts";

export interface Row {
  readonly record: AnnotationRecord;
  readonly copy: ServerCopy;
}

export interface SourceRows {
  readonly source: AnnotationSource;
  readonly contentType: string;
  readonly target: Target | null;
  readonly libraryVersion: number;
  readonly byKey: ReadonlyMap<string, Row>;
}

export interface RowSource {
  rowsOf(attachmentKey: string): Effect.Effect<SourceRows, WriteReadError>;
  isBehind(present: SourceRows, last: SourceRows): boolean;
  tellPictures(
    last: SourceRows | undefined,
    present: SourceRows,
  ): Effect.Effect<void>;
  readonly beforeRefresh: Effect.Effect<void>;
  readonly changes: Stream.Stream<void>;
  readonly excerptPixelsChanged: AnnotationRepository["Service"]["excerptPixelsChanged"];
}

export interface Rows extends SourceRows {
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
  readonly rows: Rows & { readonly target: Target };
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
  readonly source: RowSource;
  readonly unsent: UnsentAnnotations["Service"];
  readonly sender: UnsentSender["Service"];
  readonly publish: (event: AnnotationRepositoryEvent) => void;
  readonly isEdited: (annotationKey: string) => boolean;
  readonly targetChanged: () => void;
  readonly usedWithNoHold: (attachmentKey: string) => boolean;
}) {
  const { source, unsent, sender, publish } = deps;
  const fibers = yield* FiberSet.make();
  const refreshes = yield* FiberMap.make<
    string,
    AnnotationList | null,
    never
  >();
  const loaded = new Map<string, Rows>();
  const drawn = new Map<string, Drawn>();
  const holds = new Map<string, number>();
  let lastTarget: Target | null = null;

  const kept = (attachmentKey: string) =>
    holds.has(attachmentKey) || deps.usedWithNoHold(attachmentKey);
  const drop = (attachmentKey: string) => {
    loaded.delete(attachmentKey);
    drawn.delete(attachmentKey);
  };

  const withEditedRows = (
    present: SourceRows,
    last: Rows | undefined,
  ): Rows => {
    const removed = [...(last?.byKey ?? [])].filter(
      ([key]) => !present.byKey.has(key) && deps.isEdited(key),
    );
    return {
      ...present,
      byKey: new Map([...present.byKey, ...removed]),
      removedButEdited: removed.map(([key]) => key),
    };
  };

  const updateQuestions = Effect.fnUntraced(
    function* (target: Target, { byKey, libraryVersion }: Rows) {
      for (const record of yield* unsent.records) {
        const row = byKey.get(record.key)?.copy;
        if (record.target !== target || !row) continue;
        yield* unsent.change(
          { target, key: record.key, replicaVersion: libraryVersion },
          (held) => held && questionUpdatedByRow(held, row),
        );
      }
    },
    Effect.catch((error) =>
      Effect.logWarning("A question keeps the former values of Zotero", error),
    ),
  );

  const load = Effect.fnUntraced(function* (attachmentKey: string) {
    const present = yield* source.rowsOf(attachmentKey);
    const last = loaded.get(attachmentKey);
    const rows =
      last && source.isBehind(present, last)
        ? { ...last, source: present.source }
        : withEditedRows(present, last);
    if (kept(attachmentKey)) loaded.set(attachmentKey, rows);
    yield* source.tellPictures(last, rows);
    if (rows.target !== null && rows.target !== lastTarget) {
      lastTarget = rows.target;
      deps.targetChanged();
    }
    if (rows.target !== null) {
      yield* updateQuestions(rows.target, rows);
      yield* unsent.retire(rows.target, attachmentKey, rows.libraryVersion);
    }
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
    const { formerKeys } = unsent;
    const over = drawnOver(attachmentKey, { rows, records, state, formerKeys });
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

  const readAgain = (attachmentKey: string) =>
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

  const refresh = Effect.fnUntraced(function* (attachmentKey: string) {
    const running = FiberMap.getUnsafe(refreshes, attachmentKey);
    const refreshing = Option.isSome(running)
      ? running.value
      : yield* FiberMap.run(
          refreshes,
          attachmentKey,
          Effect.andThen(source.beforeRefresh, readAgain(attachmentKey)),
        );
    return yield* Fiber.join(refreshing);
  });

  const find = Effect.fnUntraced(function* (
    annotationKey: string,
  ): Effect.fn.Return<Found | null> {
    for (const [attachmentKey, rows] of loaded) {
      const { target } = rows;
      if (target === null) continue;
      const row = rows.byKey.get(annotationKey) ?? null;
      const { byKey } = yield* draw(attachmentKey, rows);
      const shown = byKey.get(annotationKey) ?? null;
      const record = yield* unsent.find(target, annotationKey);
      const state = yield* sender.state;
      if (row || shown || record?.attachmentKey === attachmentKey)
        return {
          attachmentKey,
          rows: { ...rows, target },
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
    target: () => lastTarget,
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
            if (kept(key)) continue;
            drop(key);
            publish({ _tag: "annotations-changed", attachmentKey: key });
          }
        });
        return releases;
      }),
    sourceChanged: Effect.gen(function* () {
      for (const attachmentKey of loaded.keys()) {
        if (kept(attachmentKey))
          yield* FiberSet.run(fibers, readAgain(attachmentKey));
        else drop(attachmentKey);
      }
    }),
  };
});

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

export const byReadingOrder = (
  a: Pick<AnnotationRecord, "sortIndex">,
  b: Pick<AnnotationRecord, "sortIndex">,
): number =>
  a.sortIndex < b.sortIndex ? -1 : a.sortIndex > b.sortIndex ? 1 : 0;

function drawnOver(
  attachmentKey: string,
  {
    rows,
    records,
    state,
    formerKeys,
  }: Pick<Drawn, "rows" | "records"> &
    Pick<UnsentAnnotations["Service"], "formerKeys"> & {
      readonly state: SenderState;
    },
): Pick<Drawn, "list" | "byKey"> {
  const { source, contentType, target } = rows;
  const byKey = new Map(
    [...rows.byKey].map(([key, { record }]) => [key, record]),
  );
  const over = records.filter(
    (record) =>
      record.attachmentKey === attachmentKey && record.target === target,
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
  for (const [key, former] of formerKeys) {
    const record = byKey.get(key);
    if (record) byKey.set(key, { ...record, formerKeys: former });
  }
  const annotations = [...byKey.values()];
  if (over.length > 0 || rows.removedButEdited.length > 0)
    annotations.sort(byReadingOrder);
  return { list: { source, annotations }, byKey };
}
