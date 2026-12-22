import type { ZoteroDatabase } from "#client/database.ts";

import { changedItems } from "./sql/changedItems.sql";
import { itemMarks } from "./sql/itemMarks.sql";
import { itemsAdded } from "./sql/itemsAdded.sql";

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
  const rows = db.all(itemMarks());
  const mark: ItemChangeMark = {
    modified: rows.reduce(
      (max, row) => (row.modified > max ? row.modified : max),
      "",
    ),
    versions: Object.fromEntries(
      rows.map((row) => [row.libraryID, [row.version, row.clientVersion]]),
    ),
    items: rows.reduce((sum, row) => sum + row.items, 0),
    lastItemID: rows.reduce((max, row) => Math.max(max, row.lastItemID), 0),
  };
  if (before === null) return { mark, items: null };
  const { lastItemID, modified } = before;
  const { added } = db.get(itemsAdded({ lastItemID }))!;
  if (mark.items !== before.items + added) return { mark, items: null };
  const changed = db.all(
    changedItems({
      versions: JSON.stringify(before.versions),
      lastItemID,
      modified,
      limit: limit + 1,
    }),
  );
  if (changed.length > limit) return { mark, items: null };
  return {
    mark,
    items: changed.flatMap(({ key, parentKey, groupID }) =>
      parentKey === null
        ? [{ key, groupID }]
        : [
            { key, groupID },
            { key: parentKey, groupID },
          ],
    ),
  };
}
