import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import {
  createQueuedReplicaItemIndex,
  isSearchIndexCurrent,
  REPLICA_SEARCH_INDEX_DDL,
} from "./index-tables.ts";
import { inScope } from "./local-scope.ts";
import { countPendingSearchRecords } from "./records.ts";

export interface ReplicaSearchBuild {
  readonly done: number;
  readonly pending: number;
}

const queued = (db: ZoteroDatabase) =>
  db.get(
    sql`select 1 from sqlite_master where type = 'table' and name = 'itemIndexPending'`,
  ) !== undefined;

export function followReplicaSearchIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): ReplicaSearchBuild | null {
  if (!isSearchIndexCurrent(db, tokenizerVersion)) {
    createQueuedReplicaItemIndex(db, tokenizerVersion);
    db.run(
      sql`insert into itemIndexPending (itemID) select i.itemID from items as i where ${inScope}`,
    );
  } else if (!queued(db)) return null;
  return {
    done: Number(
      db.get<{ count: number }>(
        sql`select count(*) as count from itemIndexItems`,
      )?.count ?? 0,
    ),
    pending: countPendingSearchRecords(db),
  };
}

export const REPLICA_SEARCH_FINISH_STEPS: readonly ((
  db: ZoteroDatabase,
) => void)[] = [
  ...REPLICA_SEARCH_INDEX_DDL.map(
    (statement) => (db: ZoteroDatabase) => db.run(sql.raw(statement)),
  ),
  (db) => db.run(sql`drop table itemIndexPending`),
];
