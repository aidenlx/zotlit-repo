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

const FROZEN_FULL_TEXT_TABLES_MARK = [
  [
    1,
    [
      "create virtual table itemIndex using fts5(\n    title, shortTitle, creators, venue, year, tokenize = 'zotlit', prefix = '1 2')",
      "create virtual table itemIndexTerms using fts5vocab(itemIndex, row)",
      "create table itemIndexItems (\n    itemID integer primary key,\n    libraryID integer not null,\n    key text not null,\n    citationKey text not null,\n    modified text not null,\n    activity integer)",
      "create table itemIndexMeta (\n    key text primary key,\n    value integer not null) without rowid",
    ],
  ],
  [
    "create index if not exists itemIndexItemKeys on itemIndexItems (key)",
    "create index if not exists itemIndexCitationKeys on itemIndexItems (citationKey)",
    "create index if not exists itemIndexModified on itemIndexItems (modified desc, key)",
    "create index if not exists itemIndexActivity on itemIndexItems (activity desc, key, libraryID)",
  ],
  1,
] as const;

export function replicaStamp({ pageSize, fullText }: ReplicaFileShape): number {
  const shape = JSON.stringify([
    REPLICA_TABLE_DDL,
    REPLICA_INDEX_DDL,
    REPLICA_SCHEMA_VERSIONS,
    REPLICA_CHARSETS,
    ZOTERO_VOCABULARY.version,
    SYNC_DDL,
    BUILD_DDL,
    fullText ? FROZEN_FULL_TEXT_TABLES_MARK : null,
    pageSize,
  ]);
  const hash = djb2a(shape) >>> 2;
  return hash !== 0 ? hash : 1;
}
