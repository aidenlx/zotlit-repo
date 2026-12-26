import type { SearchComponentMissing } from "#obsidian/item-lookup/search-state.ts";
import { Effect, Layer } from "effect";

import { SearchTokenizer } from "./service.ts";

import { SearchComponent } from "#obsidian/item-lookup/search-component.ts";

export const layerSearchComponent = Layer.effect(
  SearchComponent,
  Effect.map(SearchTokenizer, ({ status }) =>
    SearchComponent.of({
      missing: Effect.map(status, (now): SearchComponentMissing | null =>
        now.kind === "ready"
          ? null
          : { component: "search-tokenizer", cause: now },
      ).pipe(Effect.withSpan("SearchComponent.missing")),
    }),
  ),
);
