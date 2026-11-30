import { openWasmClient } from "@zotlit/db/client/wasm";
import type { SqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";

import type { ReplicaDriver, ReplicaHandle } from "./replica-driver.ts";
import { replicaMemoryPragmas, replicaSearchSizes } from "./replica-driver.ts";

const PRAGMAS = [
  "pragma locking_mode = exclusive",
  "pragma journal_mode = truncate",
  "pragma synchronous = normal",
  "pragma foreign_keys = off",
].join("; ");

export function wasmReplicaDriver(
  engine: SqliteWasm,
  {
    budgetBytes = workerMemoryBudgetBytes(),
    tokenizerVersion = null,
  }: { budgetBytes?: number; tokenizerVersion?: number | null } = {},
): ReplicaDriver {
  const pragmas = `${PRAGMAS}; ${replicaMemoryPragmas(budgetBytes, tokenizerVersion !== null)}`;
  return {
    ...(tokenizerVersion !== null && {
      fullText: { tokenizerVersion, sizes: replicaSearchSizes(budgetBytes) },
    }),
    open: (file): ReplicaHandle => {
      let statements = 0;
      let counting = true;
      const database = openWasmClient(engine, {
        file,
        jit: true,
        logger: {
          logQuery: () => {
            if (counting) statements++;
          },
        },
      });
      try {
        database.exec(pragmas);
      } catch (cause) {
        database.close();
        throw cause;
      }
      const exec = (text: string) => {
        statements++;
        database.exec(text);
      };
      return {
        get db() {
          return database.db;
        },
        statements: () => statements,
        changes: () => {
          counting = false;
          try {
            const total = database.db.get<{ changes: number }>(
              "select total_changes() as changes",
            );
            if (!total) throw new Error("SQLite returned no total of changes");
            return Number(total.changes);
          } finally {
            counting = true;
          }
        },
        inTransaction: () => database.inTransaction(),
        exec,
        commitApply: () => exec("commit"),
        checkpoint: () => undefined,
        renew: () => database.renew(),
        close: () => database.close(),
      };
    },
    remove: (file) => {
      engine.remove(file);
    },
    close: () => engine.close(),
  };
}
