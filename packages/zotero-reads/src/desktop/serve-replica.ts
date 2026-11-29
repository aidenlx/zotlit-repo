import type { WebRootOptions } from "#worker/serve-web-api.ts";
import type { WorkerScope } from "#worker/worker-launch.ts";
import { Effect } from "effect";
import { basename, dirname } from "node:path";

import { searchSizes } from "@zotlit/db/search";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

import { ReplicaWorkerInitSchema } from "#contract/web-worker-rpc.ts";
import {
  layerAbsentItemSearch,
  layerFullTextItemSearch,
  NO_SEARCH_TOKENIZER,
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
          nodeReplicaDriver(dirname(init.replicaPath), init.searchTokenizer),
        ),
      file: (init) => basename(init.replicaPath),
      itemSearch: (init) =>
        init.searchTokenizer === null
          ? layerAbsentItemSearch(NO_SEARCH_TOKENIZER)
          : layerFullTextItemSearch({
              slipTerms: searchSizes(SEARCH_BUDGET_MIB).slipTerms,
              tokenizerVersion: init.searchTokenizer.version,
            }),
    },
    options,
  );
}
