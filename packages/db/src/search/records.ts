import type { ZoteroDatabase } from "#client/database.ts";

import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import { createMissingKeyIndex } from "./index-tables.ts";
import {
  anyIndexedItem,
  indexedItemCount,
  pendingItemCount,
} from "./sql/queries.gen.ts";
import { writeUnits } from "./units.ts";

import { CHILD_ITEM_TYPES } from "#lib/item-types.ts";
import { INDEXED_FIELD_NAMES, zoteroActivity } from "#queries/index-items.ts";

const names = sql.raw(
  INDEXED_FIELD_NAMES.map((name) => `'${name}'`).join(", "),
);

export const childTypes = sql.raw(
  CHILD_ITEM_TYPES.map((name) => `'${name}'`).join(", "),
);

export function renewSearchFieldSnapshot(db: ZoteroDatabase): void {
  db.run(`create temp table if not exists searchFieldNames (
    itemTypeID integer not null,
    name text not null,
    fieldID integer not null,
    primary key (itemTypeID, name, fieldID)) without rowid`);
  db.run("delete from temp.searchFieldNames");
  db.run(sql`insert or ignore into temp.searchFieldNames
    select m.itemTypeID, b.fieldName, m.fieldID from baseFieldMappingsCombined as m
    join fieldsCombined as b on b.fieldID = m.baseFieldID
    where b.fieldName in (${names})`);
  db.run(sql`insert or ignore into temp.searchFieldNames
    select t.itemTypeID, f.fieldName, f.fieldID from itemTypesCombined as t
    join fieldsCombined as f where f.fieldName in (${names}) and f.custom = 0
    and not exists (select 1 from temp.searchFieldNames as x
      where x.itemTypeID = t.itemTypeID and x.fieldID = f.fieldID)`);
  db.run(
    "create temp table if not exists searchBatch (itemID integer primary key)",
  );
  db.run(
    "create temp table if not exists searchNamed (itemID integer primary key)",
  );
  db.run(`create temp table if not exists searchRecords (
    itemID integer primary key,
    libraryID, key, modified, title, shortTitle, creators, venue, year, citationKey, activity)`);
}

function startBatch(db: ZoteroDatabase): void {
  if (
    db.get(
      "select 1 from sqlite_temp_master where type = 'table' and name = 'searchFieldNames'",
    ) === undefined
  )
    renewSearchFieldSnapshot(db);
}

const field = (name: (typeof INDEXED_FIELD_NAMES)[number]) =>
  sql.raw(
    `(select v.value from temp.searchFieldNames as f
      cross join itemData as d on d.itemID = i.itemID and d.fieldID = f.fieldID
      cross join itemDataValues as v on v.valueID = d.valueID
      where f.itemTypeID = i.itemTypeID and f.name = '${name}'
      order by f.fieldID desc limit 1)`,
  );

const batch = sql`(select itemID from temp.searchBatch)`;

const RECORD_BYTES_PER_ROW = sql.raw("1024.0");

const CREATOR_BYTES = sql.raw("32");

const recordBytes = (itemID: Sql) =>
  sql`((select coalesce(sum(coalesce(octet_length(c.firstName), 0) + coalesce(octet_length(c.lastName), 0) + ${CREATOR_BYTES}), 0)
      from itemCreators as ic cross join creators as c on c.creatorID = ic.creatorID where ic.itemID = ${itemID})
    + (select coalesce(sum(octet_length(v.value)), 0)
      from itemData as d cross join itemDataValues as v on v.valueID = d.valueID
      where d.itemID = ${itemID} and +d.fieldID in (select fieldID from temp.searchFieldNames)))`;

const rowsOf = (itemID: Sql) =>
  sql`max(1, ${recordBytes(itemID)} / ${RECORD_BYTES_PER_ROW})`;

function takeBatch(db: ZoteroDatabase, queue: Sql, rows: number): number {
  db.run("delete from temp.searchBatch");
  db.run(sql`with recursive taken (itemID, spent, count) as (
      select f.itemID, ${rowsOf(sql`f.itemID`)}, 1 from (select itemID from ${queue} order by itemID limit 1) as f
      union all
      select q.itemID, t.spent + ${rowsOf(sql`q.itemID`)}, t.count + 1
      from taken as t cross join ${queue} as q
        on q.itemID = (select min(itemID) from ${queue} where itemID > t.itemID)
      where t.spent < ${rows} and t.count < ${rows})
    insert into temp.searchBatch select itemID from taken`);
  return db.get<{ count: number }>(
    "select count(*) as count from temp.searchBatch",
  )!.count;
}

