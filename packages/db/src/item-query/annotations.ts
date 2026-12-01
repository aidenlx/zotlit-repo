import type { ZoteroDatabase } from "#client/database.ts";
import { and, count, or, asc, eq, gt, inArray, lte, sql } from "drizzle-orm";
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
  itemAnnotations,
  itemAttachments,
  items,
  itemTypesCombined,
  itemTags,
  tags,
} from "#drizzle/schema.ts";
import { annotationTypeIDs, annotationTypeToName } from "#lib/zt-annot.ts";
import { annotationColorsForName } from "#lib/zt-color.ts";

const attachment = alias(items, "annotationAttachment");
const parent = alias(items, "annotationParent");

export interface AnnotationScanRow extends ScanRow {
  libraryID: number;
  attachmentID: number;
  attachmentKey: string;
  attachmentDateAdded: number | null;
  attachmentDateModified: number | null;
  attachmentLastRead: number | null;
  parent: ScanRow;
  sortIndex: string;
}

const annotationFields = {
  itemID: items.itemID,
  key: items.key,
  itemType: sql<string>`'annotation'`,
  dateAdded: epochMilliseconds(items.dateAdded),
  dateModified: epochMilliseconds(items.dateModified),
  libraryID: items.libraryID,
  attachmentID: attachment.itemID,
  attachmentKey: attachment.key,
  attachmentLastRead: sql<
    number | null
  >`${itemAttachments.lastRead} * 1000`.mapWith(Number),
  attachmentDateAdded: epochMilliseconds(attachment.dateAdded),
  attachmentDateModified: epochMilliseconds(attachment.dateModified),
  parent: {
    itemID: parent.itemID,
    key: parent.key,
    itemType: itemTypesCombined.typeName,
    dateAdded: epochMilliseconds(parent.dateAdded),
    dateModified: epochMilliseconds(parent.dateModified),
  },
  sortIndex: itemAnnotations.sortIndex,
};

function selectAnnotations(db: ZoteroDatabase) {
  return db
    .select(annotationFields)
    .from(items)
    .innerJoin(itemAnnotations, eq(itemAnnotations.itemID, items.itemID))
    .innerJoin(
      itemAttachments,
      eq(itemAttachments.itemID, itemAnnotations.parentItemID),
    )
    .innerJoin(attachment, eq(attachment.itemID, itemAttachments.itemID))
    .innerJoin(parent, eq(parent.itemID, itemAttachments.parentItemID))
    .innerJoin(
      itemTypesCombined,
      eq(itemTypesCombined.itemTypeID, parent.itemTypeID),
    );
}

function universe(db: ZoteroDatabase) {
  return recordUniverse(db, [items, attachment, parent], false);
}

