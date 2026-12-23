import { djb2a } from "@zotlit/protocol";
import { ZOTERO_VOCABULARY } from "@zotlit/zotero-types/vocabulary";

import {
  REPLICA_CHARSETS,
  REPLICA_INDEX_DDL,
  REPLICA_SCHEMA_VERSIONS,
  REPLICA_TABLE_DDL,
} from "./schema.ts";
import { BUILD_DDL, SYNC_DDL } from "./sync-tables.ts";

export interface ReplicaFileShape {
  readonly pageSize: number;
  readonly fullText: boolean;
}

export function replicaStamp({ pageSize, fullText }: ReplicaFileShape): number {
  const shape = JSON.stringify([
    REPLICA_TABLE_DDL,
    REPLICA_INDEX_DDL,
    REPLICA_SCHEMA_VERSIONS,
    REPLICA_CHARSETS,
    ZOTERO_VOCABULARY.version,
    SYNC_DDL,
    BUILD_DDL,
    fullText,
    pageSize,
  ]);
  const hash = djb2a(shape) >>> 2;
  return hash !== 0 ? hash : 1;
}
