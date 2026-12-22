import type { ReplicaPlace } from "#__fixtures__/replica-store-suite.ts";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { loadSqliteWasm } from "@zotlit/sqlite/wasm";
import type { SqliteWasm } from "@zotlit/sqlite/wasm";

import { wasmReplicaDriver } from "./replica-driver-wasm.ts";

import { describeReplicaStore } from "#__fixtures__/replica-store-suite.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";

const require = createRequire(import.meta.url);
const wasm = readFileSync(
  require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
);

const loadEngine = () => loadSqliteWasm({ wasm, storage: "memory" });

function placeOn(engine: SqliteWasm): ReplicaPlace {
  return {
    driver: async () => {
      const driver = wasmReplicaDriver({ ...engine, close: () => undefined });
      let closed = false;
      const live = () => {
        if (closed) throw new Error("the replica driver is closed");
      };
      return {
        open: (file) => (live(), driver.open(file)),
        exists: (file) => (live(), driver.exists(file)),
        remove: (file) => (live(), driver.remove(file)),
        close: () => {
          closed = true;
        },
      };
    },
    leaveSidecars: (file) => {
      for (const name of [`${file}-journal`, `${file}-wal`]) {
        const sidecar = engine.open({ file: name });
        sidecar.exec("create table leftover (x)");
        sidecar.close();
      }
    },
    exists: (file) => engine.has(file),
    stopsInside: async () => {
      const next = await loadEngine();
      for (const file of REPLICA_FILES.filter((name) => engine.has(name))) {
        const bytes = (() => {
          using database = engine.open({ file });
          return database.export();
        })();
        using copy = next.open({ file });
        copy.import(bytes);
      }
      return placeOn(next);
    },
  };
}

describeReplicaStore("the wasm driver on memory storage", {
  place: async () => placeOn(await loadEngine()),
  applyMaintenanceStatements: 0,
  driverCasesOnly: true,
});
