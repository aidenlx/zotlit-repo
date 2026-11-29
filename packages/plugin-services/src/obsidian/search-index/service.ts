import type { PackStatusApi } from "#obsidian/managed-binary/pack-status.ts";
import { Context, Effect, Layer, Stream } from "effect";

import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { SearchComponent } from "#obsidian/item-lookup/search-component.ts";
import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";
import { makePackStatus } from "#obsidian/managed-binary/pack-status.ts";

export class SearchIndex extends Context.Service<SearchIndex, PackStatusApi>()(
  "zotlit/search-index/SearchIndex",
) {}

export const layerSearchIndex = Layer.effect(
  SearchIndex,
  Effect.gen(function* () {
    const platform = yield* ResourcePackPlatform;
    const zoteroReads = yield* ZoteroReads;
    const component = yield* SearchComponent;
    const indexStatus = Effect.suspend(() =>
      zoteroReads.reads.SearchIndexStatus(),
    ).pipe(
      Effect.catch((error) =>
        Effect.map(platform.locate, (location): PackBinaryStatus =>
          location
            ? { kind: "failed", detail: error.message }
            : { kind: "pack-absent" },
        ),
      ),
    );
    const { check, checkChanged, current, changes } = yield* makePackStatus(
      component.missing.pipe(
        Effect.filterOrElse(
          (missing): missing is PackBinaryStatus => missing !== null,
          () => indexStatus,
        ),
      ),
    );
    if (component.changes)
      yield* component.changes.pipe(
        Stream.runForEach(() => checkChanged),
        Effect.forkScoped({ startImmediately: true }),
      );
    yield* platform.changes.pipe(
      Stream.runForEach(() => checkChanged),
      Effect.forkScoped({ startImmediately: true }),
    );
    let degraded = false;
    yield* zoteroReads.changes.pipe(
      Stream.runForEach(({ state }) =>
        Effect.suspend(() => {
          const servesAgain = degraded && state !== "degraded";
          degraded = state === "degraded";
          return servesAgain ? checkChanged : Effect.void;
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    return { check, current, changes };
  }),
);
