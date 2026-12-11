import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { REPLICA_INDEX_DDL } from "./schema.ts";
import { hasTable } from "./writer.ts";

import { REPLICA_SEARCH_INDEX_DDL } from "#search/index-tables.ts";

export const SEARCH_RANGE = 2000;

export const MEMBER_RANGE = 2000;

export const CLOSED_KEY = "closed";

export type CloseState = "none" | "started" | "closed";

const NOT_IN_TRASH = (row: string) =>
  sql.raw(
    `not exists (select 1 from deletedItems d where d.itemID = ${row}.itemID)`,
  );

const STAGED_ACTIVITY = [
  sql`insert into replicaBuildActivity select a.parentItemID, a.lastRead * 1000 from itemAttachments a not indexed
    where a.parentItemID is not null and a.lastRead is not null and a.linkMode in (0, 1, 2, 3) and ${NOT_IN_TRASH("a")}`,
  sql`insert into replicaBuildActivity select r.parent, unixepoch(n.dateModified) * 1000
    from (select itemID, parentItemID as parent from itemNotes indexed by itemNotes_parentItemID
      where parentItemID is not null order by itemID limit -1) r
    cross join items n on n.itemID = r.itemID
    where unixepoch(n.dateModified) is not null and ${NOT_IN_TRASH("n")}`,
  sql`insert into replicaBuildHolders select r.att, unixepoch(n.dateModified) * 1000
    from (select itemID, parentItemID as att from itemAnnotations indexed by itemAnnotations_parentItemID
      order by itemID limit -1) r
    cross join items n on n.itemID = r.itemID
    where unixepoch(n.dateModified) is not null and ${NOT_IN_TRASH("n")}`,
  sql`insert into replicaBuildActivity select a.parentItemID, y.v
    from (select attachmentID as att, max(activity) as v from replicaBuildHolders group by attachmentID) y
    cross join itemAttachments a on a.itemID = y.att where a.parentItemID is not null and ${NOT_IN_TRASH("a")}`,
  sql`update itemIndexItems set activity = x.v
    from (select parentItemID as id, max(activity) as v from replicaBuildActivity group by parentItemID) as x
    where itemIndexItems.itemID = x.id
      and (itemIndexItems.activity is null or x.v > itemIndexItems.activity)`,
];

export const ACTIVITY_COMMITS = STAGED_ACTIVITY.length;

function* stageActivity(db: ZoteroDatabase): Generator<boolean> {
  db.run(sql`drop table if exists replicaBuildActivity`);
  db.run(sql`drop table if exists replicaBuildHolders`);
  db.run(
    sql`create table replicaBuildActivity (parentItemID integer not null, activity integer not null)`,
  );
  db.run(
    sql`create table replicaBuildHolders (attachmentID integer not null, activity integer not null)`,
  );
  for (const [at, statement] of STAGED_ACTIVITY.entries()) {
    db.run(statement);
    if (at === STAGED_ACTIVITY.length - 1) {
      db.run(sql`drop table replicaBuildActivity`);
      db.run(sql`drop table replicaBuildHolders`);
    }
    yield true;
  }
}

export function closeState(db: ZoteroDatabase): CloseState {
  if (
    (!hasTable(db, "replicaBuildMembers") &&
      hasTable(db, "replicaBuildSearch")) ||
    hasTable(db, "replicaBuildActivity") ||
    hasTable(db, "replicaBuildHolders")
  )
    return "started";
  return db.get(
    sql`select 1 from replicaSyncMeta where key = ${CLOSED_KEY}`,
  ) === undefined
    ? "none"
    : "closed";
}

export function* closeBuild(
  db: ZoteroDatabase,
  finish?: (db: ZoteroDatabase) => Generator<void>,
): Generator<boolean> {
  if (hasTable(db, "replicaBuildMembers")) {
    for (let after = 0; ;) {
      const high = db.get<{ high: number | null }>(
        sql`select max(seq) as high from (select seq from replicaBuildMembers
          where seq > ${after} order by seq limit ${MEMBER_RANGE})`,
      )!.high;
      if (high === null) break;
      db.run(sql`insert into collectionItems (collectionID, itemID, orderIndex)
        select collectionID, itemID, (select coalesce(max(orderIndex) + 1, 0) from collectionItems as x
          where x.collectionID = m.collectionID) + row_number() over (partition by collectionID order by seq) - 1
        from replicaBuildMembers as m where seq > ${after} and seq <= ${high}`);
      after = Number(high);
      yield false;
    }
    db.run(sql`drop table replicaBuildMembers`);
    yield true;
  }
  for (const [at, statement] of REPLICA_INDEX_DDL.entries()) {
    if (at > 0) yield false;
    db.run(sql.raw(statement));
  }
  yield true;
  const search = hasTable(db, "itemIndex");
  if (search && hasTable(db, "replicaBuildSearch")) {
    for (;;) {
      const after = Number(
        db.get<{ value: string }>(
          sql`select value from replicaSyncMeta where key = 'searchCursor'`,
        )?.value ?? 0,
      );
      const high = db.get<{ high: number | null }>(
        sql`select max(itemID) as high from (select itemID from replicaBuildSearch
          where itemID > ${after} order by itemID limit ${SEARCH_RANGE})`,
      )!.high;
      if (high === null) break;
      db.run(sql`insert into itemIndex (rowid, title, shortTitle, creators, venue, year)
        select itemID, title, shortTitle, creators, venue, year from replicaBuildSearch
        where itemID > ${after} and itemID <= ${high} order by itemID`);
      db.run(sql`insert into itemIndexItems (itemID, libraryID, key, citationKey, modified, activity)
        select s.itemID, s.libraryID, s.key, s.citationKey, s.modified, unixepoch(i.dateAdded) * 1000
        from replicaBuildSearch as s join items as i on i.itemID = s.itemID
        where s.itemID > ${after} and s.itemID <= ${high} order by s.itemID`);
      db.run(
        sql`insert or replace into replicaSyncMeta (key, value) values ('searchCursor', ${high})`,
      );
      yield true;
    }
    yield* stageActivity(db);
  }
  if (search)
    for (const [at, statement] of REPLICA_SEARCH_INDEX_DDL.entries()) {
      if (at > 0) yield false;
      db.run(sql.raw(statement));
    }
  if (hasTable(db, "replicaBuildSearch"))
    db.run(sql`drop table replicaBuildSearch`);
  db.run(sql`delete from replicaSyncMeta where key = 'searchCursor'`);
  if (finish) for (const _ of finish(db)) yield false;
}
