import type { DatabaseSync } from "node:sqlite";

import { bulkItemKey } from "@zotlit/db-testing/scenario";

import type { QueryDataset } from "#dataset.ts";
import { ATTACHMENTS } from "#query-attachments.ts";
import { ITEMS } from "#query-items.ts";
import type { ItemQueryRequest } from "#request.ts";

export function seedPagedMarks(sqlite: DatabaseSync): void {
  const idOf = (key: string) =>
    (
      sqlite
        .prepare("select itemID from items where key = ? and libraryID = 1")
        .get(key) as { itemID: number }
    ).itemID;
  const typeID = (name: string) =>
    (
      sqlite
        .prepare("select itemTypeID from itemTypesCombined where typeName = ?")
        .get(name) as { itemTypeID: number }
    ).itemTypeID;
  const insertItem = sqlite.prepare(
    "insert into items (itemTypeID, libraryID, key) values (?, 1, ?)",
  );
  const book = Number(
    insertItem.run(typeID("attachment"), "PDF2BKPG").lastInsertRowid,
  );
  sqlite
    .prepare(
      "insert into itemAttachments (itemID, parentItemID, linkMode, contentType) values (?, ?, 0, 'application/pdf')",
    )
    .run(book, idOf("BK2MNTH2"));
  const insertMark = sqlite.prepare(
    `insert into itemAnnotations (itemID, parentItemID, type, text, sortIndex, position, isExternal) values (?, ?, 1, 'paged', ?, '{"pageIndex":0,"rects":[[0,0,1,1]]}', 0)`,
  );
  let mark = 0;
  for (const [attachment, count] of [
    [idOf("PDF2LINK"), 300],
    [idOf("PDF2LIVE"), 300],
    [book, 400],
  ] as const)
    for (let at = 0; at < count; at++, mark++)
      insertMark.run(
        Number(
          insertItem.run(
            typeID("annotation"),
            `PGM${bulkItemKey(mark).slice(3)}`,
          ).lastInsertRowid,
        ),
        attachment,
        `${String((at * 7) % 97).padStart(5, "0")}|000000|00000`,
      );
}

export const PAGED_MARK_QUERIES: readonly {
  readonly name: string;
  readonly dataset: QueryDataset;
  readonly request: Omit<ItemQueryRequest, "libraries">;
  readonly lengths: Readonly<Record<string, number>>;
}[] = [
  {
    name: "papers whose marks cross the ends of Relation List pages",
    dataset: ITEMS,
    request: {
      filter: "annotations.length > 0",
      fields: ["key", "annotations.length", "annotations[].key"],
    },
    lengths: { ART2FULL: 612, BK2MNTH2: 400 },
  },
  {
    name: "files whose marks cross the ends of Relation List pages",
    dataset: ATTACHMENTS,
    request: {
      filter: "annotations.length > 0",
      fields: ["key", "annotations.length", "annotations[].sortIndex"],
    },
    lengths: { PDF2LINK: 306, PDF2LIVE: 306, PDF2BKPG: 400 },
  },
];
