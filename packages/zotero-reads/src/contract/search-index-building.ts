import { Schema } from "effect";

export class SearchIndexBuilding extends Schema.TaggedError<
  SearchIndexBuilding,
  { readonly brand: unique symbol }
>()("SearchIndexBuilding", { done: Schema.Int, total: Schema.Int }) {}

export class SearchIndexIncomplete extends Schema.TaggedError<
  SearchIndexIncomplete,
  { readonly brand: unique symbol }
>()("SearchIndexIncomplete", { message: Schema.String }) {}
