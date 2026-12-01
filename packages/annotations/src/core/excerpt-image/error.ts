import { Schema } from "effect";

export class ExcerptImageError extends Schema.TaggedError<
  ExcerptImageError,
  { readonly brand: unique symbol }
>()("ExcerptImageError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export class ExcerptCacheWriteError extends Schema.TaggedError<
  ExcerptCacheWriteError,
  { readonly brand: unique symbol }
>()("ExcerptCacheWriteError", { cause: Schema.Defect() }) {}