const scan = defineStatement<{
  libraryID: number;
  afterItemID: number;
  throughItemID: number;
  limit: number;
}>("annotation-scan-page")((db, { placeholder }) =>
  selectAnnotations(db)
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

export function readAnnotationScanPage(page: {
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
>("annotation-universe-rows")((db, { placeholder }) =>
  selectAnnotations(db)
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

export function readAnnotationUniverseRows(chunk: {
  libraryID: number;
  itemIDs: readonly number[];
}) {
  if (chunk.itemIDs.length > SCAN_PAGE_SIZE)
    return cannotFail(
      `Item Query reads an Annotation universe in chunks of at most ${SCAN_PAGE_SIZE} IDs`,
      new RangeError("An Annotation universe chunk holds at most 500 IDs."),
    );
  if (chunk.itemIDs.length === 0)
    return Effect.succeed([] as AnnotationScanRow[]);
  return universeRows.all({
    libraryID: chunk.libraryID,
    ...universeSlots.bind(chunk.itemIDs),
  });
}

const slots = idSlots(HYDRATE_CHUNK_SIZE);
type RelationPageParams = Record<IdSlot, number | null> & {
  afterOuterID: number;
  afterAttachmentKey: string;
  afterSortIndex: string;
  afterKey: string;
  afterItemID: number;
};
const relationStatement = (level: "item" | "attachment") =>
  defineStatement<RelationPageParams>(
    level === "item" ? "item-annotations" : "attachment-annotations",
  )((db, { placeholder }) => {
    const outer = level === "item" ? parent : attachment;
    const head =
      level === "item"
        ? db
            .select(annotationFields)
            .from(parent)
            .crossJoin(itemTypesCombined)
            .crossJoin(itemAttachments)
            .crossJoin(attachment)
        : db
            .select(annotationFields)
            .from(attachment)
            .crossJoin(itemAttachments)
            .crossJoin(parent)
            .crossJoin(itemTypesCombined);
    return head
      .crossJoin(itemAnnotations)
      .crossJoin(items)
      .where(
        and(
          inArray(
            outer.itemID,
            slots.names.map((name) => placeholder(name)),
          ),
          eq(itemTypesCombined.itemTypeID, parent.itemTypeID),
          eq(itemAttachments.parentItemID, parent.itemID),
          eq(attachment.itemID, itemAttachments.itemID),
          eq(itemAnnotations.parentItemID, attachment.itemID),
          eq(items.itemID, itemAnnotations.itemID),
          sql`(${outer.itemID}, ${attachment.key}, ${itemAnnotations.sortIndex}, ${items.key}, ${items.itemID}) > (${placeholder("afterOuterID")}, ${placeholder("afterAttachmentKey")}, ${placeholder("afterSortIndex")}, ${placeholder("afterKey")}, ${placeholder("afterItemID")})`,
          ...universe(db),
        ),
      )
      .orderBy(
        asc(outer.itemID),
        asc(attachment.key),
        asc(itemAnnotations.sortIndex),
        asc(items.key),
        asc(items.itemID),
      )
      .limit(SCAN_PAGE_SIZE);
  });
const relationStatements = {
  item: relationStatement("item"),
  attachment: relationStatement("attachment"),
};

function readRelationAnnotations(
  level: "item" | "attachment",
  itemIDs: readonly number[],
  after: AnnotationScanRow | undefined,
) {
  if (itemIDs.length > HYDRATE_CHUNK_SIZE)
    return cannotFail(
      `Item Query reads Annotations in relation chunks of at most ${HYDRATE_CHUNK_SIZE} parent IDs`,
      new RangeError("A relation chunk holds at most 250 parent IDs."),
    );
  if (itemIDs.length === 0) return Effect.succeed([] as AnnotationScanRow[]);
  return relationStatements[level].all({
    ...slots.bind(itemIDs),
    afterOuterID:
      (level === "item" ? after?.parent.itemID : after?.attachmentID) ?? 0,
    afterAttachmentKey: after?.attachmentKey ?? "",
    afterSortIndex: after?.sortIndex ?? "",
    afterKey: after?.key ?? "",
    afterItemID: after?.itemID ?? 0,
  });
}

export const readItemAnnotations = (
  itemIDs: readonly number[],
  after?: AnnotationScanRow,
) => readRelationAnnotations("item", itemIDs, after);

export const readAttachmentAnnotations = (
  itemIDs: readonly number[],
  after?: AnnotationScanRow,
) => readRelationAnnotations("attachment", itemIDs, after);

const details = defineStatement<Record<IdSlot, number | null>>(
  "annotation-details",
)((db, { placeholder }) =>
  db
    .select({
      itemID: itemAnnotations.itemID,
      type: itemAnnotations.type,
      text: itemAnnotations.text,
      comment: itemAnnotations.comment,
      color: itemAnnotations.color,
      pageLabel: itemAnnotations.pageLabel,
      authorName: itemAnnotations.authorName,
      position: sql<string>`${itemAnnotations.position}`,
      attachment: {
        itemID: attachment.itemID,
        key: attachment.key,
        libraryID: attachment.libraryID,
        parentItemID: itemAttachments.parentItemID,
        linkMode: itemAttachments.linkMode,
        path: itemAttachments.path,
        contentType: itemAttachments.contentType,
        dateAdded: attachment.dateAdded,
        dateModified: attachment.dateModified,
      },
    })
    .from(itemAnnotations)
    .innerJoin(
      itemAttachments,
      eq(itemAttachments.itemID, itemAnnotations.parentItemID),
    )
    .innerJoin(attachment, eq(attachment.itemID, itemAttachments.itemID))
    .where(
      inArray(
        itemAnnotations.itemID,
        slots.names.map((name) => placeholder(name)),
      ),
    ),
);
const annotationTags = defineStatement<Record<IdSlot, number | null>>(
  "annotation-tags",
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
const attachmentTitles = defineStatement<Record<IdSlot, number | null>>(
  "annotation-attachment-titles",
)((db, { placeholder }) =>
  db
    .select({
      itemID: itemData.itemID,
      title: itemDataValues.value,
    })
    .from(itemData)
    .innerJoin(itemDataValues, eq(itemDataValues.valueID, itemData.valueID))
    .innerJoin(fieldsCombined, eq(fieldsCombined.fieldID, itemData.fieldID))
    .where(
      and(
        inArray(
          itemData.itemID,
          slots.names.map((name) => placeholder(name)),
        ),
        eq(fieldsCombined.fieldName, "title"),
        eq(fieldsCombined.custom, 0),
      ),
    ),
);

export type AnnotationDetails = Effect.Success<
  ReturnType<typeof details.all>
>[number] & {
  readonly attachment: { readonly parentItemID: number };
};

export interface HydratedAnnotation {
  readonly details?: AnnotationDetails;
  readonly tags?: readonly string[];
  readonly attachmentTitle?: string | null;
}

export function readAnnotationHydrateChunk(chunk: {
  rows: readonly AnnotationScanRow[];
  details?: boolean;
  tags?: boolean;
  attachmentTitle?: boolean;
}): Effect.Effect<
  ReadonlyMap<number, HydratedAnnotation>,
  ItemQueryReaderError,
  ItemQueryDatabase
> {
  const { rows } = chunk;
  if (rows.length > HYDRATE_CHUNK_SIZE)
    return cannotFail(
      `Item Query hydrates Annotations in chunks of at most ${HYDRATE_CHUNK_SIZE} rows`,
      new RangeError(
        `An Annotation hydrate chunk holds at most ${HYDRATE_CHUNK_SIZE} rows.`,
      ),
    );
  return Effect.gen(function* () {
    const result = new Map<
      number,
      {
        details?: AnnotationDetails;
        tags?: string[];
        attachmentTitle?: string | null;
      }
    >();
    for (const row of rows) {
      result.set(row.itemID, {
        ...(chunk.tags ? { tags: [] } : {}),
        ...(chunk.attachmentTitle ? { attachmentTitle: null } : {}),
      });
    }
    if (rows.length === 0) return result;
    const bound = slots.bind(rows.map((row) => row.itemID));
    if (chunk.details) {
      const found = yield* details.all(bound);
      const parentOf = new Map(rows.map((row) => [row.itemID, row.parent]));
      for (const row of found) {
        result.get(row.itemID)!.details = {
          ...row,
          attachment: {
            ...row.attachment,
            parentItemID: parentOf.get(row.itemID)!.itemID,
          },
        };
      }
    }
    if (chunk.tags) {
      for (const row of yield* annotationTags.all(bound)) {
        result.get(row.itemID)!.tags!.push(row.name);
      }
    }
    if (chunk.attachmentTitle) {
      const titles = new Map(
        (yield* attachmentTitles.all(
          slots.bind([...new Set(rows.map((row) => row.attachmentID))]),
        )).map((row) => [row.itemID, row.title]),
      );
      for (const row of rows) {
        result.get(row.itemID)!.attachmentTitle =
          titles.get(row.attachmentID) ?? null;
      }
    }
    return result;
  });
}

export type AnnotationCandidateLeaf =
  | { readonly kind: "type"; readonly value: string }
  | { readonly kind: "color"; readonly value: string }
  | TagCandidateLeaf
  | KeysCandidateLeaf;

const annotationCount = defineStatement<{
  libraryID: number;
  afterItemID: number;
  throughItemID: number;
}>("annotation-row-count")((db, { placeholder }) =>
  db.select({ rows: count() }).from(
    selectAnnotations(db)
      .where(
        and(
          gt(items.itemID, placeholder("afterItemID")),
          lte(items.itemID, placeholder("throughItemID")),
          eq(unindexed(items.libraryID), placeholder("libraryID")),
          ...universe(db),
        ),
      )
      .as("annotationUniverse"),
  ),
);
export const readAnnotationRowCount = countInWindows(
  ({ libraryID, afterItemID }) =>
    Effect.map(
      annotationCount.all({ libraryID, ...itemIdWindow(afterItemID) }),
      (rows) => rows[0]?.rows ?? 0,
    ),
);

interface AnnotationCandidateParams extends Record<string, unknown> {
  libraryID: number;
  afterItemID: number;
  limit: number;
  value: string;
  list: string;
}

const annotationCandidates = (
  kind: "type" | "color" | "tag" | "self",
  probe = false,
) =>
  defineStatement<AnnotationCandidateParams>("annotation-candidate-set")(
    (db, { placeholder: p }) => {
      const list = sql`select value from json_each(${p("list")})`;
      const condition = {
        type: sql`case ${itemAnnotations.type} ${sql.join(
          annotationTypeIDs().map(
            (type) => sql`when ${type} then ${annotationTypeToName(type)}`,
          ),
          sql` `,
        )} else 'unknown' end = ${p("value")}`,
        color: or(
          eq(itemAnnotations.color, p("value")),
          sql`upper(${itemAnnotations.color}) in (${list})`,
        ),
        tag: candidateTag(db, p("value"), !probe),
        self: inArray(
          itemAnnotations.itemID,
          candidateKeys(db, p("libraryID"), p("list")),
        ),
      }[kind];
      const orderedID =
        kind === "tag" ? itemTags.itemID : itemAnnotations.itemID;
      const query = db
        .select({ itemID: items.itemID })
        .from(itemAnnotations)
        .innerJoin(items, eq(items.itemID, itemAnnotations.itemID))
        .innerJoin(
          itemAttachments,
          eq(itemAttachments.itemID, itemAnnotations.parentItemID),
        )
        .innerJoin(attachment, eq(attachment.itemID, itemAttachments.itemID))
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
const annotationCandidateStatements = {
  type: annotationCandidates("type"),
  color: annotationCandidates("color"),
  tag: annotationCandidates("tag"),
  self: annotationCandidates("self"),
};

const tagProbe = annotationCandidates("tag", true);

export const readAnnotationCandidateSet = Effect.fnUntraced(function* ({
  libraryID,
  leaf,
  limit,
  afterItemID = 0,
}: {
  libraryID: number;
  leaf: AnnotationCandidateLeaf;
  limit: number;
  afterItemID?: number;
}) {
  let value = "";
  let list: readonly (number | string)[] = [];
  let kind: keyof typeof annotationCandidateStatements;
  if (leaf.kind === "keys") {
    kind = "self";
    list = leaf.keys;
  } else {
    kind = leaf.kind;
    value = leaf.value;
    if (kind === "color") list = annotationColorsForName(value);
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
  const rows = yield* annotationCandidateStatements[kind].all(params);
  return rows.map((row) => row.itemID);
});
