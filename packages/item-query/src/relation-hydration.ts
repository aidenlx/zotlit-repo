import { Effect } from "effect";

import {
  readItemAttachments,
  readItemNotes,
  readItemAnnotations,
  readAttachmentAnnotations,
  HYDRATE_CHUNK_SIZE,
  SCAN_PAGE_SIZE,
  topLevelIDOfAnnotation,
  topLevelIDOfAttachment,
} from "@zotlit/db/item-query";
import type {
  AttachmentScanRow,
  AnnotationScanRow,
  ItemQueryDatabase,
  ItemQueryReaderError,
  NoteScanRow,
  ScanRow,
} from "@zotlit/db/item-query";

import type { Loader } from "./record-loader.ts";
import type { TargetLibrary } from "./request.ts";

export interface RelationChunk {
  readonly values: WeakMap<object, Map<number, readonly unknown[]>>;
  readonly attachments: Map<number, readonly AttachmentScanRow[]>;
  readonly itemAnnotations: Map<number, readonly AnnotationScanRow[]>;
  readonly attachmentAnnotations: Map<number, readonly AnnotationScanRow[]>;
  readonly notes: Map<number, readonly NoteScanRow[]>;
}

export const relationChunk = (): RelationChunk => ({
  values: new WeakMap(),
  attachments: new Map(),
  itemAnnotations: new Map(),
  attachmentAnnotations: new Map(),
  notes: new Map(),
});

const readCached = Effect.fnUntraced(function* <Row>(
  cache: Map<number, readonly Row[]>,
  {
    ids,
    read,
    parentID,
  }: {
    readonly ids: readonly number[];
    readonly read: (
      ids: readonly number[],
      after?: Row,
    ) => Effect.Effect<readonly Row[], ItemQueryReaderError, ItemQueryDatabase>;
    readonly parentID: (row: Row) => number;
  },
) {
  let missing = [...new Set(ids)]
    .filter((id) => !cache.has(id))
    .sort((a, b) => a - b);
  if (missing.length > 0) {
    const groups = new Map<number, Row[]>(missing.map((id) => [id, []]));
    let after: Row | undefined;
    for (;;) {
      const page = yield* read(missing, after);
      for (const row of page) groups.get(parentID(row))!.push(row);
      if (page.length < SCAN_PAGE_SIZE) break;
      after = page.at(-1)!;
      missing = missing.slice(missing.indexOf(parentID(after)));
    }
    for (const [id, list] of groups) cache.set(id, list);
  }
  return ids.flatMap((id) => cache.get(id) ?? []);
});

export const relatedAttachments = (
  chunk: RelationChunk,
  ids: readonly number[],
) =>
  readCached(chunk.attachments, {
    ids,
    read: readItemAttachments,
    parentID: topLevelIDOfAttachment,
  });
export const relatedItemAnnotations = (
  chunk: RelationChunk,
  ids: readonly number[],
) =>
  readCached(chunk.itemAnnotations, {
    ids,
    read: readItemAnnotations,
    parentID: topLevelIDOfAnnotation,
  });
export const relatedAttachmentAnnotations = (
  chunk: RelationChunk,
  ids: readonly number[],
) =>
  readCached(chunk.attachmentAnnotations, {
    ids,
    read: readAttachmentAnnotations,
    parentID: (row) => row.attachmentID,
  });

export const relatedItemNotes = (
  chunk: RelationChunk,
  ids: readonly number[],
) =>
  readCached(chunk.notes, {
    ids,
    read: readItemNotes,
    parentID: (row) => row.parent.itemID,
  });

export const loadRelation = Effect.fnUntraced(function* <
  Row extends ScanRow & { libraryID: number },
  Value,
>(
  loader: Loader<Row, Value>,
  rows: readonly Row[],
  {
    libraries,
    parentID,
    relations,
  }: {
    readonly relations: RelationChunk;
    readonly libraries: readonly TargetLibrary[];
    readonly parentID: (row: Row) => number;
  },
) {
  const byLibrary = new Map(
    libraries.map((library) => [library.libraryID, library]),
  );
  let cached = relations.values.get(loader) as
    | Map<number, readonly Value[]>
    | undefined;
  if (!cached) {
    cached = new Map();
    relations.values.set(loader, cached);
  }
  const missing = rows.filter((row) => !cached.has(parentID(row)));
  const loaded = new Map<number, Value[]>();
  for (let start = 0; start < missing.length; start += HYDRATE_CHUNK_SIZE) {
    const chunk = missing.slice(start, start + HYDRATE_CHUNK_SIZE);
    const values = yield* loader.load(
      chunk,
      (index) => byLibrary.get(chunk[index]!.libraryID)!,
      relations,
    );
    for (const [index, value] of values.entries()) {
      const id = parentID(chunk[index]!);
      const list = loaded.get(id);
      if (list) list.push(value);
      else loaded.set(id, [value]);
    }
  }
  for (const [id, list] of loaded) cached.set(id, list);
  return new Map(
    [...new Set(rows.map(parentID))].map((id) => [id, cached.get(id)!]),
  );
});
