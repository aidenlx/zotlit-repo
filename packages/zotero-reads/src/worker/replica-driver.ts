import type { ZoteroDatabase } from "@zotlit/db";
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
