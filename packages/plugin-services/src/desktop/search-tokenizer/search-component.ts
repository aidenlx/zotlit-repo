import { Effect, Layer } from "effect";

import { SearchTokenizer } from "./service.ts";

import {
  SEARCH_INDEX_ROW,
  SearchComponent,
} from "#obsidian/item-lookup/search-component.ts";

export const layerSearchComponent = Layer.effect(
  SearchComponent,
  Effect.gen(function* () {
    const tokenizer = yield* SearchTokenizer;
    return SearchComponent.of({
      missing: Effect.gen(function* () {
        const status = (yield* tokenizer.current) ?? (yield* tokenizer.check);
        return status.kind === "ready" ? null : status;
      }),
      indexRow: SEARCH_INDEX_ROW,
      changes: tokenizer.changes,
    });
  }),
);
