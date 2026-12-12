import type { ReplicaDriver, ReplicaHandle } from "#worker/replica-driver.ts";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { nodeConnection } from "@zotlit/db/client/node";

import { loadSearchTokenizer } from "./search-tokenizer.ts";

import { replicaPragmas } from "#worker/replica-driver.ts";

const JOURNAL_SIZE_LIMIT = 4 * 1024 * 1024;
const STAGING_CHECKPOINT_PAGES = 1_000;

const PRAGMAS = replicaPragmas([
  "pragma locking_mode = exclusive",
  "pragma journal_mode = wal",
  `pragma wal_autocheckpoint = ${STAGING_CHECKPOINT_PAGES}`,
  "pragma synchronous = normal",
  `pragma journal_size_limit = ${JOURNAL_SIZE_LIMIT}`,
  "pragma foreign_keys = off",
]);

export interface SearchTokenizerFile {
  readonly library: string;
  readonly version: number;
}

export function nodeReplicaDriver(
  directory: string,
  {
    searchTokenizer = null,
  }: {
    searchTokenizer?: SearchTokenizerFile | null;
  } = {},
): ReplicaDriver {
  return {
    ...(searchTokenizer !== null && {
      fullText: { tokenizerVersion: searchTokenizer.version },
    }),
    open: (file): ReplicaHandle => {
      mkdirSync(directory, { recursive: true });
      const sqlite = new DatabaseSync(join(directory, file), {
        allowExtension: searchTokenizer !== null,
      });
      try {
        if (searchTokenizer !== null)
          loadSearchTokenizer(sqlite, searchTokenizer.library);
        sqlite.exec(PRAGMAS);
        sqlite.exec("begin immediate; commit");
      } catch (cause) {
        sqlite.close();
        throw cause;
      }
      let statements = 0;
      let counting = true;
      const connection = nodeConnection(sqlite, {
        jit: true,
        logger: {
          logQuery: () => {
            if (counting) statements++;
          },
        },
      });
      let database = connection.client();
      const run = (text: string) => {
        database.run(text);
      };
      return {
        get db() {
          return database;
        },
        statements: () => statements,
        changes: () => {
          counting = false;
          try {
            const total = database.get<{ changes: number }>(
              "select total_changes() as changes",
            );
            if (!total) throw new Error("SQLite returned no total of changes");
            return Number(total.changes);
          } finally {
            counting = true;
          }
        },
        inTransaction: () => sqlite.isTransaction,
        exec: (text) => {
          statements++;
          sqlite.exec(text);
        },
        run,
        commitApply: () => {
          run("pragma wal_autocheckpoint = 0");
          try {
            run("commit");
          } finally {
            run(`pragma wal_autocheckpoint = ${STAGING_CHECKPOINT_PAGES}`);
          }
        },
        checkpoint: () => {
          const result = database.get<{ busy: number }>(
            "pragma wal_checkpoint(truncate)",
          );
          if (result?.busy !== 0)
            throw new Error("The write-ahead log of the replica stayed in use");
        },
        renew: () => {
          database = connection.client();
          return database;
        },
        releaseStatements: () => undefined,
        close: () => sqlite.close(),
      };
    },
    exists: (file) => existsSync(join(directory, file)),
    remove: (file) => {
      for (const name of [file, `${file}-journal`, `${file}-wal`])
        rmSync(join(directory, name), { force: true });
    },
    close: () => undefined,
  };
}
