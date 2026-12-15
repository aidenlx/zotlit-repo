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
  readonly moved: (before: Mark, now: Mark) => MovedItems | null;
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
  moved: (before, now) => {
    const seen = new Map(before.counters);
    const moved = now.counters.filter(
      ([libraryID, version]) => version !== seen.get(libraryID),
    );
    if (moved.length === 0) return null;
    const since = JSON.stringify(
      moved.map(([libraryID]) => [libraryID, seen.get(libraryID) ?? -1]),
    );
    return {
      source: sql`items as i cross join (select value ->> 0 as libraryID, value ->> 1 as since from json_each(${since}) limit -1) as m on m.libraryID = +i.libraryID`,
      filter: sql`i.clientVersion > m.since`,
    };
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
  moved: (before) => ({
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
    moved: form.moved(before, now),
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
