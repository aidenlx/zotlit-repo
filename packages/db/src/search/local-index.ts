import type { ZoteroDatabase, ZoteroWriteDatabase } from "#client/database.ts";
import type { DatabaseLayout } from "#layout/index.ts";
import { sql } from "drizzle-orm";

import { instantToSql } from "@zotlit/zotero-compat";

import {
  createSearchIndex,
  hasKeyIndexes,
  isSearchIndexCurrent,
} from "./index-tables.ts";
import type { RowChange, RowMark } from "./local-fingerprints.ts";
import { readRowMark, rowChange } from "./local-fingerprints.ts";
import type { ChangeMark, MarkMove, MovedItems } from "./local-marks.ts";
import { compareChangeMarks, readChangeMark } from "./local-marks.ts";
import { inScope } from "./local-scope.ts";
import {
  childTypes,
  countPendingSearchRecords,
  renewSearchFieldSnapshot,
  writePendingSearchRecords,
  writeSearchRecords,
} from "./records.ts";
import {
  createUnitIndex,
  isUnitIndexCurrent,
  restartUnitBuild,
  trashedUnitSources,
  unitBuildRuns,
  writeUnitStep,
} from "./units.ts";

import { zoteroActivity } from "#queries/index-items.ts";

interface LocalSearchCaches {
  readonly indexKiB: number;
  readonly cloneKiB: number;
}

function localSearchCaches(cacheKiB: number): LocalSearchCaches {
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
  readonly file: string;
  readonly layout: Pick<DatabaseLayout, "has">;
}

type LocalSearchMark = ChangeMark & RowMark;

export type LocalSearchFollow =
  | { readonly _tag: "build"; readonly done: number; readonly pending: number }
  | {
      readonly _tag: "update";
      readonly changes: number;
      readonly mark: string | null;
      readonly units: boolean;
    };

const inScopeOrIndexed = sql`(${inScope} or i.itemID in (select itemID from itemIndexItems))`;

const isChild = sql`i.itemTypeID in (select itemTypeID from itemTypesCombined where typeName in (${childTypes}))`;

const isUnitSource = sql`i.itemTypeID in (select itemTypeID from itemTypesCombined where typeName in ('annotation', 'attachment', 'note'))`;

const parentOfChild = sql`coalesce((select parentItemID from itemNotes where itemID = i.itemID),
  (select parentItemID from itemAttachments where itemID = i.itemID),
  (select a.parentItemID from itemAnnotations as n join itemAttachments as a on a.itemID = n.parentItemID
    where n.itemID = i.itemID))`;

const movedItems = ({ source, filter }: MovedItems) =>
  sql`select itemID from (select case t.column1 when 0 then i.itemID else ${parentOfChild} end as itemID
    from ${source} cross join (values (0), (1)) as t
    where ${filter} and case t.column1 when 0 then ${inScopeOrIndexed} or ${isUnitSource} else ${isChild} end)
    where itemID is not null`;

function storedSource(db: ZoteroDatabase): Map<string, string> {
  const present = db.get(
    sql`select 1 from sqlite_master where type = 'table' and name = 'itemIndexSource'`,
  );
  if (present === undefined) return new Map();
  return new Map(
    db
      .all<{ key: string; value: string }>(
        sql`select key, value from itemIndexSource`,
      )
      .map((row) => [row.key, row.value]),
  );
}

function changedItems({
  move,
  rows,
  unfinished,
}: {
  readonly move: MarkMove;
  readonly rows: RowChange;
  readonly unfinished: boolean;
}) {
  const parts = [
    sql`select itemID from deletedItems where itemID in (select itemID from itemIndexItems)`,
    trashedUnitSources,
  ];
  if (move.moved !== null) parts.push(movedItems(move.moved));
  parts.push(...rows.removed);
  if (unfinished || move.retreat === "activity" || rows.childrenMoved)
    parts.push(
      sql`select k.itemID from itemIndexItems as k not indexed
        cross join items as i on i.itemID = k.itemID
        where k.activity is not ${zoteroActivity(sql.raw("i"))}`,
    );
  return sql.join(parts, sql` union `);
}

function rebuild(
  db: ZoteroWriteDatabase,
  source: LocalSearchSource,
  mark: string,
): LocalSearchFollow {
  db.transaction((tx) => {
    createSearchIndex(tx, source.tokenizerVersion);
    tx.run(sql`drop table if exists itemIndexSource`);
    tx.run(
      sql`create table itemIndexSource (key text primary key, value text not null) without rowid`,
    );
    tx.run(
      sql`insert into itemIndexSource (key, value)
        values ('directory', ${source.directory}), ('file', ${source.file}), ('changes', ${mark})`,
    );
    tx.run(
      sql`insert into itemIndexPending (itemID) select i.itemID from items as i where ${inScope}`,
    );
  });
  return {
    _tag: "build",
    done: 0,
    pending: countPendingSearchRecords(db),
  };
}

const countOf = (db: ZoteroDatabase, table: string) =>
  Number(
    db.get<{ count: number }>(
      sql`select count(*) as count from ${sql.identifier(table)}`,
    )?.count ?? 0,
  );

