import type { ZoteroDatabase } from "#client/database.ts";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { UNIT_PREFIX_LENGTHS } from "./unit-limits.ts";

import { CHILD_ITEM_TYPES } from "#lib/item-types.ts";

export const UNIT_INDEX_VERSION = 1;

export const UNIT_RANGE = 128;

const UNIT_TABLES = ["unitIndex", "unitIndexUnits", "unitIndexMeta"] as const;

// FTS5 holds up to 1 MiB of a transaction's terms by default; the abstracts of
// a large sync would take that much of the search budget of the SQLite Engine.
const UNIT_PENDING_BYTES = 128 * 1024;

export const UNIT_DDL: readonly string[] = [
  `create virtual table unitIndex using fts5(
    text, comment, abstract, note, tokenize = 'zotlit', content = '', contentless_delete = 1,
    prefix = '${UNIT_PREFIX_LENGTHS.join(" ")}')`,
  `insert into unitIndex (unitIndex, rank) values ('hashsize', ${UNIT_PENDING_BYTES})`,
  `create table unitIndexUnits (
    unitID integer primary key autoincrement,
    kind text not null,
    itemID integer not null,
    parentItemID integer not null,
    libraryID integer not null,
    key text not null)`,
  `create index unitIndexUnitItems on unitIndexUnits (itemID)`,
  `create table unitIndexMeta (
    key text primary key,
    value integer not null) without rowid`,
];

type Within = (itemID: SQL) => SQL;

const everyUnit: Within = () => sql`1`;

const childTypes = sql.raw(
  CHILD_ITEM_TYPES.map((name) => `'${name}'`).join(", "),
);

const stored = sql`+i.libraryID in (select libraryID from libraries where type in ('user', 'group'))
  and i.itemID not in (select itemID from deletedItems)`;

const paperOfAnnotation = sql`coalesce((select a.parentItemID from itemAttachments as a where a.itemID = n.parentItemID), n.parentItemID)`;

const abstractField = sql`(select fieldID from fieldsCombined where fieldName = 'abstractNote')`;

const noteType = sql`(select itemTypeID from itemTypesCombined where typeName = 'note')`;

const sources = (source: SQL) =>
  sql`with s(itemID) as not materialized ${source}`;

const unitRows = (within: Within) =>
  sql`select 'annotation', i.itemID, ${paperOfAnnotation}, i.libraryID, i.key
    from s cross join items as i on i.itemID = s.itemID
    cross join itemAnnotations as n on n.itemID = i.itemID
    where ${within(sql`i.itemID`)} and ${stored} and (n.text <> '' or n.comment <> '')
  union all
  select 'abstract', i.itemID, i.itemID, i.libraryID, i.key
    from s cross join items as i on i.itemID = s.itemID
    cross join itemData as d on d.itemID = i.itemID and d.fieldID = ${abstractField}
    cross join itemDataValues as v on v.valueID = d.valueID
    where ${within(sql`i.itemID`)} and ${stored} and v.value <> ''
      and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in (${childTypes}))
  union all
  select 'note', i.itemID, o.parentItemID, i.libraryID, i.key
    from s cross join items as i on i.itemID = s.itemID
    cross join itemNotes as o on o.itemID = i.itemID
    where ${within(sql`i.itemID`)} and ${stored} and i.itemTypeID = ${noteType}
      and o.parentItemID is not null and zot_note_text(o.note) <> ''`;

const unitText = (within: Within) =>
  sql`select u.unitID, n.text, n.comment, null, null
    from s cross join unitIndexUnits as u on u.itemID = s.itemID
    cross join itemAnnotations as n on n.itemID = u.itemID
    where ${within(sql`u.itemID`)} and u.kind = 'annotation'
  union all
  select u.unitID, null, null, v.value, null
    from s cross join unitIndexUnits as u on u.itemID = s.itemID
    cross join itemData as d on d.itemID = u.itemID and d.fieldID = ${abstractField}
    cross join itemDataValues as v on v.valueID = d.valueID
    where ${within(sql`u.itemID`)} and u.kind = 'abstract'
  union all
  select u.unitID, null, null, null, zot_note_text(o.note)
    from s cross join unitIndexUnits as u on u.itemID = s.itemID
    cross join itemNotes as o on o.itemID = u.itemID
    where ${within(sql`u.itemID`)} and u.kind = 'note'`;

function deleteUnits(db: ZoteroDatabase, source: SQL, within: Within): void {
  const doomed = sql`select u.unitID from s cross join unitIndexUnits as u on u.itemID = s.itemID
    where ${within(sql`u.itemID`)}`;
  db.run(
    sql`${sources(source)} delete from unitIndex where rowid in (${doomed})`,
  );
  db.run(
    sql`${sources(source)} delete from unitIndexUnits where unitID in (${doomed})`,
  );
}

