import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";

import { candidateTag } from "./candidate-predicates.ts";
import { defineStatement } from "./database.ts";

import {
  itemAnnotations,
  itemAttachments,
  itemNotes,
  items,
  itemTags,
} from "#drizzle/schema.ts";

const taggedPapersStatement = defineStatement<{
  name: string;
  limit: number;
}>("tagged-paper-candidate-set")((db, { placeholder }) =>
  db
    .select({
      libraryID: items.libraryID,
      paperID: sql`coalesce(
        (select ${itemAttachments.parentItemID} from ${itemAnnotations}
          join ${itemAttachments} on ${itemAttachments.itemID} = ${itemAnnotations.parentItemID}
          where ${itemAnnotations.itemID} = ${itemTags.itemID}),
        (select ${itemAttachments.parentItemID} from ${itemAttachments} where ${itemAttachments.itemID} = ${itemTags.itemID}),
        (select ${itemNotes.parentItemID} from ${itemNotes} where ${itemNotes.itemID} = ${itemTags.itemID}),
        ${itemTags.itemID})`.mapWith(Number),
    })
    .from(itemTags)
    .innerJoin(items, eq(items.itemID, itemTags.itemID))
    .where(candidateTag(db, placeholder("name")))
    .limit(placeholder("limit")),
);

/** The papers of the Library that have the tag, or have it on an attachment, an annotation or a note; a record below no paper stands for itself. Null when more than `budget` records of all the Libraries have the tag. */
export const readTaggedPapers = Effect.fnUntraced(function* ({
  libraryID,
  name,
  budget,
}: {
  readonly libraryID: number;
  readonly name: string;
  readonly budget: number;
}) {
  const rows = yield* taggedPapersStatement.all({ name, limit: budget + 1 });
  if (rows.length > budget) return null;
  return [
    ...new Set(
      rows.flatMap((row) => (row.libraryID === libraryID ? [row.paperID] : [])),
    ),
  ];
});
