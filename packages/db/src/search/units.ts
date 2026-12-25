import type { ZoteroDatabase } from "#client/database.ts";
import type { ChildItemType } from "#lib/item-types.ts";

import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import { withCacheKiB } from "./cache-size.ts";
import {
  UNIT_BUILD_SETTINGS,
  UNIT_DDL,
  UNIT_MERGE_OFF_SETTINGS,
  UNIT_SYNC_SETTINGS,
} from "./ddl.ts";
import { endUnitBuild } from "./sql/endUnitBuild.sql";
import { nextItemRange } from "./sql/nextItemRange.sql";
import { tablePresent } from "./sql/tablePresent.sql";
import { unitBuildCursor } from "./sql/unitBuildCursor.sql";
import { unitIndexMeta } from "./sql/unitIndexMeta.sql";
import { unitsFollowChanges } from "./sql/unitsFollowChanges.sql";
import { writeUnitIndexMeta } from "./sql/writeUnitIndexMeta.sql";
import { hasShapeOf } from "./table-shape.ts";
import { deleteTexts, insertTexts, UNIT_TEXTS } from "./text-index.ts";

import { CHILD_ITEM_TYPES } from "#lib/item-types.ts";

export const UNIT_INDEX_VERSION = 1;

// A step stops the engine, and each request of a search can wait for the step that runs
// when it comes. So the length of a step sets how long a search waits while the index
// is built. Measured at 100,000 papers on the SQLite Engine on a Mac: with 512 items, a
// build takes 3 % fewer instructions, but the p95 of a step goes from 61 to 135 ms.
// With 128, a build takes 14 % more instructions.
export const UNIT_RANGE = 256;

// A step holds more pending terms than a sync and takes the memory for them from
// the page cache. With the usual 4 MiB of cache, a build takes the same number of
// instructions, but its memory peak is 2 MiB higher. With 1 MiB, the peak is 0.3 MiB
// lower, but a build of 100,000 papers reads 250,000 more pages from the file (14 %),
// which is 1 to 6 s at the file read times of a Pixel 7a.
const BUILD_CACHE_KIB = 2048;

const UNIT_TABLES = [
  UNIT_TEXTS.words,
  UNIT_TEXTS.ends,
  "unitIndexUnits",
  "unitIndexMeta",
] as const;

type Within = (itemID: Sql) => Sql;

const everyUnit: Within = () => sql`1`;

const childTypes = sql.raw(
  CHILD_ITEM_TYPES.map((name) => `'${name}'`).join(", "),
);

const stored = sql`+i.libraryID in (select libraryID from libraries where type in ('user', 'group'))
  and i.itemID not in (select itemID from deletedItems)`;

const paperOfAnnotation = sql`coalesce((select a.parentItemID from itemAttachments as a where a.itemID = n.parentItemID), n.parentItemID)`;

const abstractField = sql`(select fieldID from fieldsCombined where fieldName = 'abstractNote')`;

const typeIDOf = (name: ChildItemType) =>
  sql`(select itemTypeID from itemTypesCombined where typeName = ${name})`;

const sources = (source: Sql) =>
  sql`with s(itemID) as not materialized ${source}`;

/** An item gives one unit at most, by its type, and the unit has the ID of the item. A search reads the largest IDs first, so an ID from the order of the writes would give another answer after a sync than after a build. */
const unitRows = (within: Within) =>
  sql`select i.itemID, 'annotation', ${paperOfAnnotation}, i.libraryID, i.key
    from s cross join items as i on i.itemID = s.itemID
    cross join itemAnnotations as n on n.itemID = i.itemID
    where ${within(sql`i.itemID`)} and ${stored} and i.itemTypeID = ${typeIDOf("annotation")}
      and (n.text <> '' or n.comment <> '')
  union all
  select i.itemID, 'abstract', i.itemID, i.libraryID, i.key
    from s cross join items as i on i.itemID = s.itemID
    cross join itemData as d on d.itemID = i.itemID and d.fieldID = ${abstractField}
    cross join itemDataValues as v on v.valueID = d.valueID
    where ${within(sql`i.itemID`)} and ${stored} and v.value <> ''
      and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in (${childTypes}))
  union all
  select i.itemID, 'note', o.parentItemID, i.libraryID, i.key
    from s cross join items as i on i.itemID = s.itemID
    cross join itemNotes as o on o.itemID = i.itemID
    where ${within(sql`i.itemID`)} and ${stored} and i.itemTypeID = ${typeIDOf("note")}
      and o.parentItemID is not null and zot_note_text(o.note) <> ''`;

/** One read in the order of the source: FTS5 writes a segment each time that a row ID is lower than the one before it. */
const unitText = (within: Within) =>
  sql`select u.itemID, n.text, n.comment,
    case u.kind when 'abstract' then (select v.value
      from itemData as d cross join itemDataValues as v on v.valueID = d.valueID
      where d.itemID = u.itemID and d.fieldID = ${abstractField}) end,
    case u.kind when 'note' then (select zot_note_text(o.note) from itemNotes as o where o.itemID = u.itemID) end
    from s cross join unitIndexUnits as u on u.itemID = s.itemID
    left join itemAnnotations as n on u.kind = 'annotation' and n.itemID = u.itemID
    where ${within(sql`u.itemID`)}`;

