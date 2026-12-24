import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "@zotlit/sqlite";

import { djb2a } from "@zotlit/protocol";

import { zoteroActivity } from "#queries/index-items.ts";
import type { RemoteLibrary } from "#replica/sync-store.ts";
import { list } from "#replica/writer.ts";
import { hasTable } from "#search/index-tables.ts";

export const BUILD_TABLES = [
  "replicaBuildSearch",
  "replicaBuildMembers",
  "replicaBuildActivity",
  "replicaBuildHolders",
] as const;

export type ReplicaRule =
  | "pass-has-target"
  | "idle-has-no-pass"
  | "setting-of-personal-library"
  | "account-differs"
  | "pass-is-listed"
  | "value-has-one-link"
  | "creator-has-one-link"
  | "link-has-value"
  | "link-has-creator"
  | "tag-has-link"
  | "row-has-parent"
  | "collection-is-not-own-ancestor"
  | "pending-is-newer"
  | "pending-parent-is-absent"
  | "complete-has-no-build-table"
  | "complete-has-no-pass"
  | "complete-has-no-account"
  | "complete-records-language";

export interface ReplicaViolation {
  readonly rule: ReplicaRule;
  readonly library: RemoteLibrary | null;
  readonly key?: string;
}

export interface ReplicaCheckOptions {
  readonly complete?: boolean;
  readonly listed?: readonly RemoteLibrary[];
  readonly inPass?: boolean;
}

export const LINKS = [
  ["items", "libraryID", "libraries", "libraryID"],
  ["collections", "libraryID", "libraries", "libraryID"],
  ["collections", "parentCollectionID", "collections", "collectionID"],
  ["groups", "libraryID", "libraries", "libraryID"],
  ["itemData", "itemID", "items", "itemID"],
  ["itemCreators", "itemID", "items", "itemID"],
  ["itemTags", "itemID", "items", "itemID"],
  ["itemTags", "tagID", "tags", "tagID"],
  ["itemRelations", "itemID", "items", "itemID"],
  ["itemRelations", "predicateID", "relationPredicates", "predicateID"],
  ["itemNotes", "itemID", "items", "itemID"],
  ["itemNotes", "parentItemID", "items", "itemID"],
  ["itemAttachments", "itemID", "items", "itemID"],
  ["itemAttachments", "parentItemID", "items", "itemID"],
  ["replicaFileSizes", "itemID", "itemAttachments", "itemID"],
  ["itemAnnotations", "itemID", "items", "itemID"],
  ["itemAnnotations", "parentItemID", "items", "itemID"],
  ["deletedItems", "itemID", "items", "itemID"],
  ["groupItems", "itemID", "items", "itemID"],
  ["collectionItems", "itemID", "items", "itemID"],
  ["collectionItems", "collectionID", "collections", "collectionID"],
  ["deletedCollections", "collectionID", "collections", "collectionID"],
  ["itemIndexItems", "itemID", "items", "itemID"],
  ["replicaBuildSearch", "itemID", "items", "itemID"],
  ["replicaBuildMembers", "itemID", "items", "itemID"],
  ["replicaBuildMembers", "collectionID", "collections", "collectionID"],
] as const;

function orphans(db: ZoteroDatabase): ReplicaViolation[] {
  const links = LINKS.filter(([table]) => hasTable(db, table));
  if (links.length === 0) return [];
  return db
    .all(
      sql<{ key: string }>`${sql.join(
        links.map(
          ([table, column, parent, key]) =>
            sql`select ${`${table}.${column}=`} || c.${sql.identifier(column)} as key
              from ${sql.identifier(table)} as c where c.${sql.identifier(column)} is not null
              and not exists (select 1 from ${sql.identifier(parent)} as p where p.${sql.identifier(key)} = c.${sql.identifier(column)})`,
        ),
        " union all ",
      )}`,
    )
    .map((row) => ({ rule: "row-has-parent", library: null, key: row.key }));
}

