import type { WebRootOptions } from "#worker/serve-web-api.ts";
import type { WorkerScope } from "#worker/worker-launch.ts";
import { Effect } from "effect";
import { totalmem } from "node:os";

import { searchSizes } from "@zotlit/db/search";
import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

import { ReplicaWorkerInitSchema } from "#contract/web-worker-rpc.ts";
import {
  layerAbsentItemSearch,
  layerFullTextItemSearch,
} from "#worker/item-search.ts";
import { SEARCH_BUDGET_MIB } from "#worker/replica-driver.ts";
import { serveWebApiReads } from "#worker/serve-web-api.ts";

export function serveZoteroReadsReplica(
  scope: WorkerScope,
  options: WebRootOptions,
): void {
  serveWebApiReads(
    scope,
    {
      init: ReplicaWorkerInitSchema,
      driver: (init) =>
        Effect.sync(() =>
          nodeReplicaDriver(init.replicaFolder, {
            searchTokenizer: init.searchTokenizer,
          }),
        ),
      itemSearch: (init) =>
        init.searchTokenizer === null
          ? layerAbsentItemSearch
          : layerFullTextItemSearch({
              slipTerms: searchSizes(SEARCH_BUDGET_MIB).slipTerms,
            }),
    },
    {
      ...options,
      budgetBytes: options.budgetBytes ?? workerMemoryBudgetBytes(totalmem()),
    },
  );
}
