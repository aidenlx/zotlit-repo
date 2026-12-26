import { Effect, Layer } from "effect";

import { testReads } from "./reads.ts";
import type { TestReads } from "./reads.ts";
import { mobileWebApiSource } from "./web-api.ts";
import type { WebApiSourceOptions } from "#worker/web-api-source.ts";
import type { SeededApi } from "./web-api.ts";
import type { HandlersOptions } from "#worker/handlers.ts";
import { makeInProcessClient } from "#worker/in-process.ts";
import { layerFullTextItemSearch } from "#worker/item-search.ts";
import { layerAbsentFileSystem } from "#worker/serve-web-api.ts";
import { sha256Hex } from "#worker/snapshot/sha256.ts";

export function webApiReadsService(
  seeded: SeededApi,
  handlers?: Partial<HandlersOptions>,
  source?: Partial<WebApiSourceOptions>,
): TestReads {
  return testReads(
    Effect.gen(function* () {
      const services = yield* Layer.build(
        Layer.merge(mobileWebApiSource(seeded, source), layerAbsentFileSystem),
      );
      return yield* Effect.provideContext(
        makeInProcessClient({
          snapshotRevision: sha256Hex,
          itemSearch: layerFullTextItemSearch({
            slipTerms: 8,
          }),
          ...handlers,
        }),
        services,
      );
    }),
  );
}
