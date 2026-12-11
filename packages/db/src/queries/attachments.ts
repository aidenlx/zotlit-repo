import type { ZoteroDatabase } from "#client/database.ts";
import type { Attachment, AttachmentFile } from "#lib/zt-attach.ts";
import { and, eq, notExists, sql } from "drizzle-orm";
import { Schema } from "effect";

import { Md5 } from "@zotlit/zotero-api";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { FindManyOptions, QueryRow } from "./_shared.ts";
import { defineQuery, defineKeyedQuery, itemIDOfKey } from "./_shared.ts";
import { libraryGroupID } from "./libraries.ts";

import { deletedItems, itemAttachments, items } from "#drizzle/schema.ts";
import { readDatabaseLayout } from "#layout/index.ts";

const attachmentFindOptions = {
  columns: {
    itemID: true,
    parentItemID: true,
    path: true,
    contentType: true,
    linkMode: true,
  },
  with: {
    item_itemID: {
      columns: {
        key: true,
        libraryID: true,
        dateAdded: true,
        dateModified: true,
      },
      extras: { groupID: (item) => libraryGroupID(item.libraryID) },
      with: {
        itemData: {
          columns: {},
          where: { fieldsCombined: { fieldName: "url" } },
          with: {
            itemDataValue: { columns: { value: true } },
          },
        },
      },
    },
  },
} satisfies FindManyOptions<"itemAttachments">;

const attachmentsByParentsQuery = defineKeyedQuery<number>()(
  (db, { contains }) =>
    db.query.itemAttachments.findMany({
      where: {
        RAW: (attachment) => contains(attachment.parentItemID),
        item_itemID: { deletedItem: false },
      },
      ...attachmentFindOptions,
      orderBy: { itemID: "asc" },
    }),
  { keyOf: (row) => row.parentItemID! },
);

const attachmentByKeyQuery = defineQuery<{
  libraryID: number;
  key: string;
}>()((db, { placeholder }) =>
  db.query.itemAttachments.findMany({
    where: {
      RAW: (attachment) =>
        itemIDOfKey(
          attachment.itemID,
          placeholder("libraryID"),
          sql`= ${placeholder("key")}`,
        ),
      item_itemID: { deletedItem: false },
    },
    ...attachmentFindOptions,
  }),
);

const attachmentsByKeysQuery = defineKeyedQuery<
  string,
  { libraryID: number }
>()(
  (db, { placeholder, containsItemKey }) =>
    db.query.itemAttachments.findMany({
      where: {
        RAW: (attachment) =>
          containsItemKey(attachment.itemID, placeholder("libraryID")),
        item_itemID: { deletedItem: false },
      },
      ...attachmentFindOptions,
    }),
  { keyOf: (row) => row.item_itemID.key },
);

const attachmentByItemIdQuery = defineQuery<{ itemID: number }>()(
  (db, { placeholder }) =>
    db.query.itemAttachments.findMany({
      where: {
        itemID: placeholder("itemID"),
        item_itemID: { deletedItem: false },
      },
      ...attachmentFindOptions,
    }),
);

const attachmentPageQuery = defineQuery<{
  afterItemID: number;
  limit: number;
}>()((db, { placeholder }) =>
  db.query.itemAttachments.findMany({
    where: {
      itemID: { gt: placeholder("afterItemID") },
      item_itemID: { deletedItem: false },
    },
    columns: attachmentFindOptions.columns,
    with: {
      ...attachmentFindOptions.with,
      item_parentItemID: { columns: { key: true } },
    },
    orderBy: { itemID: "asc" },
    limit: placeholder("limit"),
  }),
);

type AttachmentRow = QueryRow<typeof attachmentsByParentsQuery>;
type AttachmentWithParentRow = QueryRow<typeof attachmentPageQuery>;

function toAttachment(row: AttachmentRow): Attachment {
  const { groupID } = row.item_itemID;
  const path =
    row.linkMode === 3
      ? (row.item_itemID.itemData[0]?.itemDataValue?.value ?? null)
      : row.path;
  return {
    itemID: row.itemID,
    groupID,
    libraryID: row.item_itemID.libraryID,
    key: row.item_itemID.key,
    indexedKey: formatIndexedKey(row.item_itemID.key, groupID),
    parentItemID: row.parentItemID ?? 0,
    path,
    contentType: row.contentType,
    linkMode: row.linkMode,
    dateAdded: row.item_itemID.dateAdded,
    dateModified: row.item_itemID.dateModified,
  };
}

export function getAttachmentsByParents(
  db: ZoteroDatabase,
  parentItemIDs: readonly number[],
): Attachment[] {
  return attachmentsByParentsQuery(db, parentItemIDs).map((row) =>
    toAttachment(row),
  );
}

export function getAttachmentsByKey(
  db: ZoteroDatabase,
  libraryID: number,
  keys: readonly string[],
): Attachment[] {
  return attachmentsByKeysQuery(db, keys, { params: { libraryID } }).map(
    (row) => toAttachment(row),
  );
}

export function getAttachmentByKey(
  db: ZoteroDatabase,
  key: string,
  libraryID: number,
): Attachment | null {
  const row = attachmentByKeyQuery.prepared(db).all({ libraryID, key })[0];
  return row ? toAttachment(row) : null;
}

export interface AttachmentWithParentKey extends Attachment {
  parentIndexedKey: string | null;
}

export function getAttachmentPage(
  db: ZoteroDatabase,
  page: { afterItemID: number; limit: number },
): AttachmentWithParentKey[] {
  return attachmentPageQuery
    .prepared(db)
    .all(page)
    .map((row) => toAttachmentWithParentKey(row));
}

function toAttachmentWithParentKey(
  row: AttachmentWithParentRow,
): AttachmentWithParentKey {
  const { groupID } = row.item_itemID;
  const parentKey = row.item_parentItemID?.key;
  return {
    ...toAttachment(row),
    parentIndexedKey:
      parentKey === undefined ? null : formatIndexedKey(parentKey, groupID),
  };
}

export function getAttachmentByItemId(
  db: ZoteroDatabase,
  itemID: number,
): Attachment | null {
  const row = attachmentByItemIdQuery.prepared(db).all({ itemID })[0];
  return row ? toAttachment(row) : null;
}

const attachmentFileQuery = defineQuery<{ libraryID: number; key: string }>()(
  (db, { placeholder }, { sizes }: { sizes: boolean }) =>
    db
      .select({
        md5: itemAttachments.storageHash,
        mtime: itemAttachments.storageModTime,
        size: sizes
          ? sql<
              number | null
            >`(select size from replicaFileSizes as s where s.itemID = ${itemAttachments.itemID})`.mapWith(
              Number,
            )
          : sql<number | null>`null`,
      })
      .from(itemAttachments)
      .innerJoin(items, eq(items.itemID, itemAttachments.itemID))
      .where(
        and(
          eq(items.libraryID, placeholder("libraryID")),
          eq(items.key, placeholder("key")),
          notExists(
            db
              .select({ itemID: deletedItems.itemID })
              .from(deletedItems)
              .where(eq(deletedItems.itemID, items.itemID)),
          ),
        ),
      ),
);

const isMd5 = Schema.is(Md5);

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
  const sizes = readDatabaseLayout(db).has("replicaFileSizes", "size");
  const row = attachmentFileQuery
    .prepared(db, { sizes })
    .all({ libraryID, key })[0];
  if (!row || !isMd5(row.md5)) return null;
  const mtime = Number(row.mtime);
  if (row.mtime === null || !Number.isSafeInteger(mtime) || mtime < 0)
    return null;
  return { md5: row.md5, mtime, size: row.size };
}
