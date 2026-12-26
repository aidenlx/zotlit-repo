import type { ZoteroDatabase, ZoteroWriteDatabase } from "@zotlit/db";

export interface ReplicaWrites {
  readonly statements: number;
  readonly changes: number;
}

export interface ReplicaHandle {
  readonly db: ZoteroWriteDatabase;
  readonly statements: () => number;
  readonly changes: () => number;
  readonly inTransaction: () => boolean;
  readonly exec: (sql: string) => void;
  readonly run: (sql: string) => void;
  readonly commitApply: () => void;
  readonly checkpoint: () => void;
  readonly renew: () => ZoteroDatabase;
  readonly releaseMemory: () => void;
  readonly close: () => void;
}

/** The most SQLite memory that one search of the Search View may take. The largest one measured on a Pixel 7a took 14.27 MiB, in a library of 100,000 papers. */
export const SEARCH_BUDGET_MIB = 16;

/** The memory that `searchSizes` divides into the cache and the batches of an index build. */
export const INDEX_BUDGET_MIB = 8;

export const REPLICA_PAGE_SIZE = 4096;
export const REPLICA_CACHE_BYTES = 4 * 1024 * 1024;
export const REPLICA_TEMP_CACHE_BYTES = 256 * 1024;

export interface FullTextIndex {
  readonly tokenizerVersion: number;
}

export interface ReplicaDriver {
  readonly fullText?: FullTextIndex;
  readonly open: (file: string) => ReplicaHandle;
  readonly exists: (file: string) => boolean;
  readonly remove: (file: string) => void;
  readonly close: () => void;
}

export function replicaPragmas(platform: readonly string[]): string {
  return [
    `pragma page_size = ${REPLICA_PAGE_SIZE}`,
    ...platform,
    "pragma temp_store = file",
    `pragma cache_size = -${REPLICA_CACHE_BYTES / 1024}`,
    `pragma temp.cache_size = -${REPLICA_TEMP_CACHE_BYTES / 1024}`,
  ].join("; ");
}
