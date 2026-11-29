import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { instantToSql } from "@zotlit/zotero-compat";

import {
  createSearchIndex,
  isSearchIndexCurrent,
  pendingSearchItems,
} from "./index-tables.ts";

import { CHILD_ITEM_TYPES } from "#lib/item-types.ts";

export interface LocalSearchCaches {
  readonly indexKiB: number;
  readonly cloneKiB: number;
}

export function localSearchCaches(cacheKiB: number): LocalSearchCaches {
  return {
    indexKiB: Math.floor((cacheKiB * 3) / 4),
    cloneKiB: Math.floor(cacheKiB / 4),
  };
}

export function localSearchPragmas(cacheKiB: number): {
  readonly index: string;
  readonly clone: (schema: string) => string;
} {
  const caches = localSearchCaches(cacheKiB);
  return {
    index: [
      "pragma journal_mode = wal",
      "pragma synchronous = normal",
      "pragma temp_store = file",
      "pragma mmap_size = 0",
      `pragma cache_size = -${caches.indexKiB}`,
    ].join("; "),
    clone: (schema) => `pragma ${schema}.cache_size = -${caches.cloneKiB}`,
  };
}

export interface LocalSearchSource {
  readonly tokenizerVersion: number;
  readonly directory: string;
}

type ItemRows = readonly [last: number, count: number, mixed?: number];

type LocalSearchMark =
  | {
      readonly counters: readonly (readonly [number, number])[];
      readonly rows: ItemRows;
    }
  | { readonly modified: string; readonly rows: ItemRows };

export type LocalSearchFollow =
  | { readonly _tag: "build"; readonly done: number; readonly pending: number }
  | {
      readonly _tag: "update";
      readonly changes: number;
      readonly mark: string | null;
    };

const RECORD_FIELDS = [
  "title",
  "publicationTitle",
  "shortTitle",
  "court",
  "citationKey",
  "date",
  "language",
] as const;

const names = sql.raw(RECORD_FIELDS.map((name) => `'${name}'`).join(", "));
const childTypes = sql.raw(
  CHILD_ITEM_TYPES.map((name) => `'${name}'`).join(", "),
);

const inScope = sql`+i.libraryID in (select libraryID from libraries where type in ('user', 'group'))
  and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in (${childTypes}))
  and i.itemID not in (select itemID from deletedItems)`;

const inScopeOrIndexed = sql`(${inScope} or i.itemID in (select itemID from replicaSearchItems))`;

function storedSource(db: ZoteroDatabase): Map<string, string> {
  const present = db.get(
    sql`select 1 from sqlite_master where type = 'table' and name = 'localSearchSource'`,
  );
  if (present === undefined) return new Map();
  return new Map(
    db
      .all<{ key: string; value: string }>(
        sql`select key, value from localSearchSource`,
      )
      .map((row) => [row.key, row.value]),
  );
}

const hasColumn = (db: ZoteroDatabase, table: string, column: string) =>
  db.get(
    sql`select 1 from pragma_table_info(${table}) where name = ${column}`,
  ) !== undefined;

function readRows(db: ZoteroDatabase, upTo: number | null): ItemRows {
  const row = db.get<{
    last: number | null;
    count: number;
    mixed: number | null;
  }>(
    sql`select max(itemID) as last, count(*) as count, sum(h) % 4503599627370496 as mixed
      from (select itemID, ((y | (y >> 16)) - (y & (y >> 16))) * 2146121005 & 4294967295 as h
        from (select itemID, itemID * 2654435761 & 4294967295 as y from items
          where ${upTo === null ? sql`1` : sql`itemID <= ${upTo}`}))`,
  );
  return [
    Number(row?.last ?? 0),
    Number(row?.count ?? 0),
    Number(row?.mixed ?? 0),
  ];
}

