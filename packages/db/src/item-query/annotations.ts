import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";
import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import type { TagCandidateLeaf, KeysCandidateLeaf } from "./candidate-leaf.ts";
import { childHasKey, readChildCandidates } from "./child-candidates.ts";
import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { HYDRATE_CHUNK_SIZE } from "./hydrate-chunk.ts";
import type { ScanPage, ScanRow } from "./scan-page.ts";
import { childRow, SCAN_PAGE_SIZE, scanPageParams } from "./scan-page.ts";
import { annotationCopies } from "./sql/annotationCopies.sql";
import type { AnnotationDetailsRow } from "./sql/annotationDetails.sql";
import { annotationDetails } from "./sql/annotationDetails.sql";
import { annotationRowCount } from "./sql/annotationRowCount.sql";
import type { AnnotationScanPageRow } from "./sql/annotationScanPage.sql";
import { annotationScanPage } from "./sql/annotationScanPage.sql";
import { annotationUniverseRows } from "./sql/annotationUniverseRows.sql";
import type { AttachmentAnnotationsRow } from "./sql/attachmentAnnotations.sql";
import { attachmentAnnotations } from "./sql/attachmentAnnotations.sql";
import { itemAnnotations } from "./sql/itemAnnotations.sql";
import { standaloneAnnotations } from "./sql/standaloneAnnotations.sql";
import { tagNames } from "./sql/tagNames.sql";

import { annotationTypeIDs, annotationTypeToName } from "#lib/zt-annot.ts";
import { annotationColorsForName } from "#lib/zt-color.ts";
import { readTimestamp } from "#lib/zt-timestamp.ts";
import { jsonList } from "#queries/_shared.ts";

export interface AnnotationScanRow<
  Parent extends ScanRow | null = ScanRow,
> extends ScanRow {
  libraryID: number;
  attachmentID: number;
  attachmentKey: string;
  attachmentDateAdded: number | null;
  attachmentDateModified: number | null;
  attachmentLastRead: number | null;
  parent: Parent;
  sortIndex: string;
}

export function readStandaloneAnnotations(page: {
  libraryID: number;
  key: string;
  afterItemID: number;
  limit: number;
}) {
  return readRows(
    "standalone-annotations",
    standaloneAnnotations(page),
    (row): AnnotationScanRow<null> => ({
      ...row,
      itemType: "annotation",
      parent: null,
    }),
  );
}

const toScanRow = (row: AnnotationScanPageRow): AnnotationScanRow =>
  childRow("annotation", row);

const toAttachmentScanRow = ({
  parentItemID,
  parentKey,
  parentItemType,
  parentDateAdded,
  parentDateModified,
  ...row
}: AttachmentAnnotationsRow): AnnotationScanRow<ScanRow | null> => ({
  ...row,
  itemType: "annotation",
  parent:
    parentItemID === null || parentKey === null || parentItemType === null
      ? null
      : {
          itemID: parentItemID,
          key: parentKey,
          itemType: parentItemType,
          dateAdded: parentDateAdded,
          dateModified: parentDateModified,
        },
});

export function readAnnotationScanPage(page: ScanPage) {
  return readRows(
    "annotation-scan-page",
    annotationScanPage(scanPageParams(page)),
    toScanRow,
  );
}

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
  return readRows(
    "annotation-universe-rows",
    annotationUniverseRows({
      libraryID: chunk.libraryID,
      itemIDs: jsonList(chunk.itemIDs),
    }),
    toScanRow,
  );
}

function readRelationAnnotations<Row extends AnnotationScanRow<ScanRow | null>>(
  itemIDs: readonly number[],
  relation: {
    readonly after: Row | undefined;
    readonly outerID: (row: Row) => number;
    readonly read: (
      page: Parameters<typeof attachmentAnnotations>[0],
    ) => Effect.Effect<Row[], ItemQueryReaderError, ItemQueryDatabase>;
  },
) {
  if (itemIDs.length > HYDRATE_CHUNK_SIZE)
    return cannotFail(
      `Item Query reads Annotations in relation chunks of at most ${HYDRATE_CHUNK_SIZE} parent IDs`,
      new RangeError("A relation chunk holds at most 250 parent IDs."),
    );
  if (itemIDs.length === 0) return Effect.succeed([] as Row[]);
  const { after } = relation;
  return relation.read({
    itemIDs: jsonList(itemIDs),
    afterOuterID: after ? relation.outerID(after) : 0,
    afterAttachmentKey: after?.attachmentKey ?? "",
    afterSortIndex: after?.sortIndex ?? "",
    afterKey: after?.key ?? "",
    afterItemID: after?.itemID ?? 0,
    limit: SCAN_PAGE_SIZE,
  });
}

