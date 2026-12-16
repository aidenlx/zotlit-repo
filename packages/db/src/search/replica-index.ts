import type { ZoteroDatabase, ZoteroWriteDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import {
  createQueuedReplicaItemIndex,
  REPLICA_SEARCH_INDEX_DDL,
  storedReplicaItemIndex,
} from "./index-tables.ts";
import { inScope } from "./local-scope.ts";
import { countPendingSearchRecords } from "./records.ts";

export interface ReplicaSearchBuild {
  readonly done: number;
  readonly pending: number;
}

export function followReplicaSearchIndex(
  db: ZoteroWriteDatabase,
  tokenizerVersion: number,
): ReplicaSearchBuild | null {
  const stored = storedReplicaItemIndex(db, tokenizerVersion);
  if (stored === "current") return null;
  if (stored === "stale")
    db.transaction((tx) => {
      createQueuedReplicaItemIndex(tx, tokenizerVersion);
      tx.run(
        sql`insert into itemIndexPending (itemID) select i.itemID from items as i where ${inScope}`,
      );
    });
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
