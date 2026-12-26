import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";
import type { Sql } from "@zotlit/sqlite";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readItemIDs } from "./database.ts";
import { SCAN_PAGE_SIZE } from "./scan-page.ts";
import { papersWithAnnotations } from "./sql/papersWithAnnotations.sql";
import { papersWithAttachments } from "./sql/papersWithAttachments.sql";
import { papersWithColors } from "./sql/papersWithColors.sql";
import { papersWithNotes } from "./sql/papersWithNotes.sql";

import { annotationColorsForName } from "#lib/zt-color.ts";
import { jsonList } from "#queries/_shared.ts";

const statements = {
  attachments: papersWithAttachments,
  annotations: papersWithAnnotations,
  notes: papersWithNotes,
};

export type ChildRelation = keyof typeof statements;

/** The colors that an annotation can have to pass a test: `stored` as Zotero stores them, and the names of `annotationColorToName`. */
export interface AnnotationColors {
  readonly stored: readonly string[];
  readonly names: readonly string[];
}

/** The papers of `itemIDs` whose Relation List has an element. Pass only visible papers: the read does not check them. */
export const readNonEmptyRelation = (
  relation: ChildRelation,
  itemIDs: readonly number[],
) => papersIn(itemIDs, (chunk) => statements[relation]({ itemIDs: chunk }));

/** The papers of `itemIDs` with an annotation in one of the colors. Pass only visible papers: the read does not check them. */
export const readPapersWithColors = (
  { stored, names }: AnnotationColors,
  itemIDs: readonly number[],
) =>
  papersIn(itemIDs, (chunk) =>
    papersWithColors({
      itemIDs: chunk,
      stored: jsonList(stored),
      named: jsonList(names.flatMap(annotationColorsForName)),
    }),
  );

function papersIn(
  itemIDs: readonly number[],
  statement: (itemIDs: string) => Sql<{ itemID: number }>,
): Effect.Effect<ReadonlySet<number>, ItemQueryReaderError, ItemQueryDatabase> {
  if (itemIDs.length > SCAN_PAGE_SIZE)
    return cannotFail(
      `Item Query tests a Relation List for at most ${SCAN_PAGE_SIZE} papers`,
      new RangeError("A relation test holds at most 500 parent IDs."),
    );
  if (itemIDs.length === 0) return Effect.succeed(new Set());
  return Effect.map(
    readItemIDs("nonempty-relation", statement(jsonList(itemIDs))),
    (papers) => new Set(papers),
  );
}
