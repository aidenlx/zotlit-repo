import type { ReplicaDriver, ReplicaHandle } from "#worker/replica-driver.ts";
import { mkdirSync, rmSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { connectClient } from "@zotlit/db/client/node";
import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";

import { loadSearchTokenizer } from "./search-tokenizer.ts";

import {
  replicaMemoryPragmas,
  replicaSearchSizes,
} from "#worker/replica-driver.ts";

const JOURNAL_SIZE_LIMIT = 4 * 1024 * 1024;
const STAGING_CHECKPOINT_PAGES = 1_000;

const PRAGMAS = [
  "pragma locking_mode = exclusive",
  "pragma journal_mode = wal",
  `pragma wal_autocheckpoint = ${STAGING_CHECKPOINT_PAGES}`,
  "pragma synchronous = normal",
  `pragma journal_size_limit = ${JOURNAL_SIZE_LIMIT}`,
  "pragma foreign_keys = off",
].join("; ");

export interface SearchTokenizerFile {
  readonly library: string;
  readonly version: number;
}

export function nodeReplicaDriver(
  directory: string,
  {
    budgetBytes = workerMemoryBudgetBytes(totalmem()),
    searchTokenizer = null,
  }: {
    budgetBytes?: number;
    searchTokenizer?: SearchTokenizerFile | null;
  } = {},
): ReplicaDriver {
  const pragmas = `${PRAGMAS}; ${replicaMemoryPragmas(budgetBytes, searchTokenizer !== null)}`;
  return {
    ...(searchTokenizer !== null && {
      fullText: {
        tokenizerVersion: searchTokenizer.version,
        sizes: replicaSearchSizes(budgetBytes),
      },
    }),
    open: (file): ReplicaHandle => {
      mkdirSync(directory, { recursive: true });
      const sqlite = new DatabaseSync(join(directory, file), {
        allowExtension: searchTokenizer !== null,
      });
      try {
        if (searchTokenizer !== null)
          loadSearchTokenizer(sqlite, searchTokenizer.library);
        sqlite.exec(pragmas);
        sqlite.exec("begin immediate; commit");
      } catch (cause) {
        sqlite.close();
        throw cause;
      }
      let statements = 0;
      const exec = (text: string) => {
        statements++;
        sqlite.exec(text);
      };
      const client = () =>
        connectClient(sqlite, {
          jit: true,
          logger: { logQuery: () => void statements++ },
        });
      let database = client();
      return {
        get db() {
          return database;
        },
        statements: () => statements,
        changes: () => {
          const total = sqlite
            .prepare("select total_changes() as changes")
            .get();
          if (!total) throw new Error("SQLite returned no total of changes");
          return Number(total.changes);
        },
        inTransaction: () => sqlite.isTransaction,
        exec,
        commitApply: () => {
          exec("pragma wal_autocheckpoint = 0");
          try {
            exec("commit");
          } finally {
            exec(`pragma wal_autocheckpoint = ${STAGING_CHECKPOINT_PAGES}`);
          }
        },
        checkpoint: () => {
          statements++;
          const result = sqlite
            .prepare("pragma wal_checkpoint(truncate)")
            .get();
          if (result?.busy !== 0)
            throw new Error("The write-ahead log of the replica stayed in use");
        },
        renew: () => {
          database = client();
          return database;
        },
        close: () => sqlite.close(),
      };
    },
    remove: (file) => {
      for (const name of [file, `${file}-journal`, `${file}-wal`])
        rmSync(join(directory, name), { force: true });
    },
    close: () => undefined,
  };
}
