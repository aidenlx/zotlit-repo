import type { ZoteroDatabase } from "#client/database.ts";
import type { DatabaseLayout } from "#layout/index.ts";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { inScope } from "./local-scope.ts";

interface CounterMark {
  readonly counters: readonly (readonly [number, number])[];
}

interface DateMark {
  readonly modified: string;
}

export type ChangeMark = CounterMark | DateMark;

type MarkRetreat = "none" | "activity" | "every-item";

export interface MovedItems {
  readonly source: SQL;
  readonly filter: SQL;
}

const PASS_ITEMS_PER_INDEX_READ = sql.raw("8");

const holdManyItems = (db: ZoteroDatabase, since: string) =>
  db.get<{ many: number }>(
    sql`select exists (select 1 from json_each(${since}) as m
      cross join items as i on i.libraryID = m.value ->> 0
      limit 1 offset (select count(*) from items) / ${PASS_ITEMS_PER_INDEX_READ}) as many`,
  )?.many === 1;

const eachLibrary = (since: string): MovedItems => ({
  source: sql`json_each(${since}) as m cross join items as i on i.libraryID = m.value ->> 0`,
  filter: sql`i.clientVersion > m.value ->> 1`,
});

function eachItem(db: ZoteroDatabase, since: string): MovedItems {
  db.run(
    sql`create temp table if not exists localSearchMoved (libraryID integer primary key, since integer not null)`,
  );
  db.run(sql`delete from temp.localSearchMoved`);
  db.run(
    sql`insert into temp.localSearchMoved (libraryID, since) select value ->> 0, value ->> 1 from json_each(${since})`,
  );
  return {
    source: sql`items as i cross join temp.localSearchMoved as m on m.libraryID = +i.libraryID`,
    filter: sql`i.clientVersion > m.since`,
  };
}

export interface MarkMove {
  readonly retreat: MarkRetreat;
  readonly moved: MovedItems | null;
}

interface MarkForm<Mark extends ChangeMark> {
  readonly owns: (mark: ChangeMark) => mark is Mark;
  readonly read: (db: ZoteroDatabase, present: string) => Mark;
  readonly retreat: (
    db: ZoteroDatabase,
    before: Mark,
    now: Mark,
  ) => MarkRetreat;
  readonly moved: (
    db: ZoteroDatabase,
    before: Mark,
    now: Mark,
  ) => MovedItems | null;
}

const libraryCounters: MarkForm<CounterMark> = {
  owns: (mark): mark is CounterMark => "counters" in mark,
  read: (db) => ({
    counters: db
      .all<{ libraryID: number; clientVersion: number }>(
        sql`select libraryID, clientVersion from libraries order by libraryID`,
      )
      .map((library) => [
        Number(library.libraryID),
        Number(library.clientVersion),
      ]),
  }),
  retreat: (_, before, now) => {
    const seen = new Map(before.counters);
    return now.counters.some(
      ([libraryID, version]) => version < (seen.get(libraryID) ?? version),
    )
      ? "every-item"
      : "none";
  },
  moved: (db, before, now) => {
    const seen = new Map(before.counters);
    const moved = now.counters.filter(
      ([libraryID, version]) => version !== seen.get(libraryID),
    );
    if (moved.length === 0) return null;
    const since = JSON.stringify(
      moved.map(([libraryID]) => [libraryID, seen.get(libraryID) ?? -1]),
    );
    return holdManyItems(db, since) ? eachItem(db, since) : eachLibrary(since);
  },
};

function changedBehindMark(db: ZoteroDatabase): boolean {
  return (
    db.get(
      sql`select 1 from itemIndexItems as k cross join items as i on i.itemID = k.itemID
        where k.modified is not i.dateModified
      union all select 1 from items as i where ${inScope}
        and i.itemID not in (select itemID from itemIndexItems)
        and i.itemID not in (select itemID from itemIndexPending)
      limit 1`,
    ) !== undefined
  );
}

const clientDate: MarkForm<DateMark> = {
  owns: (mark): mark is DateMark => "modified" in mark,
  read: (db, present) => {
    const modified = db.get<{ modified: string | null }>(
      sql`select max(clientDateModified) as modified from items where clientDateModified <= ${present}`,
    );
    return { modified: modified?.modified ?? "" };
  },
  retreat: (db, before, now) => {
    if (now.modified >= before.modified) return "none";
    return changedBehindMark(db) ? "every-item" : "activity";
  },
  moved: (_, before) => ({
    source: sql`items as i`,
    filter: sql`i.clientDateModified >= ${before.modified}`,
  }),
};

export const readChangeMark = (
  db: ZoteroDatabase,
  layout: Pick<DatabaseLayout, "has">,
  present: string,
): ChangeMark =>
  layout.has("items", "clientVersion") &&
  layout.has("libraries", "clientVersion")
    ? libraryCounters.read(db, present)
    : clientDate.read(db, present);

function compareIn<Mark extends ChangeMark>(
  form: MarkForm<Mark>,
  db: ZoteroDatabase,
  { before, now }: { readonly before: Mark; readonly now: ChangeMark },
): MarkMove {
  if (!form.owns(now)) return { retreat: "every-item", moved: null };
  return {
    retreat: form.retreat(db, before, now),
    moved: form.moved(db, before, now),
  };
}

export const compareChangeMarks = (
  db: ZoteroDatabase,
  before: ChangeMark,
  now: ChangeMark,
): MarkMove =>
  libraryCounters.owns(before)
    ? compareIn(libraryCounters, db, { before, now })
    : compareIn(clientDate, db, { before, now });
