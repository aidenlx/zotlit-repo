import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";
import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import type { TagCandidateLeaf, KeysCandidateLeaf } from "./candidate-leaf.ts";
import { countInWindows } from "./candidate-set.ts";
import { childHasKey, readChildCandidates } from "./child-candidates.ts";
import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readItemIDs, readRows } from "./database.ts";
import { HYDRATE_CHUNK_SIZE } from "./hydrate-chunk.ts";
import type { ScanPage, ScanRow } from "./scan-page.ts";
import {
  childRow,
  itemIdWindow,
  SCAN_PAGE_SIZE,
  scanPageParams,
} from "./scan-page.ts";
import type { AttachmentDetailsRow } from "./sql/attachmentDetails.sql";
import { attachmentDetails } from "./sql/attachmentDetails.sql";
import { attachmentRowCount } from "./sql/attachmentRowCount.sql";
import type { AttachmentScanPageRow } from "./sql/attachmentScanPage.sql";
import { attachmentScanPage } from "./sql/attachmentScanPage.sql";
import { attachmentUniverseRows } from "./sql/attachmentUniverseRows.sql";
import { itemAttachments } from "./sql/itemAttachments.sql";
import { standaloneAttachments } from "./sql/standaloneAttachments.sql";
import { tagNames } from "./sql/tagNames.sql";

import { readTimestamp } from "#lib/zt-timestamp.ts";
import { jsonList } from "#queries/_shared.ts";

export interface AttachmentScanRow extends ScanRow {
  libraryID: number;
  lastRead: number | null;
  parent: ScanRow | null;
}

const toScanRow = (row: AttachmentScanPageRow): AttachmentScanRow =>
  childRow("attachment", row);

export const topLevelIDOfAttachment = (row: AttachmentScanRow): number =>
  row.parent?.itemID ?? row.itemID;

export function readAttachmentScanPage(page: ScanPage) {
  return readRows(
    "attachment-scan-page",
    attachmentScanPage(scanPageParams(page)),
    toScanRow,
  );
}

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
  return readRows(
    "attachment-universe-rows",
    attachmentUniverseRows({
      libraryID: chunk.libraryID,
      itemIDs: jsonList(chunk.itemIDs),
    }),
    toScanRow,
  );
}

export const readStandaloneAttachmentIDs = (libraryID: number) =>
  readItemIDs("standalone-attachments", standaloneAttachments({ libraryID }));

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
  return readRows(
    "item-attachments",
    itemAttachments({
      itemIDs: jsonList(itemIDs),
      afterParentID: after ? topLevelIDOfAttachment(after) : 0,
      afterKey: after?.key ?? "",
      afterItemID: after?.itemID ?? 0,
      limit: SCAN_PAGE_SIZE,
    }),
    toScanRow,
  );
}

export interface AttachmentDetails extends Omit<
  AttachmentDetailsRow,
  "dateAdded" | "dateModified" | "title" | "url"
> {
  readonly dateAdded: Temporal.Instant;
  readonly dateModified: Temporal.Instant;
  readonly title: string | null;
  readonly url: string | null;
}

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
    const bound = { itemIDs: jsonList(chunk.rows.map((row) => row.itemID)) };
    if (chunk.details) {
      for (const row of yield* readRows(
        "attachment-details",
        attachmentDetails(bound),
      )) {
        result.get(row.itemID)!.details = {
          ...row,
          dateAdded: readTimestamp(row.dateAdded),
          dateModified: readTimestamp(row.dateModified),
          title: row.title === null ? null : String(row.title),
          url: row.url === null ? null : String(row.url),
        };
      }
    }
    if (chunk.tags) {
      for (const row of yield* readRows("attachment-tags", tagNames(bound)))
        result.get(row.itemID)!.tags!.push(row.name);
    }
    return result;
  });
}

export const readAttachmentRowCount = countInWindows(
  ({ libraryID, afterItemID }) =>
    Effect.map(
      readRows(
        "attachment-row-count",
        attachmentRowCount({ libraryID, ...itemIdWindow(afterItemID) }),
      ),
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

const FILE_TYPE = sql.raw(`case
    when c.linkMode = 3 then 'web'
    when c.contentType = 'application/pdf' then 'pdf'
    when c.contentType = 'application/epub+zip' then 'epub'
    when c.contentType in ('text/html', 'application/xhtml+xml') then 'web'
    else 'other' end`);
const LINK_MODE = sql.raw(
  "case c.linkMode when 0 then 'imported_file' when 1 then 'imported_url' when 2 then 'linked_file' when 3 then 'linked_url' end",
);

function leafCondition(
  leaf: Exclude<AttachmentCandidateLeaf, TagCandidateLeaf>,
  libraryID: number,
): Sql {
  switch (leaf.kind) {
    case "keys":
      return childHasKey(libraryID, leaf.keys);
    case "key":
      return childHasKey(libraryID, [leaf.value]);
    case "contentType":
      return sql`c.contentType = ${leaf.value}`;
    case "fileType":
      return sql`${FILE_TYPE} = ${leaf.value}`;
    case "linkMode":
      return sql`${LINK_MODE} = ${leaf.value}`;
  }
}

const CANDIDATES = sql.raw(
  "from itemAttachments as c join items as i on i.itemID = c.itemID",
);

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
  return yield* readChildCandidates({
    reader: "attachment-candidate-set",
    from: CANDIDATES,
    match: leaf.kind === "tag" ? leaf : leafCondition(leaf, libraryID),
    libraryID,
    limit,
    afterItemID,
  });
});