/** The tables of the unit index hold the sync settings, except while `write` runs. */
function withUnitSettings(
  db: ZoteroDatabase,
  settings: readonly string[],
  write: () => void,
): void {
  for (const statement of settings) db.run(statement);
  write();
  for (const statement of UNIT_SYNC_SETTINGS) db.run(statement);
}

function deleteUnits(db: ZoteroDatabase, source: Sql, within: Within): void {
  const doomed = sql`select u.itemID from s cross join unitIndexUnits as u on u.itemID = s.itemID
    where ${within(sql`u.itemID`)}`;
  // A setting writes to the file, and a refresh can name items that have no unit.
  if (db.get(sql`${sources(source)} ${doomed} limit 1`) === undefined) return;
  withUnitSettings(db, UNIT_MERGE_OFF_SETTINGS, () =>
    deleteTexts(db, UNIT_TEXTS, sql`(${sources(source)} ${doomed})`),
  );
  db.run(
    sql`${sources(source)} delete from unitIndexUnits where itemID in (${doomed})`,
  );
}

function rewriteUnits(
  db: ZoteroDatabase,
  source: Sql,
  { within, work }: { within: Within; work: "build" | "sync" },
): void {
  deleteUnits(db, source, within);
  const insert = () => {
    db.run(
      sql`${sources(source)} insert into unitIndexUnits (itemID, kind, parentItemID, libraryID, key) ${unitRows(within)}`,
    );
    insertTexts(db, UNIT_TEXTS, sql`${sources(source)} ${unitText(within)}`);
  };
  if (work === "build") withUnitSettings(db, UNIT_BUILD_SETTINGS, insert);
  else insert();
}

const owned = (itemID: Sql) =>
  sql`${itemID} <= coalesce((select value from unitIndexMeta where key = 'cursor'), ${itemID})`;

export function createUnitIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): void {
  for (const table of UNIT_TABLES)
    db.run(sql`drop table if exists ${sql.identifier(table)}`);
  for (const statement of UNIT_DDL) db.run(statement);
  writeUnitIndexValues(db, {
    version: UNIT_INDEX_VERSION,
    tokenizer: tokenizerVersion,
    cursor: 0,
  });
}

function writeUnitIndexValues(
  db: ZoteroDatabase,
  values: Readonly<Record<string, number>>,
): void {
  db.run(writeUnitIndexMeta({ values: JSON.stringify(values) }));
}

function storedMeta(db: ZoteroDatabase): Map<string, number> {
  if (db.get(tablePresent({ name: "unitIndexMeta" })) === undefined)
    return new Map();
  return new Map(db.all(unitIndexMeta()).map(({ key, value }) => [key, value]));
}

export function isUnitIndexCurrent(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): boolean {
  const meta = storedMeta(db);
  return (
    meta.get("version") === UNIT_INDEX_VERSION &&
    meta.get("tokenizer") === tokenizerVersion &&
    hasShapeOf(db, UNIT_DDL)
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
    writeUnitIndexValues(db, { version: 0 });
}

export function changesWriteUnits(db: ZoteroDatabase): boolean {
  return (
    db.get(unitsFollowChanges({ version: UNIT_INDEX_VERSION }))?.writes === 1
  );
}

export function unitBuildRuns(db: ZoteroDatabase): boolean {
  return db.get(unitBuildCursor()) !== undefined;
}

export function restartUnitBuild(db: ZoteroDatabase): void {
  writeUnitIndexValues(db, { cursor: 0 });
}

/** Give the source in the order of the item IDs (`unitText`). */
export function writeUnits(db: ZoteroDatabase, sourceIDs: Sql): void {
  rewriteUnits(db, sourceIDs, { within: owned, work: "sync" });
  db.run(sql`${sources(sourceIDs)} update unitIndexUnits
    set parentItemID = (select ${paperOfAnnotation} from itemAnnotations as n where n.itemID = unitIndexUnits.itemID)
    where itemID in (select u.itemID from s
      cross join itemAnnotations as n on n.parentItemID = s.itemID
      cross join unitIndexUnits as u on u.itemID = n.itemID
      where u.kind = 'annotation' and u.parentItemID <> ${paperOfAnnotation} and ${owned(sql`u.itemID`)})`);
}

export function writeUnitStep(db: ZoteroDatabase): number {
  const cursor = db.get(unitBuildCursor());
  if (cursor === undefined) return 0;
  const after = cursor.value;
  const { high, count } = db.get(nextItemRange({ after, limit: UNIT_RANGE }))!;
  if (high === null) {
    deleteUnits(
      db,
      sql`(select itemID from unitIndexUnits where itemID > ${after})`,
      everyUnit,
    );
    db.run(endUnitBuild());
    return 0;
  }
  withCacheKiB(db, BUILD_CACHE_KIB, () =>
    rewriteUnits(
      db,
      sql`(select itemID from items where itemID > ${after} and itemID <= ${high})`,
      { within: everyUnit, work: "build" },
    ),
  );
  writeUnitIndexValues(db, { cursor: high });
  return count;
}

export const goneUnitSources = (above: number | null) =>
  sql`select itemID from unitIndexUnits
    where ${above === null ? sql`` : sql`itemID > ${above} and `}itemID not in (select itemID from items)`;

export const trashedUnitSources = sql`select itemID from deletedItems where itemID in (select itemID from unitIndexUnits)`;
