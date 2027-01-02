import type { ZoteroDatabase } from "#client/database.ts";
import type { Attachment, AttachmentFile, LinkMode } from "#lib/zt-attach.ts";
import { Schema } from "effect";

import { sql } from "@zotlit/sqlite";
import { Count, Md5 } from "@zotlit/zotero-api/object";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { fieldText, readByKeys } from "./_shared.ts";
import { attachmentPathPage } from "./sql/attachmentPathPage.sql";
import type { AttachmentsRow } from "./sql/attachments.sql";
import { attachments } from "./sql/attachments.sql";

import { readDatabaseLayout } from "#layout/index.ts";
import { readTimestamp } from "#lib/zt-timestamp.ts";

const NO_ATTACHMENTS = {
  parentItemIDs: "[]",
  itemIDs: "[]",
  libraryID: null,
  keys: "[]",
};

function toAttachment(row: AttachmentsRow): Attachment {
  return {
    ...row,
    indexedKey: formatIndexedKey(row.key, row.groupID),
    parentItemID: row.parentItemID ?? 0,
    path: fieldText(row.path),
    dateAdded: readTimestamp(row.dateAdded),
    dateModified: readTimestamp(row.dateModified),
  };
}

export function getAttachmentsByParents(
  db: ZoteroDatabase,
  parentItemIDs: readonly number[],
): Attachment[] {
  return readByKeys(db, parentItemIDs, {
    statement: (list) =>
      attachments({ ...NO_ATTACHMENTS, parentItemIDs: list }),
    keyOf: (row) => row.parentItemID!,
  }).map(toAttachment);
}

export function getAttachmentsByKey(
  db: ZoteroDatabase,
  libraryID: number,
  keys: readonly string[],
): Attachment[] {
  return readByKeys(db, keys, {
    statement: (list) =>
      attachments({ ...NO_ATTACHMENTS, libraryID, keys: list }),
    keyOf: (row) => row.key,
  }).map(toAttachment);
}

export function getAttachmentByKey(
  db: ZoteroDatabase,
  key: string,
  libraryID: number,
): Attachment | null {
  return getAttachmentsByKey(db, libraryID, [key])[0] ?? null;
}

export interface AttachmentPathEntry extends Pick<
  Attachment,
  "itemID" | "groupID" | "key" | "indexedKey" | "path" | "contentType"
> {
  linkMode: LinkMode;
  parentIndexedKey: string | null;
}

export function getAttachmentPathPage(
  db: ZoteroDatabase,
  page: { afterItemID: number; limit: number },
): AttachmentPathEntry[] {
  return db.all(attachmentPathPage(page)).map(({ parentKey, ...row }) => ({
    ...row,
    indexedKey: formatIndexedKey(row.key, row.groupID),
    parentIndexedKey:
      parentKey === null ? null : formatIndexedKey(parentKey, row.groupID),
  }));
}

export function getAttachmentsByIDs(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): Attachment[] {
  return readByKeys(db, itemIDs, {
    statement: (list) => attachments({ ...NO_ATTACHMENTS, itemIDs: list }),
    keyOf: (row) => row.itemID,
  }).map(toAttachment);
}

const isMd5 = Schema.is(Md5);
const isCount = Schema.is(Count);

/**
 * The file that the library names for the attachment `key`, or `null` when
 * it names none: the attachment is missing or in the trash, or its md5 or
 * mtime is not known. The size is read only on a copy that keeps sizes (the
 * Web Library Replica).
 */
export function getAttachmentFile(
  db: ZoteroDatabase,
  libraryID: number,
  key: string,
): AttachmentFile | null {
  const size = readDatabaseLayout(db).has("replicaFileSizes", "size")
    ? sql`(select size from replicaFileSizes where itemID = a.itemID)`
    : sql`null`;
  const row = db.get<{
    md5: string | null;
    mtime: number | null;
    size: number | null;
  }>(sql`select a.storageHash as md5, a.storageModTime as mtime, ${size} as size
    from items as i
    join itemAttachments as a on a.itemID = i.itemID
    where i.libraryID = ${libraryID} and i.key = ${key}
      and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)`);
  if (!row || !isMd5(row.md5) || !isCount(row.mtime)) return null;
  return { md5: row.md5, mtime: row.mtime, size: row.size };
}

/**
 * Of the attachments `keys`, the ones that the library has and that Zotero
 * never synced a file for. Zotero can store the mtime with no md5 when the
 * metadata on a WebDAV server has no hash, so either one counts as a synced
 * file.
 */
export function getAttachmentsWithoutFile(
  db: ZoteroDatabase,
  libraryID: number,
  keys: readonly string[],
): string[] {
  return readByKeys(db, keys, {
    statement: (list) => sql<{ key: string }>`select i.key as key
      from items as i
      join itemAttachments as a on a.itemID = i.itemID
      where i.libraryID = ${libraryID}
        and i.key in (select value from json_each(${list}))
        and a.storageHash is null and a.storageModTime is null
        and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)`,
    keyOf: (row) => row.key,
  }).map(({ key }) => key);
}

/** `itemAttachments.syncState`, as Zotero's `storageLocal.js` names it. */
export const ZOTERO_FILE_SYNC_STATE = {
  toDownload: 1,
  forceDownload: 4,
} as const;

/** The object type `item` of `syncCache`, from Zotero's `system.sql`. */
const SYNC_OBJECT_TYPE_ITEM = 3;

export interface AttachmentSyncState {
  key: string;
  syncState: number;
  linkMode: LinkMode | null;
  path: string | null;
  /** The md5 of the file when Zotero synced it the last time on this computer. */
  syncedMd5: string | null;
  /**
   * The md5 that the Zotero server gave with this version of the item. `null`
   * when this database keeps no such answer, as the Web Library Replica.
   */
  serverMd5: string | null;
}

export function getAttachmentSyncStates(
  db: ZoteroDatabase,
  libraryID: number,
  keys: readonly string[],
): AttachmentSyncState[] {
  const serverMd5 = readDatabaseLayout(db).has("syncCache", "data")
    ? sql`(select json_extract(c.data, '$.data.md5') from syncCache as c
        where c.libraryID = i.libraryID and c.key = i.key
          and c.syncObjectTypeID = ${SYNC_OBJECT_TYPE_ITEM}
          and c.version = i.version)`
    : sql`null`;
  return readByKeys(db, keys, {
    statement: (list) => sql<AttachmentSyncState>`select i.key as key,
        coalesce(a.syncState, 0) as syncState, a.linkMode as linkMode, a.path as path,
        a.storageHash as syncedMd5, ${serverMd5} as serverMd5
      from items as i
      join itemAttachments as a on a.itemID = i.itemID
      where i.libraryID = ${libraryID}
        and i.key in (select value from json_each(${list}))`,
    keyOf: (row) => row.key,
  });
}
