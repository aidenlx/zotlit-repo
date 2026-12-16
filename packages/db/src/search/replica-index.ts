import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import {
  createQueuedReplicaItemIndex,
  dropReplicaItemKeyIndex,
  emptyReplicaItemTexts,
  storedReplicaItemIndex,
} from "./index-tables.ts";
import { inScope } from "./local-scope.ts";

const QUEUE_RANGE = 5000;

export interface ReplicaSearchBuild {
  readonly done: number;
  readonly total: number;
}

export function replicaSearchProgress(db: ZoteroDatabase): ReplicaSearchBuild {
  const row = db.get<{ done: number; pending: number; total: number | null }>(
    sql`select (select count(*) from itemIndexItems) as done,
      (select count(*) from itemIndexPending) as pending,
      (select value from itemIndexMeta where key = 'total') as total`,
  )!;
  const done = Number(row.done);
  return {
    done,
    total: row.total === null ? done + Number(row.pending) : Number(row.total),
  };
}

const countOldRecords = (db: ZoteroDatabase) =>
  Number(
    db.get<{ count: number }>(
      sql`select count(*) as count from itemIndexItems`,
    )!.count,
  );

export function replicaItemIndexBuild(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): ReplicaSearchBuild | null {
  const stored = storedReplicaItemIndex(db, tokenizerVersion);
  if (stored === "current") return null;
  if (stored === "queued") return replicaSearchProgress(db);
  return { done: 0, total: countOldRecords(db) };
}

export function startReplicaItemIndexStep(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): boolean {
  if (storedReplicaItemIndex(db, tokenizerVersion) !== "stale") return false;
  if (dropReplicaItemKeyIndex(db)) return true;
  if (
    db.get(sql`select 1 from itemIndexMeta where key = 'emptied'`) === undefined
  ) {
    emptyReplicaItemTexts(db);
    db.run(sql`insert into itemIndexMeta (key, value) values ('emptied', 1)`);
    return true;
  }
  const total = countOldRecords(db);
  createQueuedReplicaItemIndex(db, tokenizerVersion);
  db.run(
    sql`insert into itemIndexMeta (key, value) values ('queued', 0), ('total', ${total})`,
  );
  return true;
}

export function queueReplicaSearchRange(db: ZoteroDatabase): boolean {
  const after = db.get<{ value: number }>(
    sql`select value from itemIndexMeta where key = 'queued'`,
  );
  if (after === undefined) return false;
  const high = db.get<{ high: number | null }>(
    sql`select max(itemID) as high from (select itemID from items
      where itemID > ${after.value} order by itemID limit ${QUEUE_RANGE})`,
  )!.high;
  if (high === null) {
    db.run(sql`delete from itemIndexMeta where key in ('queued', 'total')`);
    return false;
  }
  db.run(
    sql`insert into itemIndexPending (itemID) select i.itemID from items as i
      where i.itemID > ${after.value} and i.itemID <= ${high} and ${inScope}`,
  );
  db.run(sql`update itemIndexMeta set value = ${high} where key = 'queued'`);
  return true;
}

export function finishReplicaSearchIndex(db: ZoteroDatabase): void {
  db.run(sql`drop table itemIndexPending`);
}
