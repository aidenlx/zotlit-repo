import type { WebWorkerInit } from "#contract/web-worker-rpc.ts";
import { Effect } from "effect";

import { searchSizes } from "@zotlit/db/search";
import { MOBILE_TEXT_START } from "@zotlit/db/search/limits";
import { loadSqliteWasm } from "@zotlit/sqlite/wasm";
import type { SqliteWasm } from "@zotlit/sqlite/wasm";

import { toDbUnavailable } from "./connection.ts";
import type { FullTextOptions } from "./item-search.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { wasmReplicaDriver } from "./replica-driver-wasm.ts";
import { SEARCH_BUDGET_MIB } from "./replica-driver.ts";
import type { WebRootOptions } from "./serve-web-api.ts";
import { serveWebApiReads } from "./serve-web-api.ts";
import type { WorkerScope } from "./worker-launch.ts";

import { WebWorkerInitSchema } from "#contract/web-worker-rpc.ts";

export const REPLICA_POOL_CAPACITY = 12;

export const WEB_SEARCH: FullTextOptions = {
  slipTerms: searchSizes(SEARCH_BUDGET_MIB).slipTerms,
  textStart: MOBILE_TEXT_START,
};

const loadEngine = (init: WebWorkerInit): Promise<SqliteWasm> =>
  init.storage === "memory"
    ? loadSqliteWasm({ wasm: init.wasm, storage: "memory" })
    : loadSqliteWasm({
        wasm: init.wasm,
        storage: "opfs-sahpool",
        directory: init.config.poolDirectory,
        minimumCapacity: REPLICA_POOL_CAPACITY,
      });

export function serveZoteroReadsWeb(
  scope: WorkerScope,
  options: WebRootOptions,
): void {
  serveWebApiReads(
    scope,
    {
      init: WebWorkerInitSchema,
      driver: (init) =>
        Effect.tryPromise({
          try: () => loadEngine(init),
          catch: toDbUnavailable,
        }).pipe(
          Effect.map((engine) =>
            wasmReplicaDriver(engine, {
              tokenizerVersion: init.tokenizerVersion,
            }),
          ),
        ),
      itemSearch: () => layerFullTextItemSearch(WEB_SEARCH),
    },
    options,
  );
}
