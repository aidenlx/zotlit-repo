import type { Stream } from "effect";
import { Context, Effect, Layer } from "effect";

import type { SearchComponentMissing } from "./search-state.ts";

export const SEARCH_COMPONENT_ROW = "settings_search_tokenizer";
export const SEARCH_INDEX_ROW = "settings_search_index";
export const ONLINE_STATUS_ROW = "settings_online_status";

export class SearchComponent extends Context.Service<
  SearchComponent,
  {
    readonly missing: Effect.Effect<SearchComponentMissing | null>;
    readonly changes?: Stream.Stream<unknown>;
  }
>()("zotlit/item-lookup/SearchComponent") {}

export const layerSearchComponentInEngine = Layer.succeed(
  SearchComponent,
  SearchComponent.of({
    missing: Effect.succeed(null).pipe(
      Effect.withSpan("SearchComponent.missing"),
    ),
  }),
);