function readMark(db: ZoteroDatabase, present: string): LocalSearchMark {
  const rows = readRows(db, null);
  if (
    hasColumn(db, "items", "clientVersion") &&
    hasColumn(db, "libraries", "clientVersion")
  )
    return {
      counters: db
        .all<{ libraryID: number; clientVersion: number }>(
          sql`select libraryID, clientVersion from libraries order by libraryID`,
        )
        .map((library) => [
          Number(library.libraryID),
          Number(library.clientVersion),
        ]),
      rows,
    };
  const modified = db.get<{ modified: string | null }>(
    sql`select max(clientDateModified) as modified from items where clientDateModified <= ${present}`,
  );
  return { modified: modified?.modified ?? "", rows };
}

function isBackwards(before: LocalSearchMark, now: LocalSearchMark): boolean {
  if ("modified" in before)
    return !("modified" in now) || now.modified < before.modified;
  if (!("counters" in now)) return true;
  const seen = new Map(before.counters);
  return now.counters.some(
    ([libraryID, version]) => version < (seen.get(libraryID) ?? version),
  );
}

function changedItems(
  db: ZoteroDatabase,
  before: LocalSearchMark,
  now: LocalSearchMark,
) {
  const parts = [
    sql`select itemID from deletedItems where itemID in (select itemID from replicaSearchItems)`,
  ];
  if ("modified" in before)
    parts.push(
      sql`select i.itemID from items as i where ${inScopeOrIndexed} and i.clientDateModified >= ${before.modified}`,
    );
  else if ("counters" in now) {
    const seen = new Map(before.counters);
    const moved = now.counters.filter(
      ([libraryID, version]) => version !== seen.get(libraryID),
    );
    if (moved.length > 0)
      parts.push(
        sql`select i.itemID from items as i where ${inScopeOrIndexed} and (${sql.join(
          moved.map(
            ([libraryID]) =>
              sql`(+i.libraryID = ${libraryID} and i.clientVersion > ${seen.get(libraryID) ?? -1})`,
          ),
          sql` or `,
        )})`,
      );
  }
  const [last, count, mixed] = before.rows;
  const [, keptCount, keptMixed] =
    now.rows[0] === last ? now.rows : readRows(db, last);
  if (keptCount !== count || keptMixed !== mixed)
    parts.push(
      mixed === undefined
        ? sql`select itemID from replicaSearchItems where itemID not in (select i.itemID from items as i where ${inScope})`
        : sql`select itemID from replicaSearchItems where itemID not in (select itemID from items)`,
    );
  return sql.join(parts, sql` union `);
}

function rebuild(
  db: ZoteroDatabase,
  source: LocalSearchSource,
  mark: string,
): LocalSearchFollow {
  db.transaction((tx) => {
    createSearchIndex(tx, source.tokenizerVersion, { followItems: false });
    tx.run(sql`drop table if exists localSearchSource`);
    tx.run(
      sql`create table localSearchSource (key text primary key, value text not null) without rowid`,
    );
    tx.run(
      sql`insert into localSearchSource (key, value)
        values ('directory', ${source.directory}), ('changes', ${mark})`,
    );
    tx.run(
      sql`insert into replicaSearchPending (itemID) select i.itemID from items as i where ${inScope}`,
    );
  });
  return {
    _tag: "build",
    done: 0,
    pending: countOf(db, "replicaSearchPending"),
  };
}

const countOf = (db: ZoteroDatabase, table: string) =>
  Number(
    db.get<{ count: number }>(
      sql`select count(*) as count from ${sql.identifier(table)}`,
    )?.count ?? 0,
  );