function rewriteUnits(db: ZoteroDatabase, source: SQL, within: Within): void {
  deleteUnits(db, source, within);
  db.run(
    sql`${sources(source)} insert into unitIndexUnits (kind, itemID, parentItemID, libraryID, key) ${unitRows(within)}`,
  );
  db.run(
    sql`${sources(source)} insert into unitIndex (rowid, text, comment, abstract, note) ${unitText(within)}`,
  );
}

const cursor = sql`(select value from unitIndexMeta where key = 'cursor')`;

const owned = (itemID: SQL) => sql`${itemID} <= coalesce(${cursor}, ${itemID})`;

export function createUnitIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): void {
  for (const table of UNIT_TABLES)
    db.run(sql`drop table if exists ${sql.identifier(table)}`);
  for (const statement of UNIT_DDL) db.run(sql.raw(statement));
  db.run(
    sql`insert into unitIndexMeta (key, value)
      values ('version', ${UNIT_INDEX_VERSION}), ('tokenizer', ${tokenizerVersion}), ('cursor', 0)`,
  );
}

function storedMeta(db: ZoteroDatabase): Map<string, number> {
  const present = db.get(
    sql`select 1 from sqlite_master where type = 'table' and name = 'unitIndexMeta'`,
  );
  if (present === undefined) return new Map();
  return new Map(
    db
      .all<{ key: string; value: number }>(
        sql`select key, value from unitIndexMeta`,
      )
      .map((row) => [row.key, Number(row.value)]),
  );
}

export function isUnitIndexCurrent(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): boolean {
  const meta = storedMeta(db);
  return (
    meta.get("version") === UNIT_INDEX_VERSION &&
    meta.get("tokenizer") === tokenizerVersion
  );
}

export function markStaleUnitIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): void {
  const meta = storedMeta(db);
  if (
    meta.size > 0 &&
    meta.get("version") !== 0 &&
    !isUnitIndexCurrent(db, tokenizerVersion)
  )
    db.run(sql`update unitIndexMeta set value = 0 where key = 'version'`);
}

export function changesWriteUnits(db: ZoteroDatabase): boolean {
  const row = db.get<{ writes: number }>(
    sql`select (select value from unitIndexMeta where key = 'version') = ${UNIT_INDEX_VERSION}
      and not exists (select 1 from unitIndexMeta where key = 'cursor' and value = 0) as writes`,
  );
  return Number(row?.writes) === 1;
}

export function unitBuildRuns(db: ZoteroDatabase): boolean {
  return (
    db.get(sql`select 1 from unitIndexMeta where key = 'cursor'`) !== undefined
  );
}

export function restartUnitBuild(db: ZoteroDatabase): void {
  db.run(
    sql`insert or replace into unitIndexMeta (key, value) values ('cursor', 0)`,
  );
}

export function writeUnits(db: ZoteroDatabase, sourceIDs: SQL): void {
  rewriteUnits(db, sourceIDs, owned);
  db.run(sql`${sources(sourceIDs)} update unitIndexUnits
    set parentItemID = (select ${paperOfAnnotation} from itemAnnotations as n where n.itemID = unitIndexUnits.itemID)
    where unitID in (select u.unitID from s
      cross join itemAnnotations as n on n.parentItemID = s.itemID
      cross join unitIndexUnits as u on u.itemID = n.itemID
      where u.kind = 'annotation' and u.parentItemID <> ${paperOfAnnotation} and ${owned(sql`u.itemID`)})`);
}

export function writeUnitStep(db: ZoteroDatabase): number {
  const at = db.get<{ value: number }>(
    sql`select value from unitIndexMeta where key = 'cursor'`,
  );
  if (at === undefined) return 0;
  const after = Number(at.value);
  const range = db.get<{ high: number | null; count: number }>(
    sql`select max(itemID) as high, count(*) as count from (select itemID from items
      where itemID > ${after} order by itemID limit ${UNIT_RANGE})`,
  )!;
  if (range.high === null) {
    deleteUnits(
      db,
      sql`(select itemID from unitIndexUnits where itemID > ${after})`,
      everyUnit,
    );
    db.run(sql`delete from unitIndexMeta where key = 'cursor'`);
    return 0;
  }
  const high = Number(range.high);
  rewriteUnits(
    db,
    sql`(select itemID from items where itemID > ${after} and itemID <= ${high})`,
    everyUnit,
  );
  db.run(sql`update unitIndexMeta set value = ${high} where key = 'cursor'`);
  return Number(range.count);
}

export const goneUnitSources = (above: number | null) =>
  sql`select itemID from unitIndexUnits
    where ${above === null ? sql`` : sql`itemID > ${above} and `}itemID not in (select itemID from items)`;

export const trashedUnitSources = sql`select itemID from deletedItems where itemID in (select itemID from unitIndexUnits)`;
