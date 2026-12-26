import { Schema } from "effect";

export class DbUnavailable extends Schema.TaggedError<
  DbUnavailable,
  { readonly brand: unique symbol }
>()("DbUnavailable", {
  message: Schema.String,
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