export function followLocalSearchIndex(
  db: ZoteroDatabase,
  source: LocalSearchSource,
  present: Temporal.Instant = Temporal.Now.instant(),
): LocalSearchFollow {
  const stored = storedSource(db);
  const now = readMark(db, instantToSql(present));
  const mark = JSON.stringify(now);
  const changes = stored.get("changes");
  if (
    changes === undefined ||
    !isSearchIndexCurrent(db, source.tokenizerVersion) ||
    stored.get("directory") !== source.directory
  )
    return rebuild(db, source, mark);
  const before = JSON.parse(changes) as LocalSearchMark;
  const backwards = isBackwards(before, now);
  const building = countOf(db, "replicaSearchPending") > 0;
  if (backwards && building) return rebuild(db, source, mark);
  db.run(sql`delete from temp.localSearchChanges`);
  if (backwards || building) {
    db.transaction((tx) => {
      tx.run(
        backwards
          ? sql`insert or ignore into replicaSearchPending (itemID)
              select i.itemID from items as i where ${inScope}
              union select itemID from replicaSearchItems`
          : sql`insert or ignore into replicaSearchPending (itemID) ${changedItems(tx, before, now)}`,
      );
      tx.run(
        sql`update localSearchSource set value = ${mark} where key = 'changes'`,
      );
    });
    const pending = countOf(db, "replicaSearchPending");
    return {
      _tag: "build",
      done: backwards ? 0 : countOf(db, "replicaSearchItems"),
      pending,
    };
  }
  db.run(
    sql`insert or ignore into temp.localSearchChanges (itemID) ${changedItems(db, before, now)}`,
  );
  return {
    _tag: "update",
    changes: countOf(db, "localSearchChanges"),
    mark: mark === changes ? null : mark,
  };
}

export function writeLocalSearchChanges(
  db: ZoteroDatabase,
  batchRows: number,
): number {
  const ids = db
    .all<{ itemID: number }>(
      sql`select itemID from temp.localSearchChanges order by itemID limit ${batchRows}`,
    )
    .map((row) => Number(row.itemID));
  if (ids.length === 0) return 0;
  writeLocalSearchRecords(db, ids);
  db.run(
    sql`delete from temp.localSearchChanges where itemID in (select value from json_each(${JSON.stringify(ids)}))`,
  );
  return ids.length;
}

export function writeLocalSearchBatch(
  db: ZoteroDatabase,
  follow: LocalSearchFollow,
  batchRows: number,
): number {
  if (follow._tag === "update") return writeLocalSearchChanges(db, batchRows);
  const ids = pendingSearchItems(db, batchRows);
  writeLocalSearchRecords(db, ids);
  return ids.length;
}

export function storeLocalSearchMark(
  db: ZoteroDatabase,
  mark: string | null,
): void {
  if (mark === null) return;
  db.run(
    sql`update localSearchSource set value = ${mark} where key = 'changes'`,
  );
}

export interface LocalSearchRecord {
  readonly itemID: number;
  readonly libraryID: number;
  readonly key: string;
  readonly citationKey: string;
  readonly modified: string;
  readonly title: string;
  readonly shortTitle: string;
  readonly creators: string;
  readonly venue: string;
  readonly year: string;
}

export function readLocalSearchRecords(
  db: ZoteroDatabase,
): LocalSearchRecord[] {
  return db
    .all<LocalSearchRecord>(
      sql`select d.itemID, d.libraryID, d.key, d.citationKey, d.modified,
        s.title, s.shortTitle, s.creators, s.venue, s.year
        from replicaSearchItems as d join replicaSearch as s on s.rowid = d.itemID
        order by d.itemID`,
    )
    .map((row) => ({
      ...row,
      itemID: Number(row.itemID),
      libraryID: Number(row.libraryID),
    }));
}

export function prepareLocalSearchRecords(db: ZoteroDatabase): void {
  db.run(sql`create temp table if not exists searchFields (
    itemTypeID integer not null,
    fieldID integer not null,
    name text not null,
    primary key (itemTypeID, fieldID)) without rowid`);
  db.run(sql`delete from temp.searchFields`);
  db.run(sql`insert or ignore into temp.searchFields
    select m.itemTypeID, m.fieldID, b.fieldName from baseFieldMappingsCombined as m
    join fieldsCombined as b on b.fieldID = m.baseFieldID
    where b.fieldName in (${names})`);
  db.run(sql`insert or ignore into temp.searchFields
    select t.itemTypeID, f.fieldID, f.fieldName from itemTypesCombined as t
    join fieldsCombined as f where f.fieldName in (${names})`);
  db.run(sql`drop table if exists temp.searchRecords`);
  db.run(sql`create temp table searchRecords (
    itemID integer primary key,
    libraryID, key, modified, title, shortTitle, creators, venue, year, citationKey)`);
  db.run(
    sql`create temp table if not exists localSearchChanges (itemID integer primary key)`,
  );
}