export function followLocalSearchIndex(
  db: ZoteroWriteDatabase,
  source: LocalSearchSource,
  present: Temporal.Instant = Temporal.Now.instant(),
): LocalSearchFollow {
  renewSearchFieldSnapshot(db);
  db.run(
    sql`create temp table if not exists localSearchChanges (itemID integer primary key)`,
  );
  const stored = storedSource(db);
  const changes = stored.get("changes");
  const stale =
    changes === undefined ||
    !isSearchIndexCurrent(db, source.tokenizerVersion) ||
    stored.get("directory") !== source.directory ||
    stored.get("file") !== source.file;
  const before = stale ? null : (JSON.parse(changes) as LocalSearchMark);
  const rowMark = readRowMark(db, before);
  const now: LocalSearchMark = {
    ...readChangeMark(db, source.layout, instantToSql(present)),
    ...rowMark.mark,
  };
  const mark = JSON.stringify(now);
  if (before === null) return rebuild(db, source, mark);
  if (!isUnitIndexCurrent(db, source.tokenizerVersion))
    db.transaction((tx) => createUnitIndex(tx, source.tokenizerVersion));
  const move = compareChangeMarks(db, before, now);
  const backwards = move.retreat === "every-item";
  const rows = rowChange(before, rowMark.kept);
  const building = countPendingSearchRecords(db) > 0 || !hasKeyIndexes(db);
  if (backwards && building) return rebuild(db, source, mark);
  const unfinished = stored.has("unfinished");
  db.run(sql`delete from temp.localSearchChanges`);
  if (backwards || building) {
    db.transaction((tx) => {
      tx.run(
        backwards
          ? sql`insert or ignore into itemIndexPending (itemID)
              select i.itemID from items as i where ${inScope}
              union select itemID from itemIndexItems`
          : sql`insert or ignore into itemIndexPending (itemID) ${changedItems({ move, rows, unfinished })}`,
      );
      if (backwards) restartUnitBuild(tx);
      tx.run(
        sql`update itemIndexSource set value = ${mark} where key = 'changes'`,
      );
      tx.run(sql`delete from itemIndexSource where key = 'unfinished'`);
    });
    const pending = countPendingSearchRecords(db);
    return {
      _tag: "build",
      done: backwards ? 0 : countOf(db, "itemIndexItems"),
      pending,
    };
  }
  db.run(
    sql`insert or ignore into temp.localSearchChanges (itemID) ${changedItems({ move, rows, unfinished })}`,
  );
  return {
    _tag: "update",
    changes: countOf(db, "localSearchChanges"),
    mark: mark === changes ? null : mark,
    units: unitBuildRuns(db),
  };
}

function writeLocalSearchChanges(
  db: ZoteroWriteDatabase,
  follow: Extract<LocalSearchFollow, { _tag: "update" }>,
  batchRows: number,
): number {
  const ids = db
    .all<{ itemID: number }>(
      sql`select itemID from temp.localSearchChanges order by itemID limit ${batchRows}`,
    )
    .map((row) => Number(row.itemID));
  if (ids.length === 0 && (follow.changes > 0 || follow.mark === null))
    return 0;
  return db.transaction(
    (tx) => {
      writeSearchRecords(tx, ids);
      tx.run(
        sql`delete from temp.localSearchChanges where itemID in (select value from json_each(${JSON.stringify(ids)}))`,
      );
      if (
        tx.get(sql`select 1 from temp.localSearchChanges limit 1`) !== undefined
      )
        tx.run(
          sql`insert or ignore into itemIndexSource (key, value) values ('unfinished', '')`,
        );
      else {
        tx.run(sql`delete from itemIndexSource where key = 'unfinished'`);
        if (follow.mark !== null)
          tx.run(
            sql`update itemIndexSource set value = ${follow.mark} where key = 'changes'`,
          );
      }
      return ids.length;
    },
    { behavior: "immediate" },
  );
}

/** Writes one batch of records or, after the last batch of a build, one key index. Returns 0 when nothing is left. */
export function writeLocalSearchStep(
  db: ZoteroWriteDatabase,
  follow: LocalSearchFollow,
  batchRows: number,
): number {
  if (follow._tag === "update")
    return writeLocalSearchChanges(db, follow, batchRows);
  return db.transaction((tx) => writePendingSearchRecords(tx, batchRows), {
    behavior: "immediate",
  });
}

export function writeLocalUnitStep(db: ZoteroWriteDatabase): number {
  return db.transaction((tx) => writeUnitStep(tx), { behavior: "immediate" });
}

interface LocalSearchRecord {
  readonly itemID: number;
  readonly libraryID: number;
  readonly key: string;
  readonly citationKey: string;
  readonly modified: string;
  readonly activity: number | null;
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
      sql`select d.itemID, d.libraryID, d.key, d.citationKey, d.modified, d.activity,
        s.title, s.shortTitle, s.creators, s.venue, s.year
        from itemIndexItems as d join itemIndex as s on s.rowid = d.itemID
        order by d.itemID`,
    )
    .map((row) => ({
      ...row,
      itemID: Number(row.itemID),
      libraryID: Number(row.libraryID),
      activity: row.activity === null ? null : Number(row.activity),
    }));
}