export const readItemAnnotations = (
  itemIDs: readonly number[],
  after?: AnnotationScanRow,
) =>
  readRelationAnnotations(itemIDs, {
    after,
    outerID: (row) => row.parent.itemID,
    read: (page) =>
      readRows("item-annotations", itemAnnotations(page), toScanRow),
  });

export const readAttachmentAnnotations = (
  itemIDs: readonly number[],
  after?: AnnotationScanRow<ScanRow | null>,
) =>
  readRelationAnnotations(itemIDs, {
    after,
    outerID: (row) => row.attachmentID,
    read: (page) =>
      readRows(
        "attachment-annotations",
        attachmentAnnotations(page),
        toAttachmentScanRow,
      ),
  });

/** The annotations with the type, the text, the comment and the position of an earlier annotation of the same row. */
export const readAnnotationCopies = (rows: readonly (readonly number[])[]) =>
  rows.length === 0
    ? Effect.succeed([] as number[])
    : readRows(
        "annotation-copies",
        annotationCopies({ rows: JSON.stringify(rows) }),
        ({ itemID }) => itemID,
      );

export interface AnnotationDetails extends Pick<
  AnnotationDetailsRow,
  | "itemID"
  | "type"
  | "text"
  | "comment"
  | "color"
  | "pageLabel"
  | "authorName"
  | "position"
> {
  readonly attachment: Pick<
    AnnotationDetailsRow,
    "key" | "libraryID" | "linkMode" | "path" | "contentType"
  > & {
    readonly itemID: number;
    readonly parentItemID: number | null;
    readonly dateAdded: Temporal.Instant;
    readonly dateModified: Temporal.Instant;
  };
}

export interface HydratedAnnotation {
  readonly details?: AnnotationDetails;
  readonly tags?: readonly string[];
}

export function readAnnotationHydrateChunk(chunk: {
  rows: readonly AnnotationScanRow<ScanRow | null>[];
  details?: boolean;
  tags?: boolean;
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
      }
    >();
    for (const row of rows) {
      result.set(row.itemID, chunk.tags ? { tags: [] } : {});
    }
    if (rows.length === 0) return result;
    const bound = { itemIDs: jsonList(rows.map((row) => row.itemID)) };
    if (chunk.details) {
      const found = yield* readRows(
        "annotation-details",
        annotationDetails(bound),
      );
      const parentOf = new Map(rows.map((row) => [row.itemID, row.parent]));
      for (const {
        attachmentID,
        key,
        libraryID,
        linkMode,
        path,
        contentType,
        dateAdded,
        dateModified,
        ...row
      } of found) {
        result.get(row.itemID)!.details = {
          ...row,
          attachment: {
            itemID: attachmentID,
            key,
            libraryID,
            parentItemID: parentOf.get(row.itemID)?.itemID ?? null,
            linkMode,
            path,
            contentType,
            dateAdded: readTimestamp(dateAdded),
            dateModified: readTimestamp(dateModified),
          },
        };
      }
    }
    if (chunk.tags) {
      for (const row of yield* readRows("annotation-tags", tagNames(bound))) {
        result.get(row.itemID)!.tags!.push(row.name);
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

export const readAllAnnotationsRowCount = Effect.map(
  readRows("annotation-row-count", annotationRowCount()),
  (rows) => rows[0]?.rows ?? 0,
);

const TYPE_NAME = sql.raw(
  `case c.type ${annotationTypeIDs()
    .map((type) => `when ${type} then '${annotationTypeToName(type)}'`)
    .join(" ")} else 'unknown' end`,
);

function leafCondition(
  leaf: Exclude<AnnotationCandidateLeaf, TagCandidateLeaf>,
  libraryID: number,
): Sql {
  switch (leaf.kind) {
    case "keys":
      return childHasKey(libraryID, leaf.keys);
    case "type":
      return sql`${TYPE_NAME} = ${leaf.value}`;
    case "color":
      return sql`(c.color = ${leaf.value} or upper(c.color) in
        (select value from json_each(${jsonList(annotationColorsForName(leaf.value))})))`;
  }
}

const CANDIDATES = sql.raw(`from itemAnnotations as c
  join items as i on i.itemID = c.itemID
  join itemAttachments as a on a.itemID = c.parentItemID
  join items as f on f.itemID = a.itemID
  join items as p on p.itemID = a.parentItemID
  join itemTypesCombined as t on t.itemTypeID = p.itemTypeID`);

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
  return yield* readChildCandidates({
    reader: "annotation-candidate-set",
    from: CANDIDATES,
    match: leaf.kind === "tag" ? leaf : leafCondition(leaf, libraryID),
    libraryID,
    limit,
    afterItemID,
  });
});
