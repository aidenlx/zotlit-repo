import type { ZoteroDatabase } from "#client/database.ts";
import { and, count, asc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { TagCandidateLeaf, KeysCandidateLeaf } from "./candidate-leaf.ts";
import { candidateTag, candidateKeys } from "./candidate-predicates.ts";
import { countInWindows } from "./candidate-set.ts";
import type {
  IdSlot,
  ItemQueryDatabase,
  ItemQueryReaderError,
} from "./database.ts";
import { defineStatement, idSlots, unindexed } from "./database.ts";
import { HYDRATE_CHUNK_SIZE } from "./hydrate-chunk.ts";
import { recordUniverse } from "./record-universe.ts";
import type { ScanRow } from "./scan-page.ts";
import {
  epochMilliseconds,
  itemIdWindow,
  SCAN_PAGE_SIZE,
} from "./scan-page.ts";

import {
  itemData,
  itemDataValues,
  fieldsCombined,
  itemAttachments,
  items,
  itemTypesCombined,
  itemTags,
  tags,
} from "#drizzle/schema.ts";

const parent = alias(items, "attachmentParent");

export interface AttachmentScanRow extends ScanRow {
  libraryID: number;
  lastRead: number | null;
  parent: ScanRow;
}

const attachmentFields = {
  itemID: items.itemID,
  key: items.key,
  itemType: sql<string>`'attachment'`,
  dateAdded: epochMilliseconds(items.dateAdded),
  dateModified: epochMilliseconds(items.dateModified),
  lastRead: sql<number | null>`${itemAttachments.lastRead} * 1000`.mapWith(
    Number,
  ),
  libraryID: items.libraryID,
  parent: {
    itemID: parent.itemID,
    key: parent.key,
    itemType: itemTypesCombined.typeName,
    dateAdded: epochMilliseconds(parent.dateAdded),
    dateModified: epochMilliseconds(parent.dateModified),
  },
};

function selectAttachments(db: ZoteroDatabase) {
  return db
    .select(attachmentFields)
    .from(items)
    .innerJoin(itemAttachments, eq(itemAttachments.itemID, items.itemID))
    .innerJoin(parent, eq(parent.itemID, itemAttachments.parentItemID))
    .innerJoin(
      itemTypesCombined,
      eq(itemTypesCombined.itemTypeID, parent.itemTypeID),
    );
}

function universe(db: ZoteroDatabase) {
  return recordUniverse(db, [items, parent], true);
}

const scan = defineStatement<{
  libraryID: number;
  afterItemID: number;
  throughItemID: number;
  limit: number;
}>("attachment-scan-page")((db, { placeholder }) =>
  selectAttachments(db)
    .where(
      and(
        eq(unindexed(items.libraryID), placeholder("libraryID")),
        gt(items.itemID, placeholder("afterItemID")),
        lte(items.itemID, placeholder("throughItemID")),
        ...universe(db),
      ),
    )
    .orderBy(asc(items.itemID))
    .limit(placeholder("limit")),
);

export function readAttachmentScanPage(page: {
  libraryID: number;
  afterItemID?: number;
  size?: number;
}) {
  return scan.all({
    libraryID: page.libraryID,
    ...itemIdWindow(page.afterItemID ?? 0),
    limit: Math.min(page.size ?? SCAN_PAGE_SIZE, SCAN_PAGE_SIZE),
  });
}

const universeSlots = idSlots(SCAN_PAGE_SIZE);
const universeRows = defineStatement<
  Record<IdSlot, number | null> & { libraryID: number }
>("attachment-universe-rows")((db, { placeholder }) =>
  selectAttachments(db)
    .where(
      and(
        eq(unindexed(items.libraryID), placeholder("libraryID")),
        inArray(
          items.itemID,
          universeSlots.names.map((name) => placeholder(name)),
        ),
        ...universe(db),
      ),
    )
    .orderBy(asc(items.itemID)),
);

export function readAttachmentUniverseRows(chunk: {
  libraryID: number;
  itemIDs: readonly number[];
}) {
  if (chunk.itemIDs.length > SCAN_PAGE_SIZE)
    return cannotFail(
      `Item Query reads an Attachment universe in chunks of at most ${SCAN_PAGE_SIZE} IDs`,
      new RangeError("An Attachment universe chunk holds at most 500 IDs."),
    );
  if (chunk.itemIDs.length === 0)
    return Effect.succeed([] as AttachmentScanRow[]);
  return universeRows.all({
    libraryID: chunk.libraryID,
    ...universeSlots.bind(chunk.itemIDs),
  });
}

const slots = idSlots(HYDRATE_CHUNK_SIZE);
const itemAttachmentsStatement = defineStatement<
  Record<IdSlot, number | null> & {
    afterParentID: number;
    afterKey: string;
    afterItemID: number;
  }
>("item-attachments")((db, { placeholder }) =>
  db
    .select(attachmentFields)
    .from(parent)
    .crossJoin(itemTypesCombined)
    .crossJoin(itemAttachments)
    .crossJoin(items)
    .where(
      and(
        inArray(
          parent.itemID,
          slots.names.map((name) => placeholder(name)),
        ),
        eq(itemTypesCombined.itemTypeID, parent.itemTypeID),
        eq(itemAttachments.parentItemID, parent.itemID),
        eq(items.itemID, itemAttachments.itemID),
        sql`(${parent.itemID}, ${items.key}, ${items.itemID}) > (${placeholder("afterParentID")}, ${placeholder("afterKey")}, ${placeholder("afterItemID")})`,
        ...universe(db),
      ),
    )
    .orderBy(asc(parent.itemID), asc(items.key), asc(items.itemID))
    .limit(SCAN_PAGE_SIZE),
);

export function readItemAttachments(
  itemIDs: readonly number[],
  after?: AttachmentScanRow,
) {
  if (itemIDs.length > HYDRATE_CHUNK_SIZE)
    return cannotFail(
      `Item Query reads attachments in relation chunks of at most ${HYDRATE_CHUNK_SIZE} parent IDs`,
      new RangeError("A relation chunk holds at most 250 parent IDs."),
    );
  if (itemIDs.length === 0) return Effect.succeed([] as AttachmentScanRow[]);
  return itemAttachmentsStatement.all({
    ...slots.bind(itemIDs),
    afterParentID: after?.parent.itemID ?? 0,
    afterKey: after?.key ?? "",
    afterItemID: after?.itemID ?? 0,
  });
}

const titleData = alias(itemData, "attachmentTitleData");
const titleValue = alias(itemDataValues, "attachmentTitleValue");
const urlData = alias(itemData, "attachmentUrlData");
const urlValue = alias(itemDataValues, "attachmentUrlValue");
const details = defineStatement<Record<IdSlot, number | null>>(
  "attachment-details",
)((db, { placeholder }) => {
  const fieldID = (name: string) =>
    db
      .select({ fieldID: fieldsCombined.fieldID })
      .from(fieldsCombined)
      .where(
        and(eq(fieldsCombined.fieldName, name), eq(fieldsCombined.custom, 0)),
      );
  return db
    .select({
      itemID: items.itemID,
      key: items.key,
      libraryID: items.libraryID,
      parentItemID: itemAttachments.parentItemID,
      linkMode: itemAttachments.linkMode,
      path: itemAttachments.path,
      contentType: itemAttachments.contentType,
      dateAdded: items.dateAdded,
      dateModified: items.dateModified,
      title: titleValue.value,
      url: urlValue.value,
    })
    .from(itemAttachments)
    .innerJoin(items, eq(items.itemID, itemAttachments.itemID))
    .leftJoin(
      titleData,
      and(
        eq(titleData.itemID, items.itemID),
        inArray(titleData.fieldID, fieldID("title")),
      ),
    )
    .leftJoin(titleValue, eq(titleValue.valueID, titleData.valueID))
    .leftJoin(
      urlData,
      and(
        eq(urlData.itemID, items.itemID),
        inArray(urlData.fieldID, fieldID("url")),
      ),
    )
    .leftJoin(urlValue, eq(urlValue.valueID, urlData.valueID))
    .where(
      inArray(
        items.itemID,
        slots.names.map((name) => placeholder(name)),
      ),
    );
});
const attachmentTags = defineStatement<Record<IdSlot, number | null>>(
  "attachment-tags",
)((db, { placeholder }) =>
  db
    .select({ itemID: itemTags.itemID, name: tags.name })
    .from(itemTags)
    .innerJoin(tags, eq(tags.tagID, itemTags.tagID))
    .where(
      inArray(
        itemTags.itemID,
        slots.names.map((name) => placeholder(name)),
      ),
    ),
);
export type AttachmentDetails = Effect.Success<
  ReturnType<typeof details.all>
>[number] & { readonly parentItemID: number };
export interface HydratedAttachment {
  readonly details?: AttachmentDetails;
  readonly tags?: readonly string[];
}

export function readAttachmentHydrateChunk(chunk: {
  rows: readonly AttachmentScanRow[];
  details?: boolean;
  tags?: boolean;
}): Effect.Effect<
  ReadonlyMap<number, HydratedAttachment>,
  ItemQueryReaderError,
  ItemQueryDatabase
> {
  if (chunk.rows.length > HYDRATE_CHUNK_SIZE)
    return cannotFail(
      `Item Query hydrates Attachments in chunks of at most ${HYDRATE_CHUNK_SIZE} rows`,
      new RangeError("An Attachment hydrate chunk holds at most 250 rows."),
    );
  return Effect.gen(function* () {
    const result = new Map<
      number,
      { details?: AttachmentDetails; tags?: string[] }
    >();
    for (const row of chunk.rows)
      result.set(row.itemID, chunk.tags ? { tags: [] } : {});
    if (chunk.rows.length === 0) return result;
    const bound = slots.bind(chunk.rows.map((row) => row.itemID));
    if (chunk.details) {
      for (const row of yield* details.all(bound)) {
        if (row.parentItemID !== null)
          result.get(row.itemID)!.details = {
            ...row,
            parentItemID: row.parentItemID,
          };
      }
    }
    if (chunk.tags) {
      for (const row of yield* attachmentTags.all(bound))
        result.get(row.itemID)!.tags!.push(row.name);
    }
    return result;
  });
}
const attachmentCount = defineStatement<{
  libraryID: number;
  afterItemID: number;
  throughItemID: number;
}>("attachment-row-count")((db, { placeholder }) =>
  db.select({ rows: count() }).from(
    selectAttachments(db)
      .where(
        and(
          gt(items.itemID, placeholder("afterItemID")),
          lte(items.itemID, placeholder("throughItemID")),
          eq(unindexed(items.libraryID), placeholder("libraryID")),
          ...universe(db),
        ),
      )
      .as("attachmentUniverse"),
  ),
);
export const readAttachmentRowCount = countInWindows(
  ({ libraryID, afterItemID }) =>
    Effect.map(
      attachmentCount.all({ libraryID, ...itemIdWindow(afterItemID) }),
      (rows) => rows[0]?.rows ?? 0,
    ),
);

export type AttachmentCandidateLeaf =
  | KeysCandidateLeaf
  | {
      readonly kind: "key" | "contentType" | "linkMode" | "fileType";
      readonly value: string;
    }
  | TagCandidateLeaf;

interface AttachmentCandidateParams extends Record<string, unknown> {
  libraryID: number;
  afterItemID: number;
  limit: number;
  value: string;
  list: string;
}

const attachmentCandidates = (
  kind: "key" | "keys" | "contentType" | "fileType" | "linkMode" | "tag",
  probe = false,
) =>
  defineStatement<AttachmentCandidateParams>("attachment-candidate-set")(
    (db, { placeholder: p }) => {
      const condition = {
        key: inArray(
          itemAttachments.itemID,
          candidateKeys(db, p("libraryID"), p("list")),
        ),
        keys: inArray(
          itemAttachments.itemID,
          candidateKeys(db, p("libraryID"), p("list")),
        ),
        contentType: eq(itemAttachments.contentType, p("value")),
        fileType: sql`case
          when ${itemAttachments.linkMode} = 3 then 'web'
          when ${itemAttachments.contentType} = 'application/pdf' then 'pdf'
          when ${itemAttachments.contentType} = 'application/epub+zip' then 'epub'
          when ${itemAttachments.contentType} in ('text/html', 'application/xhtml+xml') then 'web'
          else 'other' end = ${p("value")}`,

        linkMode: sql`case ${itemAttachments.linkMode} when 0 then 'imported_file' when 1 then 'imported_url' when 2 then 'linked_file' when 3 then 'linked_url' end = ${p("value")}`,
        tag: candidateTag(db, p("value"), !probe),
      }[kind];
      const orderedID =
        kind === "tag" ? itemTags.itemID : itemAttachments.itemID;
      const query = db
        .select({ itemID: items.itemID })
        .from(itemAttachments)
        .innerJoin(items, eq(items.itemID, itemAttachments.itemID))
        .innerJoin(parent, eq(parent.itemID, itemAttachments.parentItemID))
        .innerJoin(
          itemTypesCombined,
          eq(itemTypesCombined.itemTypeID, parent.itemTypeID),
        )
        .where(
          and(
            eq(unindexed(items.libraryID), p("libraryID")),
            gt(orderedID, p("afterItemID")),
            condition,
          ),
        )
        .orderBy(...(probe ? [] : [orderedID]))
        .limit(p("limit"))
        .$dynamic();
      if (kind === "tag")
        query.innerJoin(itemTags, eq(itemTags.itemID, items.itemID));
      return query;
    },
  );
const attachmentCandidateStatements = {
  key: attachmentCandidates("key"),
  keys: attachmentCandidates("keys"),
  contentType: attachmentCandidates("contentType"),
  fileType: attachmentCandidates("fileType"),
  linkMode: attachmentCandidates("linkMode"),
  tag: attachmentCandidates("tag"),
};

const tagProbe = attachmentCandidates("tag", true);

export const readAttachmentCandidateSet = Effect.fnUntraced(function* ({
  libraryID,
  leaf,
  limit,
  afterItemID = 0,
}: {
  libraryID: number;
  leaf: AttachmentCandidateLeaf;
  limit: number;
  afterItemID?: number;
}) {
  let value = "";
  let list: readonly (number | string)[] = [];
  let kind: keyof typeof attachmentCandidateStatements;
  if (leaf.kind === "keys") {
    kind = "keys";
    list = leaf.keys;
  } else {
    kind = leaf.kind;
    value = leaf.value;
    if (kind === "key") list = [value];
  }
  const params = {
    libraryID,
    afterItemID,
    limit,
    value,
    list: JSON.stringify(list),
  };
  if (kind === "tag") {
    const rows = yield* tagProbe.all({ ...params, limit: limit + 1 });
    if (rows.length <= limit)
      return rows.map((row) => row.itemID).sort((a, b) => a - b);
  }
  const rows = yield* attachmentCandidateStatements[kind].all(params);
  return rows.map((row) => row.itemID);
});
