import { Schema } from "effect";

export const PackBinaryRefusalSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("pack-absent") }),
  Schema.Struct({ kind: Schema.Literal("pack-outdated") }),
  Schema.Struct({ kind: Schema.Literal("plugin-outdated") }),
  Schema.Struct({ kind: Schema.Literal("pack-damaged") }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    detail: Schema.String,
    restartable: Schema.optionalKey(Schema.Literal(true)),
  }),
]);

/** `pack`: the Resource Pack gave no worker script, so the researcher installs or updates it. */
export class DbUnavailable extends Schema.TaggedError<
  DbUnavailable,
  { readonly brand: unique symbol }
>()("DbUnavailable", {
  message: Schema.String,
  pack: Schema.optionalKey(PackBinaryRefusalSchema),
}) {}

export class ReadTooLarge extends Schema.TaggedError<
  ReadTooLarge,
  { readonly brand: unique symbol }
>()("ReadTooLarge", {
  reason: Schema.Literals(["request", "record", "queue"]),
  maximumItemKeys: Schema.optionalKey(Schema.Int),
}) {
  override get message(): string {
    switch (this.reason) {
      case "queue":
        return "The online library is busy. Try again when the current read finishes.";
      case "record":
        return "This record is too large to read from the online library.";
      case "request":
        return "This online library result is too large. Select fewer items or narrow the query.";
    }
  }
}
