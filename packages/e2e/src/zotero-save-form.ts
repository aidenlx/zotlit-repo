import { DatabaseSync } from "node:sqlite";

export interface SavedTitle {
  readonly title: string;
  readonly dateModified: string | null;
  readonly clientDateModified: string | null;
}

export interface ItemRef {
  readonly libraryID: number;
  readonly key: string;
}

export function writeTitleAsZoteroSaves(
  databasePath: string,
  item: ItemRef,
  saved: SavedTitle,
): SavedTitle {
  using sqlite = new DatabaseSync(databasePath);
  const ref = { libraryID: item.libraryID, key: item.key };
  const before = sqlite
    .prepare(
      `select v.value as title, i.dateModified, i.clientDateModified from items as i
        join itemData as d on d.itemID = i.itemID
        and d.fieldID = (select fieldID from fieldsCombined where fieldName = 'title')
        join itemDataValues as v on v.valueID = d.valueID
        where i.libraryID = :libraryID and i.key = :key`,
    )
    .get(ref) as {
    title: string;
    dateModified: string | null;
    clientDateModified: string | null;
  };
  sqlite.exec("begin");
  sqlite
    .prepare(
      "insert into itemDataValues (value) values (?) on conflict (value) do nothing",
    )
    .run(saved.title);
  sqlite
    .prepare(
      `update itemData set valueID = (select valueID from itemDataValues where value = :title)
        where fieldID = (select fieldID from fieldsCombined where fieldName = 'title')
        and itemID = (select itemID from items where libraryID = :libraryID and key = :key)`,
    )
    .run({ ...ref, title: saved.title });
  sqlite
    .prepare(
      `update items set dateModified = coalesce(:dateModified, datetime('now'))
        where libraryID = :libraryID and key = :key`,
    )
    .run({ ...ref, dateModified: saved.dateModified });
  stampSave(sqlite, ref, saved.clientDateModified);
  sqlite.exec("commit");
  return before;
}

export function writeCommentAsZoteroSaves(
  databasePath: string,
  annotation: ItemRef,
  comment: string | null,
): string | null {
  using sqlite = new DatabaseSync(databasePath);
  const ref = { libraryID: annotation.libraryID, key: annotation.key };
  const before = sqlite
    .prepare(
      `select a.comment from itemAnnotations as a join items as i on i.itemID = a.itemID
        where i.libraryID = :libraryID and i.key = :key`,
    )
    .get(ref) as { comment: string | null };
  sqlite.exec("begin");
  sqlite
    .prepare(
      `update itemAnnotations set comment = :comment
        where itemID = (select itemID from items where libraryID = :libraryID and key = :key)`,
    )
    .run({ ...ref, comment });
  sqlite
    .prepare(
      "update items set dateModified = datetime('now') where libraryID = :libraryID and key = :key",
    )
    .run(ref);
  stampSave(sqlite, ref, null);
  sqlite.exec("commit");
  return before.comment;
}

export function writeLastReadAsZoteroSaves(
  databasePath: string,
  attachment: ItemRef,
  lastRead: number | null,
): number | null {
  using sqlite = new DatabaseSync(databasePath);
  const ref = { libraryID: attachment.libraryID, key: attachment.key };
  const before = sqlite
    .prepare(
      `select a.lastRead from itemAttachments as a join items as i on i.itemID = a.itemID
        where i.libraryID = :libraryID and i.key = :key`,
    )
    .get(ref) as { lastRead: number | null };
  sqlite.exec("begin");
  sqlite
    .prepare(
      `update itemAttachments set lastRead = :lastRead
        where itemID = (select itemID from items where libraryID = :libraryID and key = :key)`,
    )
    .run({ ...ref, lastRead });
  stampSave(sqlite, ref, null);
  sqlite.exec("commit");
  return before.lastRead;
}

function stampSave(
  sqlite: DatabaseSync,
  ref: ItemRef,
  clientDateModified: string | null,
): void {
  sqlite
    .prepare(
      "update libraries set clientVersion = clientVersion + 1 where libraryID = :libraryID",
    )
    .run({ libraryID: ref.libraryID });
  sqlite
    .prepare(
      `update items set clientVersion = (select clientVersion from libraries where libraryID = items.libraryID),
        clientDateModified = coalesce(:clientDateModified, datetime('now')), synced = 0
        where libraryID = :libraryID and key = :key`,
    )
    .run({ libraryID: ref.libraryID, key: ref.key, clientDateModified });
}
