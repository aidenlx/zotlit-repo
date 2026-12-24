import type { ZoteroDatabase } from "#client/database.ts";

import {
  createQueuedReplicaItemIndex,
  dropReplicaItemEnds,
  dropReplicaItemKeyIndex,
  emptyReplicaItemTexts,
  storedReplicaItemIndex,
  writeItemIndexValues,
} from "./index-tables.ts";
import { countIndexedItems } from "./records.ts";
import { endItemQueue } from "./sql/endItemQueue.sql";
import { itemIndexMetaValue } from "./sql/itemIndexMetaValue.sql";
import { nextItemRange } from "./sql/nextItemRange.sql";
import { queueItemRange } from "./sql/queueItemRange.sql";
import { replicaSearchCounts } from "./sql/replicaSearchCounts.sql";

const QUEUE_RANGE = 5000;

export interface ReplicaSearchBuild {
  readonly done: number;
  readonly total: number;
}

export function replicaSearchProgress(db: ZoteroDatabase): ReplicaSearchBuild {
  const { done, pending, total } = db.get(replicaSearchCounts())!;
  return { done, total: total ?? done + pending };
}

export function replicaItemIndexBuild(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): ReplicaSearchBuild | null {
  const stored = storedReplicaItemIndex(db, tokenizerVersion);
  if (stored === "current") return null;
  if (stored === "queued") return replicaSearchProgress(db);
  return { done: 0, total: countIndexedItems(db) };
}

export function startReplicaItemIndexStep(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): boolean {
  if (storedReplicaItemIndex(db, tokenizerVersion) !== "stale") return false;
  if (dropReplicaItemEnds(db) || dropReplicaItemKeyIndex(db)) return true;
  if (db.get(itemIndexMetaValue({ key: "emptied" })) === undefined) {
    emptyReplicaItemTexts(db);
    writeItemIndexValues(db, { emptied: 1 });
    return true;
  }
  const total = countIndexedItems(db);
  createQueuedReplicaItemIndex(db, tokenizerVersion);
  writeItemIndexValues(db, { queued: 0, total });
  return true;
}

export function queueReplicaSearchRange(db: ZoteroDatabase): boolean {
  const queued = db.get(itemIndexMetaValue({ key: "queued" }));
  if (queued === undefined) return false;
  const after = queued.value;
  const { high } = db.get(nextItemRange({ after, limit: QUEUE_RANGE }))!;
  if (high === null) {
    db.run(endItemQueue());
    return false;
  }
  db.run(queueItemRange({ after, high }));
  writeItemIndexValues(db, { queued: high });
  return true;
}

export function finishReplicaSearchIndex(db: ZoteroDatabase): void {
  db.run("drop table itemIndexPending");
}
