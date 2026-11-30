import { Schema } from "effect";

import { SearchComponentSchema } from "./search-index-state.ts";

export class SearchIndexBuilding extends Schema.TaggedError<
  SearchIndexBuilding,
  { readonly brand: unique symbol }
>()("SearchIndexBuilding", {
  done: Schema.Int,
  total: Schema.Int,
}) {}

export class SearchIndexIncomplete extends Schema.TaggedError<
  SearchIndexIncomplete,
  { readonly brand: unique symbol }
>()("SearchIndexIncomplete", { message: Schema.String }) {}

export class SearchComponentMissing extends Schema.TaggedError<
  SearchComponentMissing,
  { readonly brand: unique symbol }
>()("SearchComponentMissing", { component: SearchComponentSchema }) {}
