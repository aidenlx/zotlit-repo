import type { ZoteroDatabase } from "#client/database.ts";

import { ZOTERO_VOCABULARY } from "@zotlit/zotero-types/vocabulary";

import {
  REPLICA_CHARSETS,
  REPLICA_SCHEMA_VERSIONS,
  REPLICA_TABLE_DDL,
  REPLICA_TABLE_INDEX_DDL,
} from "./schema.ts";
import { createUserLibrary } from "./sql/createUserLibrary.sql";
import { writeAccount } from "./sql/writeAccount.sql";
import { writeCharsets } from "./sql/writeCharsets.sql";
import { writeLocalUserKey } from "./sql/writeLocalUserKey.sql";
import { writeSchemaVersions } from "./sql/writeSchemaVersions.sql";
import { BUILD_DDL, SYNC_DDL } from "./sync-tables.ts";
import { writeVocabulary } from "./vocabulary.ts";

import { USER_LIBRARY_ID } from "#lib/constants.ts";

export interface CreateReplicaOptions {
  randomBytes?: (length: number) => Uint8Array;
}

const LOCAL_USER_KEY_PREFIX = "replica-";
const LOCAL_USER_KEY_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const LOCAL_USER_KEY_LENGTH = 16;

export function createReplica(
  db: ZoteroDatabase,
  { randomBytes = defaultRandomBytes }: CreateReplicaOptions = {},
): void {
  for (const statement of [...REPLICA_TABLE_DDL, ...REPLICA_TABLE_INDEX_DDL])
    db.run(statement);
  db.run(
    writeSchemaVersions({
      versions: JSON.stringify({
        ...REPLICA_SCHEMA_VERSIONS,
        globalSchema: ZOTERO_VOCABULARY.version,
      }),
    }),
  );
  writeVocabulary(db);
  db.run(writeCharsets({ rows: JSON.stringify(REPLICA_CHARSETS) }));
  db.run(createUserLibrary({ libraryID: USER_LIBRARY_ID }));
  const bytes = randomBytes(LOCAL_USER_KEY_LENGTH);
  const key =
    LOCAL_USER_KEY_PREFIX +
    Array.from(
      bytes,
      (byte) => LOCAL_USER_KEY_ALPHABET[byte % LOCAL_USER_KEY_ALPHABET.length],
    ).join("");
  db.run(writeLocalUserKey({ key }));
  for (const statement of [...SYNC_DDL, ...BUILD_DDL]) db.run(statement);
}

function defaultRandomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export interface ReplicaAccount {
  readonly userID: number;
  readonly username: string;
}

export function writeReplicaAccount(
  db: ZoteroDatabase,
  { userID, username }: ReplicaAccount,
): void {
  db.run(writeAccount({ userID, username }));
}
