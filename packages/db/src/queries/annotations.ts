import type { ZoteroDatabase } from "#client/database.ts";
import type { Annotation } from "#lib/zt-annot.ts";

import { parseJson } from "@zotlit/sqlite";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { jsonList, readByKeys } from "./_shared.ts";
import { annotationLockFacts } from "./sql/annotationLockFacts.sql";
import { annotationParents } from "./sql/annotationParents.sql";
import type { AnnotationsRow } from "./sql/annotations.sql";
import { annotations } from "./sql/annotations.sql";
import { readerTarget } from "./sql/readerTarget.sql";

import { readRawPosition } from "#lib/zt-annot-pos.ts";
import { readTimestamp } from "#lib/zt-timestamp.ts";

export function getAnnotationParentKeys(
  db: ZoteroDatabase,
  keys: readonly string[],
  libraryID: number,
): { key: string; parentKey: string }[] {
  return readByKeys(db, keys, {
    statement: (list) => annotationParents({ libraryID, keys: list }),
    keyOf: (row) => row.key,
  });
}

export function getAnnotationsByParents(
  db: ZoteroDatabase,
  parentItemIDs: readonly number[],
): Annotation[] {
  return readByKeys(db, parentItemIDs, {
    statement: (list) =>
      annotations({ parentItemIDs: list, libraryID: null, keys: "[]" }),
    keyOf: (row) => row.parentItemID,
  }).map(toAnnotation);
}

export function getAnnotationsByKey(
  db: ZoteroDatabase,
  keys: readonly string[],
  libraryID: number,
): Annotation[] {
  return readByKeys(db, keys, {
    statement: (list) =>
      annotations({ parentItemIDs: "[]", libraryID, keys: list }),
    keyOf: (row) => row.key,
  }).map(toAnnotation);
}

/** The facts that `lockOf` of `@zotlit/annotations` decides on. */
export interface AnnotationLockFacts extends Pick<
  Annotation,
  "indexedKey" | "isExternal" | "groupID" | "createdByUserID"
> {
  attachmentKey: string;
}

/** The facts of each annotation that is external or names its creator. */
export function getAnnotationLockFacts(
  db: ZoteroDatabase,
  libraryID: number,
  attachmentKeys: readonly string[],
): AnnotationLockFacts[] {
  return db
    .all(
      annotationLockFacts({
        libraryID,
        attachmentKeys: jsonList(attachmentKeys),
      }),
    )
    .map((row) => ({
      attachmentKey: formatIndexedKey(row.attachmentKey, row.groupID),
      indexedKey: formatIndexedKey(row.key, row.groupID),
      isExternal: row.isExternal !== 0,
      groupID: row.groupID,
      createdByUserID: row.createdByUserID,
    }));
}

export interface ReaderTargetKeys {
  attachmentKey: string;
  itemKey: string | null;
  selected: string[];
}

export function getReaderTargetKeys(
  db: ZoteroDatabase,
  attachmentID: number,
  selected: readonly number[],
): ReaderTargetKeys | null {
  const row = db.get(
    readerTarget({ attachmentID, selected: jsonList(selected) }),
  );
  if (!row) return null;
  const { key, parentKey, groupID } = row;
  return {
    attachmentKey: formatIndexedKey(key, groupID),
    itemKey: parentKey === null ? null : formatIndexedKey(parentKey, groupID),
    selected: parseJson(row.selected).map((annotation) =>
      formatIndexedKey(annotation.key, groupID),
    ),
  };
}

function toAnnotation({ tags, ...row }: AnnotationsRow): Annotation {
  const tagDetails = parseJson(tags);
  return {
    ...row,
    indexedKey: formatIndexedKey(row.key, row.groupID),
    dateAdded: readTimestamp(row.dateAdded),
    dateModified: readTimestamp(row.dateModified),
    tags: tagDetails.map((tag) => tag.name),
    tagDetails,
    position: readRawPosition(row.position),
    isExternal: row.isExternal !== 0,
  };
}
