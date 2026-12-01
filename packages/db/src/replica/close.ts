import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { REPLICA_INDEX_DDL } from "./schema.ts";
import { ACTIVITY, hasTable } from "./writer.ts";

import { REPLICA_SEARCH_INDEX_DDL } from "#search/index-tables.ts";

export const SEARCH_RANGE = 2000;

export const CLOSED_KEY = "closed";

export type CloseState = "none" | "started" | "closed";

export function closeState(db: ZoteroDatabase): CloseState {
  if (
    !hasTable(db, "replicaBuildMembers") &&
    hasTable(db, "replicaBuildSearch")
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
    db.run(sql`insert into collectionItems (collectionID, itemID, orderIndex)
      select collectionID, itemID, row_number() over (partition by collectionID order by seq) - 1
      from replicaBuildMembers`);
    db.run(sql`drop table replicaBuildMembers`);
    yield true;
  }
  const search = hasTable(db, "itemIndex");
  for (const [at, statement] of [
    ...REPLICA_INDEX_DDL,
    ...(search ? REPLICA_SEARCH_INDEX_DDL : []),
  ].entries()) {
    if (at > 0) yield false;
    db.run(sql.raw(statement));
  }
  yield true;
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
        select s.itemID, s.libraryID, s.key, s.citationKey, s.modified, ${ACTIVITY}
        from replicaBuildSearch as s join items as i on i.itemID = s.itemID
        where s.itemID > ${after} and s.itemID <= ${high} order by s.itemID`);
      db.run(
        sql`insert or replace into replicaSyncMeta (key, value) values ('searchCursor', ${high})`,
      );
      yield true;
    }
  }
  if (hasTable(db, "replicaBuildSearch"))
    db.run(sql`drop table replicaBuildSearch`);
  db.run(sql`delete from replicaSyncMeta where key = 'searchCursor'`);
  if (finish) for (const _ of finish(db)) yield false;
}
