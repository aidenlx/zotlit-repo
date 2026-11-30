import { sql } from "drizzle-orm";

import type { ZoteroDatabase } from "@zotlit/db";

const INTERNED: Readonly<Record<string, string>> = {
  itemID: "select itemID as id, key as name from items",
  parentItemID: "select itemID as id, key as name from items",
  collectionID: "select collectionID as id, key as name from collections",
  parentCollectionID: "select collectionID as id, key as name from collections",
  libraryID:
    "select l.libraryID as id, coalesce('group:' || g.groupID, l.type) as name from libraries l left join groups g using (libraryID)",
  valueID: "select valueID as id, value as name from itemDataValues",
  creatorID:
    "select creatorID as id, firstName || '|' || lastName || '|' || fieldMode as name from creators",
  tagID: "select tagID as id, name from tags",
  predicateID:
    "select predicateID as id, predicate as name from relationPredicates",
};

export function ranked(lines: readonly string[]): string[] {
  const rows = lines.map(
    (line) =>
      JSON.parse(line) as {
        collectionID: string;
        itemID: string;
        orderIndex: number;
      },
  );
  return rows
    .map((row) =>
      JSON.stringify({
        ...row,
        orderIndex: rows.filter(
          (other) =>
            other.collectionID === row.collectionID &&
            other.orderIndex < row.orderIndex,
        ).length,
      }),
    )
    .sort();
}

export function replicaRows(db: ZoteroDatabase): Record<string, string[]> {
  const names = Object.fromEntries(
    Object.entries(INTERNED).map(([column, query]) => [
      column,
      new Map(
        db
          .all<{ id: number; name: string }>(sql.raw(query))
          .map((row) => [Number(row.id), row.name]),
      ),
    ]),
  );
  const tables = db
    .all<{ name: string }>(
      sql`select name from sqlite_master where type = 'table'
        and name not like 'replicaSync%' and name not like 'sqlite_%'
        and name != 'relationPredicates' order by name`,
    )
    .map((row) => row.name);
  return Object.fromEntries(
    tables.map((table) => [
      table,
      db
        .all<Record<string, unknown>>(
          sql`select * from ${sql.identifier(table)}`,
        )
        .filter((row) => !(table === "settings" && row.key === "localUserKey"))
        .map((row) =>
          JSON.stringify(
            Object.fromEntries(
              Object.entries(row).map(([column, value]) => [
                column,
                value === null || !(column in names)
                  ? value
                  : (names[column]!.get(Number(value)) ??
                    `missing:${typeof value === "string" ? value : Number(value)}`),
              ]),
            ),
          ),
        )
        .sort(),
    ]),
  );
}


export function libraryRows(db: ZoteroDatabase): Record<string, string[]> {
  const rows = replicaRows(db);
  return { ...rows, collectionItems: ranked(rows["collectionItems"] ?? []) };
}
