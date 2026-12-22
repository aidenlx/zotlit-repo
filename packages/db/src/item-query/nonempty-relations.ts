import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readItemIDs } from "./database.ts";
import { SCAN_PAGE_SIZE } from "./scan-page.ts";
import { papersWithAnnotations } from "./sql/papersWithAnnotations.sql";
import { papersWithAttachments } from "./sql/papersWithAttachments.sql";
import { papersWithNotes } from "./sql/papersWithNotes.sql";

import { jsonList } from "#queries/_shared.ts";

const statements = {
  attachments: papersWithAttachments,
  annotations: papersWithAnnotations,
  notes: papersWithNotes,
};

export type ChildRelation = keyof typeof statements;

/** The papers of `itemIDs` whose Relation List has an element. Pass only visible papers: the read does not check them. */
export function readNonEmptyRelation(
  relation: ChildRelation,
  itemIDs: readonly number[],
): Effect.Effect<ReadonlySet<number>, ItemQueryReaderError, ItemQueryDatabase> {
  if (itemIDs.length > SCAN_PAGE_SIZE)
    return cannotFail(
      `Item Query tests a Relation List for at most ${SCAN_PAGE_SIZE} papers`,
      new RangeError("A relation test holds at most 500 parent IDs."),
    );
  if (itemIDs.length === 0) return Effect.succeed(new Set());
  return Effect.map(
    readItemIDs(
      "nonempty-relation",
      statements[relation]({ itemIDs: jsonList(itemIDs) }),
    ),
    (papers) => new Set(papers),
  );
}
