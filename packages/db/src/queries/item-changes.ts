import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { readDatabaseLayout } from "#layout/index.ts";

export interface ItemChangeMark {
  readonly modified: string;
  readonly versions: Readonly<Record<string, readonly [number, number]>>;
  readonly items: number;
  readonly lastItemID: number;
}

export interface ChangedItem {
  readonly key: string;
  readonly groupID: number | null;
}

export function changedItemsSince(
  db: ZoteroDatabase,
  before: ItemChangeMark | null,
  limit: number,
): { mark: ItemChangeMark; items: ChangedItem[] | null } {
  const clientVersion = readDatabaseLayout(db).has("items", "clientVersion")
    ? sql`i.clientVersion`
    : sql`0`;
  const rows = db.all<{
    libraryID: number;
    version: number;
    clientVersion: number;
    items: number;
    lastItemID: number;
    modified: string | null;
  }>(
    sql`select i.libraryID as libraryID, max(i.version) as version, max(${clientVersion}) as clientVersion,
      count(*) as items, max(i.itemID) as lastItemID, max(i.clientDateModified) as modified
      from items as i not indexed group by i.libraryID`,
  );
  const mark: ItemChangeMark = {
    modified: rows.reduce(
      (max, row) =>
        row.modified !== null && row.modified > max ? row.modified : max,
      "",
    ),
    versions: Object.fromEntries(
      rows.map((row) => [
        String(row.libraryID),
        [Number(row.version), Number(row.clientVersion)] as const,
      ]),
    ),
    items: rows.reduce((sum, row) => sum + Number(row.items), 0),
    lastItemID: rows.reduce(
      (max, row) => Math.max(max, Number(row.lastItemID)),
      0,
    ),
  };
  if (before === null) return { mark, items: null };
  const added = Number(
    db.get<{ added: number }>(
      sql`select count(*) as added from items where itemID > ${before.lastItemID}`,
    )?.added ?? 0,
  );
  if (mark.items !== before.items + added) return { mark, items: null };
  const changed = db.all<{
    key: string;
    parentKey: string | null;
    groupID: number | null;
  }>(
    sql`with m(libraryID, version, clientVersion) as materialized (
        select cast(key as integer), value ->> 0, value ->> 1 from json_each(${JSON.stringify(before.versions)}))
      select i.key as key, p.key as parentKey, g.groupID as groupID
      from items as i
      left join itemAttachments as a on a.itemID = i.itemID
      left join itemNotes as n on n.itemID = i.itemID
      left join items as p on p.itemID = coalesce(a.parentItemID, n.parentItemID)
      left join groups as g on g.libraryID = i.libraryID
      left join m on m.libraryID = i.libraryID
      where i.itemID > ${before.lastItemID} or i.clientDateModified >= ${before.modified}
        or i.version > coalesce(m.version, -1) or ${clientVersion} > coalesce(m.clientVersion, -1)
      limit ${limit + 1}`,
  );
  if (changed.length > limit) return { mark, items: null };
  return {
    mark,
    items: changed.flatMap(({ key, parentKey, groupID }) => {
      const group = groupID === null ? null : Number(groupID);
      return parentKey === null
        ? [{ key, groupID: group }]
        : [
            { key, groupID: group },
            { key: parentKey, groupID: group },
          ];
    }),
  };
}
