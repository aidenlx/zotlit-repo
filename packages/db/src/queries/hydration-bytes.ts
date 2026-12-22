import type { ZoteroDatabase } from "#client/database.ts";

import { sql } from "@zotlit/sqlite";

import { jsonList } from "./_shared.ts";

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

const ANNOTATION_FIELDS = [
  "text",
  "comment",
  "position",
  "sortIndex",
  "color",
  "pageLabel",
  "authorName",
];

export function hydrationReadBytes(db: ZoteroDatabase, source: Source): number {
  const { kind } = source;
  const annotations =
    kind === "attachment-annotations" || kind === "annotation-keys";
  const fields = annotations
    ? ANNOTATION_FIELDS
    : kind === "note-bodies"
      ? ["title", "note"]
      : ["title"];
  const bytes = fields.map(
    (field) => `coalesce(length(cast(h.${field} as blob)), 0)`,
  );
  const tags = annotations
    ? sql`+ (select coalesce(sum(512 + 16 * coalesce(length(cast(t.name as blob)), 0)), 0)
      from itemTags as it join tags as t on t.tagID = it.tagID where it.itemID = h.itemID)`
    : sql``;
  const selected =
    "keys" in source
      ? sql`i.libraryID = ${source.libraryID} and i.key in (select value from json_each(${jsonList(source.keys)}))`
      : sql`h.${sql.raw(kind === "note-refs" ? "itemID" : "parentItemID")} in (select value from json_each(${jsonList(source.ids)}))`;
  const live =
    kind === "note-refs"
      ? sql``
      : sql`and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)`;
  return db.get<{ bytes: number }>(
    sql`select coalesce(sum(2048 + 16 * (${sql.raw(bytes.join(" + "))}) ${tags}), 0) as bytes
    from ${sql.raw(annotations ? "itemAnnotations" : "itemNotes")} as h join items as i on i.itemID = h.itemID
    where ${selected} ${live}`,
  )!.bytes;
}