function writeRecords(db: ZoteroDatabase): void {
  db.run("delete from temp.searchRecords");
  db.run(sql`insert into temp.searchRecords
    select r.itemID, r.libraryID, r.key, r.modified, r.title, r.shortTitle,
      coalesce((select group_concat(zot_name(c.firstName, c.lastName, c.fieldMode, r.language), '; ' order by ic.orderIndex)
        from itemCreators as ic join creators as c on c.creatorID = ic.creatorID
        where ic.itemID = r.itemID), ''),
      concat_ws('; ', nullif(r.publicationTitle, ''), nullif(r.court, '')),
      zot_year(r.date), zot_fold(r.citationKey), r.activity
    from (select i.itemID, i.libraryID, i.key, i.dateModified as modified,
        ${zoteroActivity(sql.raw("i"))} as activity,
        coalesce(${field("title")}, '') as title,
        coalesce(${field("shortTitle")}, '') as shortTitle,
        ${field("publicationTitle")} as publicationTitle,
        ${field("court")} as court,
        coalesce(${field("citationKey")}, '') as citationKey,
        ${field("date")} as date,
        ${field("language")} as language
      from temp.searchBatch as b cross join items as i on i.itemID = b.itemID
      where exists (select 1 from libraries as l where l.libraryID = i.libraryID and l.type in ('user', 'group'))
        and not exists (select 1 from itemTypesCombined as t where t.itemTypeID = i.itemTypeID and t.typeName in (${childTypes}))
        and not exists (select 1 from deletedItems as x where x.itemID = i.itemID)) as r`);
  const gone = sql`(select itemID from itemIndexItems where itemID in ${batch}
    and itemID not in (select itemID from temp.searchRecords))`;
  db.run(sql`delete from itemIndex where rowid in ${gone}`);
  db.run(sql`delete from itemIndexItems where itemID in ${gone}`);
  db.run(sql`update itemIndexItems set modified = r.modified, activity = r.activity from temp.searchRecords as r
    where itemIndexItems.itemID in (select itemID from temp.searchRecords)
    and itemIndexItems.itemID = r.itemID
    and (itemIndexItems.modified is not r.modified or itemIndexItems.activity is not r.activity)`);
  db.run(sql`delete from temp.searchRecords where itemID in (select r.itemID
    from temp.searchRecords as r
    cross join itemIndexItems as d on d.itemID = r.itemID
    cross join itemIndex as s on s.rowid = r.itemID
    where d.libraryID is r.libraryID and d.key is r.key and d.citationKey is r.citationKey
    and s.title is r.title and s.shortTitle is r.shortTitle and s.creators is r.creators
    and s.venue is r.venue and s.year is r.year)`);
  const changed = sql`(select itemID from temp.searchRecords)`;
  db.run(sql`delete from itemIndex where rowid in ${changed}`);
  db.run(sql`update itemIndexItems set libraryID = r.libraryID, key = r.key from temp.searchRecords as r
    where itemIndexItems.itemID in ${changed} and itemIndexItems.itemID = r.itemID
    and (itemIndexItems.libraryID is not r.libraryID or itemIndexItems.key is not r.key)`);
  db.run(sql`update itemIndexItems set citationKey = r.citationKey from temp.searchRecords as r
    where itemIndexItems.itemID in ${changed} and itemIndexItems.itemID = r.itemID
    and itemIndexItems.citationKey is not r.citationKey`);
  db.run(sql`insert into itemIndex (rowid, title, shortTitle, creators, venue, year)
    select itemID, title, shortTitle, creators, venue, year from temp.searchRecords`);
  db.run(sql`insert into itemIndexItems (itemID, libraryID, key, citationKey, modified, activity)
    select r.itemID, r.libraryID, r.key, r.citationKey, r.modified, r.activity from temp.searchRecords as r
    where not exists (select 1 from itemIndexItems as d where d.itemID = r.itemID)`);
  db.run(sql`delete from itemIndexPending where itemID in ${batch}`);
}

function writeBatch(db: ZoteroDatabase): void {
  writeRecords(db);
  writeUnits(db, batch);
}

export function hasSearchRecords(db: ZoteroDatabase): boolean {
  return db.get(anyIndexedItem()) !== undefined;
}

export const countIndexedItems = (db: ZoteroDatabase): number =>
  db.get(indexedItemCount())!.count;

export const countPendingSearchRecords = (db: ZoteroDatabase): number =>
  db.get(pendingItemCount())!.count;

const named = sql.raw("temp.searchNamed");

export function writeSearchRecords(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): void {
  if (itemIDs.length === 0) return;
  startBatch(db);
  db.run("delete from temp.searchNamed");
  db.run(
    sql`insert into temp.searchNamed select value from json_each(${JSON.stringify(itemIDs)})`,
  );
  while (takeBatch(db, named, itemIDs.length) > 0) {
    writeBatch(db);
    db.run(sql`delete from temp.searchNamed where itemID in ${batch}`);
  }
}

const pending = sql.raw("itemIndexPending");

function writePending(
  db: ZoteroDatabase,
  rows: number,
  write: (db: ZoteroDatabase) => void,
): number {
  startBatch(db);
  const taken = takeBatch(db, pending, rows);
  if (taken === 0) return createMissingKeyIndex(db) ? 1 : 0;
  write(db);
  return taken;
}

export function writePendingSearchRecords(
  db: ZoteroDatabase,
  rows: number,
): number {
  return writePending(db, rows, writeBatch);
}

export function writePendingItemRecords(
  db: ZoteroDatabase,
  rows: number,
): number {
  return writePending(db, rows, writeRecords);
}
