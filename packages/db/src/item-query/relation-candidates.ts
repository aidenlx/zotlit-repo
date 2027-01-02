import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import { readItemIDs, readRows } from "./database.ts";
import { SCAN_PAGE_SIZE } from "./scan-page.ts";
import { relationAnnotations } from "./sql/relationAnnotations.sql";
import { relationAttachments } from "./sql/relationAttachments.sql";

import { jsonList } from "#queries/_shared.ts";

export type CandidateRelation =
  | "item-attachments"
  | "item-annotations"
  | "attachment-annotations";

export function readRelationCandidateSet(chunk: {
  relation: CandidateRelation;
  libraryID: number;
  itemIDs: readonly number[];
}) {
  const { relation, libraryID } = chunk;
  if (chunk.itemIDs.length > SCAN_PAGE_SIZE)
    return cannotFail(
      `Item Query reads relation candidates in chunks of at most ${SCAN_PAGE_SIZE} IDs`,
      new RangeError("A relation candidate chunk holds at most 500 IDs."),
    );
  if (chunk.itemIDs.length === 0) return Effect.succeed([] as number[]);
  const params = { libraryID, itemIDs: jsonList(chunk.itemIDs) };
  if (relation === "item-attachments")
    return readItemIDs("relation-candidate-set", relationAttachments(params));
  const column =
    relation === "item-annotations" ? "topLevelItemID" : "attachmentID";
  return Effect.map(
    readRows("relation-candidate-set", relationAnnotations(params)),
    (rows) => [...new Set(rows.map((row) => row[column]))],
  );
}
