import type { ZoteroDatabase } from "#client/database.ts";

import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { annotationCount, annotViewAttachments } from "./sql/queries.gen.ts";

export interface AnnotViewAttachment {
  itemID: number;
  indexedKey: string;
  path: string | null;
  annotCount: number;
}

export function getAnnotViewAttachments(
  db: ZoteroDatabase,
  itemKey: string,
  libraryID: number,
): AnnotViewAttachment[] {
  return db
    .all(annotViewAttachments({ libraryID, key: itemKey }))
    .map(({ key, groupID, ...row }) => ({
      ...row,
      indexedKey: formatIndexedKey(key, groupID),
    }));
}

export function getAttachmentAnnotationCount(
  db: ZoteroDatabase,
  attachmentItemID: number,
): number {
  return db.get(annotationCount({ parentItemID: attachmentItemID }))!.count;
}
