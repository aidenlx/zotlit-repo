import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { defineQuery } from "./_shared.ts";

type Source =
  | {
      readonly kind: "note-bodies" | "annotation-keys";
      readonly libraryID: number;
      readonly keys: readonly string[];
    }
  | {
      readonly kind: "note-refs" | "child-notes" | "attachment-annotations";
      readonly ids: readonly number[];
    };

const sizeQuery = defineQuery<{ entries: string; libraryID: number }>()((
  db,
  { placeholder },
  { kind }: { kind: Source["kind"] },
) => {
  const annotations =
    kind === "attachment-annotations" || kind === "annotation-keys";
  const table = sql.identifier(annotations ? "itemAnnotations" : "itemNotes");
  const fields = annotations
    ? [
        "text",
        "comment",
        "position",
        "sortIndex",
        "color",
        "pageLabel",
        "authorName",
      ]
    : kind === "note-bodies"
      ? ["title", "note"]
      : ["title"];
  const bytes = fields.map(
    (field) =>
      sql`coalesce(length(cast(h.${sql.identifier(field)} as blob)),0)`,
  );
  const entries = sql`(select value from json_each(${placeholder("entries")}))`;
  const selected =
    kind === "note-bodies" || kind === "annotation-keys"
      ? sql`i.libraryID=${placeholder("libraryID")} and i.key in ${entries}`
      : sql`h.${sql.identifier(kind === "note-refs" ? "itemID" : "parentItemID")} in ${entries}`;
  const tags = annotations
    ? sql`+ (select coalesce(sum(512 + 16*coalesce(length(cast(t.name as blob)),0)),0)
      from itemTags it join tags t on t.tagID=it.tagID where it.itemID=h.itemID)`
    : sql``;
  return db
    .select({
      n: sql<number>`coalesce(sum(2048 + 16*(${sql.join(bytes, sql`+`)}) ${tags}),0)`,
    })
    .from(sql`${table} h join items i on i.itemID=h.itemID`)
    .where(
      sql`${selected} ${kind === "note-refs" ? sql`` : sql`and not exists (select 1 from deletedItems d where d.itemID=i.itemID)`}`,
    );
});

export function hydrationReadBytes(db: ZoteroDatabase, source: Source): number {
  const row = sizeQuery.prepared(db, { kind: source.kind }).get({
    entries: JSON.stringify("keys" in source ? source.keys : source.ids),
    libraryID: "libraryID" in source ? source.libraryID : 0,
  });
  return Number(row!.n);
}