const field = (name: (typeof RECORD_FIELDS)[number]) =>
  sql.raw(`max(case p.name when '${name}' then p.value end)`);

export function writeLocalSearchRecords(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): void {
  if (itemIDs.length === 0) return;
  const ids = sql`(select value from json_each(${JSON.stringify(itemIDs)}))`;
  db.run(sql`delete from temp.searchRecords`);
  db.run(sql`insert into temp.searchRecords
    select r.itemID, r.libraryID, r.key, r.modified, r.title, r.shortTitle,
      coalesce((select group_concat(zot_name(c.firstName, c.lastName, c.fieldMode, r.language), '; ' order by ic.orderIndex)
        from itemCreators as ic join creators as c on c.creatorID = ic.creatorID
        where ic.itemID = r.itemID), ''),
      case when r.publicationTitle <> '' and r.court <> '' then r.publicationTitle || '; ' || r.court
        else r.publicationTitle || r.court end,
      zot_year(r.date), zot_fold(r.citationKey)
    from (select i.itemID, i.libraryID, i.key, i.dateModified as modified,
        coalesce(${field("title")}, '') as title,
        coalesce(${field("shortTitle")}, '') as shortTitle,
        coalesce(${field("publicationTitle")}, '') as publicationTitle,
        coalesce(${field("court")}, '') as court,
        coalesce(${field("citationKey")}, '') as citationKey,
        ${field("date")} as date,
        ${field("language")} as language
      from items as i
      left join (select d.itemID, f.name, v.value, max(d.fieldID)
        from itemData as d
        join items as t on t.itemID = d.itemID
        join temp.searchFields as f on f.itemTypeID = t.itemTypeID and f.fieldID = d.fieldID
        join itemDataValues as v on v.valueID = d.valueID
        where d.itemID in ${ids}
        group by d.itemID, f.name) as p on p.itemID = i.itemID
      where i.itemID in ${ids} and ${inScope}
      group by i.itemID) as r`);
  const gone = sql`(select itemID from replicaSearchItems where itemID in ${ids}
    and itemID not in (select itemID from temp.searchRecords))`;
  db.run(sql`delete from replicaSearch where rowid in ${gone}`);
  db.run(sql`delete from replicaSearchItems where itemID in ${gone}`);
  db.run(sql`update replicaSearchItems set modified = r.modified from temp.searchRecords as r
    where replicaSearchItems.itemID in (select itemID from temp.searchRecords)
    and replicaSearchItems.itemID = r.itemID and replicaSearchItems.modified is not r.modified`);
  db.run(sql`delete from temp.searchRecords where itemID in (select r.itemID
    from temp.searchRecords as r
    cross join replicaSearchItems as d on d.itemID = r.itemID
    cross join replicaSearch as s on s.rowid = r.itemID
    where d.libraryID is r.libraryID and d.key is r.key and d.citationKey is r.citationKey
    and s.title is r.title and s.shortTitle is r.shortTitle and s.creators is r.creators
    and s.venue is r.venue and s.year is r.year)`);
  const changed = sql`(select itemID from temp.searchRecords)`;
  db.run(sql`delete from replicaSearch where rowid in ${changed}`);
  db.run(sql`delete from replicaSearchItems where itemID in ${changed}`);
  db.run(sql`insert into replicaSearch (rowid, title, shortTitle, creators, venue, year)
    select itemID, title, shortTitle, creators, venue, year from temp.searchRecords`);
  db.run(sql`insert into replicaSearchItems (itemID, libraryID, key, citationKey, modified)
    select itemID, libraryID, key, citationKey, modified from temp.searchRecords`);
  db.run(sql`delete from replicaSearchPending where itemID in ${ids}`);
}
