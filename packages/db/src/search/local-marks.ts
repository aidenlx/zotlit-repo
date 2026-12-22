import type { ZoteroDatabase } from "#client/database.ts";
import type { DatabaseLayout } from "#layout/index.ts";

import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import { changedBehindMark } from "./sql/changedBehindMark.sql";
import { holdsManyItems } from "./sql/holdsManyItems.sql";
import { latestClientDate } from "./sql/latestClientDate.sql";

interface CounterMark {
  readonly counters: readonly (readonly [number, number])[];
}

interface DateMark {
  readonly modified: string;
}

export type ChangeMark = CounterMark | DateMark;

type MarkRetreat = "none" | "activity" | "every-item";

export interface MovedItems {
  readonly source: Sql;
  readonly filter: Sql;
}

const eachLibrary = (since: string): MovedItems => ({
  source: sql`json_each(${since}) as m cross join items as i on i.libraryID = m.value ->> 0`,
  filter: sql`i.clientVersion > m.value ->> 1`,
});

function eachItem(db: ZoteroDatabase, since: string): MovedItems {
  db.run(
    "create temp table if not exists localSearchMoved (libraryID integer primary key, since integer not null)",
  );
  db.run("delete from temp.localSearchMoved");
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
        "select libraryID, clientVersion from libraries order by libraryID",
      )
      .map(({ libraryID, clientVersion }) => [libraryID, clientVersion]),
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
    return db.get(holdsManyItems({ since }))!.many === 1
      ? eachItem(db, since)
      : eachLibrary(since);
  },
};

const clientDate: MarkForm<DateMark> = {
  owns: (mark): mark is DateMark => "modified" in mark,
  read: (db, present) => ({
    modified: db.get(latestClientDate({ present }))!.modified ?? "",
  }),
  retreat: (db, before, now) => {
    if (now.modified >= before.modified) return "none";
    return db.get(changedBehindMark()) === undefined
      ? "activity"
      : "every-item";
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
