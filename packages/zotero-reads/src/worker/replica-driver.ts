import type { ZoteroDatabase } from "@zotlit/db";
import { searchSizes } from "@zotlit/db/search";
import type { SearchSizes } from "@zotlit/db/search";

export interface ReplicaWrites {
  readonly statements: number;
  readonly changes: number;
}

export interface ReplicaHandle {
  readonly db: ZoteroDatabase;
  readonly statements: () => number;
  readonly changes: () => number;
  readonly inTransaction: () => boolean;
  readonly exec: (sql: string) => void;
  readonly commitApply: () => void;
  readonly checkpoint: () => void;
  readonly renew: () => ZoteroDatabase;
  readonly close: () => void;
}

export const SEARCH_BUDGET_MIB = 8;

const ACTIVE_INDEX_CACHE_KIB = searchSizes(SEARCH_BUDGET_MIB).cacheKiB;

export function replicaSearchBudgetMiB(budgetBytes: number): number {
  return Math.floor(budgetBytes / (4 * 1024 * 1024));
}

export function replicaSearchSizes(budgetBytes: number): SearchSizes {
  return searchSizes(replicaSearchBudgetMiB(budgetBytes));
}

export interface FullTextIndex {
  readonly tokenizerVersion: number;
  readonly sizes: SearchSizes;
}

export interface ReplicaDriver {
  readonly fullText?: FullTextIndex;
  readonly open: (file: string) => ReplicaHandle;
  readonly remove: (file: string) => void;
  readonly close: () => void;
}

export function replicaMemoryPragmas(
  budgetBytes: number,
  fullText: boolean,
): string {
  const kib = Math.floor(budgetBytes / 1024);
  const mainKiB = Math.floor(kib / 8);
  return [
    "pragma temp_store = file",
    `pragma main.cache_size = -${fullText ? Math.min(mainKiB, ACTIVE_INDEX_CACHE_KIB) : mainKiB}`,
    `pragma temp.cache_size = -${Math.floor(kib / 128)}`,
  ].join("; ");
}
