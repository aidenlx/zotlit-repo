import type { SearchComponentMissing } from "#obsidian/item-lookup/search-state.ts";
import { Effect, Layer } from "effect";

import { SearchTokenizer } from "./service.ts";

import { SearchComponent } from "#obsidian/item-lookup/search-component.ts";

export const layerSearchComponent = Layer.effect(
  SearchComponent,
  Effect.gen(function* () {
    const tokenizer = yield* SearchTokenizer;
    return SearchComponent.of({
      missing: Effect.gen(function* () {
        const status = (yield* tokenizer.current) ?? (yield* tokenizer.check);
        if (status.kind === "ready") return null;
        const platform = yield* tokenizer.unsupported;
        return {
          component: "search-tokenizer",
          cause:
            status.kind === "failed" && platform !== null
              ? { kind: "unsupported-platform", platform }
              : status,
        } satisfies SearchComponentMissing;
      }).pipe(Effect.withSpan("SearchComponent.missing")),
      changes: tokenizer.changes,
    });
  }),
);