export function replicaViolations(
  db: ZoteroDatabase,
  { complete = false, listed, inPass = false }: ReplicaCheckOptions = {},
): ReplicaViolation[] {
  const done = complete ? 1 : 0;
  const settled = inPass ? 0 : 1;
  const downloaded = listed === undefined ? 0 : 1;
  const buildTables = db
    .all<{ name: string }>(
      sql`select name from sqlite_schema where type = 'table' and name in ${list(BUILD_TABLES)}`,
    )
    .map((row) => row.name);
  return [
    ...(complete
      ? buildTables.map(
          (name): ReplicaViolation => ({
            rule: "complete-has-no-build-table",
            library: null,
            key: name,
          }),
        )
      : []),
    ...db
      .all<{
        rule: ReplicaRule;
        libraryType: "user" | "group" | null;
        remoteID: number | null;
        key: string | null;
      }>(
        sql`with recursive reach(start, node) as (
            select collectionID, parentCollectionID from collections where parentCollectionID is not null
            union select r.start, x.parentCollectionID from reach as r join collections as x on x.collectionID = r.node
              where x.parentCollectionID is not null)
          select 'pass-has-target' as rule, libraryType, remoteID, null as key
            from replicaSyncLibraries where state in ('downloading', 'complete')
              and (targetVersion is null or targetNotesAccess is null)
          union all select 'idle-has-no-pass', libraryType, remoteID, null
            from replicaSyncLibraries where state = 'idle'
              and (targetVersion is not null or targetNotesAccess is not null)
          union all select 'setting-of-personal-library', libraryType, remoteID, key
            from replicaSyncSettings where libraryType != 'user'
          union all select 'account-differs', null, null, null
            from replicaSyncAccount a
            where a.userID = (select value from settings where setting = 'account' and key = 'userID')
              and a.username = (select cast(value as text) from settings where setting = 'account' and key = 'username')
          union all select 'pass-is-listed', libraryType, remoteID, null
            from replicaSyncLibraries l where ${downloaded} and state in ('downloading', 'complete')
              and not exists (
                select 1 from json_each(${JSON.stringify((listed ?? []).map(({ type, id }) => [type, id]))}) as j
                where j.value ->> 0 = l.libraryType and j.value ->> 1 = l.remoteID)
          union all select 'value-has-one-link', null, null, v.valueID
            from itemDataValues v where (select count(*) from itemData d where d.valueID = v.valueID) != 1
          union all select 'creator-has-one-link', null, null, c.creatorID
            from creators c where (select count(*) from itemCreators l where l.creatorID = c.creatorID) != 1
          union all select 'link-has-value', null, null, d.itemID
            from itemData d where not exists (select 1 from itemDataValues v where v.valueID = d.valueID)
          union all select 'link-has-creator', null, null, l.itemID
            from itemCreators l where not exists (select 1 from creators c where c.creatorID = l.creatorID)
          union all select 'collection-is-not-own-ancestor', null, null, c.key
            from collections c where ${settled} and exists (
              with recursive up(node) as (
                select c.parentCollectionID union select p.parentCollectionID from up join collections p on p.collectionID = up.node
                  where p.parentCollectionID is not null)
              select 1 from up where node = c.collectionID)
          union all select 'tag-has-link', null, null, t.name
            from tags t where not exists (select 1 from itemTags l where l.tagID = t.tagID)
          union all select 'pending-is-newer', null, null, p.key
            from replicaPending p where p.objectType = 'item'
              and exists (select 1 from items i where i.libraryID = p.libraryID and i.key = p.key and i.version >= p.json ->> 'version')
          union all select 'pending-parent-is-absent', null, null, p.key
            from replicaPending p where exists (select 1 from items i where i.libraryID = p.libraryID and i.key = p.parentKey and p.objectType = 'item')
              or exists (select 1 from collections c where c.libraryID = p.libraryID and c.key = p.parentKey and p.objectType = 'collection'
                and ${settled} and c.key != p.key
                and not exists (select 1 from collections s join reach r on r.node = s.collectionID
                  where s.libraryID = p.libraryID and s.key = p.key and r.start = c.collectionID))
          union all select 'complete-has-no-pass', libraryType, remoteID, null
            from replicaSyncLibraries where ${done} and state = 'complete'
          union all select 'complete-has-no-account', null, null, null
            from replicaSyncAccount where ${done}
          union all select 'complete-records-language', null, null, null
            where ${done} and not exists (select 1 from replicaSyncMeta where key = 'zoteroLocale')
          order by rule, libraryType, remoteID, key`,
      )
      .map(({ rule, libraryType, remoteID, key }) => ({
        rule,
        library:
          libraryType === null
            ? null
            : { type: libraryType, id: remoteID! },
        ...(key === null ? {} : { key: String(key) }),
      })),
    ...orphans(db),
  ];
}

export function activityApartFromZotero(
  db: ZoteroDatabase,
): { key: string; activity: number | null; zotero: number | null }[] {
  const zotero = zoteroActivity(sql.raw("i"));
  return db.all(
    sql`select i.key, k.activity, ${zotero} as zotero
      from itemIndexItems as k join items as i on i.itemID = k.itemID
      where k.activity is not ${zotero}`,
  );
}

export function replicaDigest(db: ZoteroDatabase): Record<string, number> {
  const rows = (query: ReturnType<typeof sql>) =>
    djb2a(
      JSON.stringify(
        db
          .all(query)
          .map((row) =>
            JSON.stringify(row, (_, value: unknown) =>
              typeof value === "bigint" ? String(value) : value,
            ),
          )
          .toSorted(),
      ),
    );
  const tables = db.all<{ name: string; virtual: number }>(
    sql`select name, sql like 'create virtual%' as virtual from sqlite_schema
      where type = 'table' and name not like 'sqlite%' order by name`,
  );
  return Object.fromEntries(
    tables.map(({ name, virtual }) => [
      name,
      rows(
        Number(virtual) === 1
          ? sql`select rowid, * from ${sql.identifier(name)}`
          : sql`select * from ${sql.identifier(name)}`,
      ),
    ]),
  );
}
