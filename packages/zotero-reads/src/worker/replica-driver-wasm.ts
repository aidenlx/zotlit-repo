import type { SqliteWasm } from "@zotlit/sqlite/wasm";

import type {
  BesideReaders,
  ReplicaDriver,
  ReplicaHandle,
} from "./replica-driver.ts";
import { replicaPragmas } from "./replica-driver.ts";

const PRAGMAS = replicaPragmas([
  "pragma locking_mode = exclusive",
  "pragma journal_mode = truncate",
  "pragma synchronous = normal",
  "pragma foreign_keys = off",
]);

/** Small, because WebAssembly memory never gets smaller. */
const READER_CACHE_BYTES = 1024 * 1024;

const READER_PRAGMAS = `${replicaPragmas([])}; pragma cache_size = -${READER_CACHE_BYTES / 1024}`;

export function wasmReplicaDriver(
  engine: SqliteWasm,
  {
    tokenizerVersion = null,
    pages,
  }: {
    readonly tokenizerVersion?: number | null;
    /** The page store of the files of `engine`: a read-only connection to it reads the last commit. */
    readonly pages?: Pick<BesideReaders, "prepareCommit" | "moveCommitted">;
  } = {},
): ReplicaDriver {
  return {
    ...(tokenizerVersion !== null && {
      fullText: { tokenizerVersion },
    }),
    open: (file): ReplicaHandle => {
      let statements = 0;
      let counting = true;
      const database = engine.open({
        file,
        observe: () => {
          if (counting) statements++;
        },
      });
      try {
        database.exec(PRAGMAS);
      } catch (cause) {
        database.close();
        throw cause;
      }
      const run = (text: string) => {
        statements++;
        database.run(text);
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
        exec: (text) => {
          statements++;
          database.exec(text);
        },
        run,
        commitApply: () => run("commit"),
        checkpoint: () => undefined,
        renew: () => database.renew(),
        ...(pages && {
          besideReaders: {
            prepareCommit: pages.prepareCommit,
            moveCommitted: pages.moveCommitted,
            openLastCommit: () => {
              const reader = engine.open({ file, readOnly: true });
              try {
                reader.exec(READER_PRAGMAS);
              } catch (cause) {
                reader.close();
                throw cause;
              }
              return { db: reader.db, close: () => reader.close() };
            },
          },
        }),
        // FTS5 never makes the hash table of its pending terms smaller. After a
        // build it holds 0.43 MiB until the schema loads again. With that, the
        // memory test at 100,000 papers goes above its cap of 6.75 MiB.
        releaseMemory: () => {
          database.releaseStatements();
          database.exec("pragma writable_schema = reset");
        },
        close: () => database.close(),
      };
    },
    exists: (file) => engine.has(file),
    remove: (file) => {
      engine.remove(file);
    },
    close: () => engine.close(),
  };
}
