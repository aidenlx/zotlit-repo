import type { Effect, Stream } from "effect";
import { Schema } from "effect";

export class ExportFileError extends Schema.TaggedError<
  ExportFileError,
  { readonly brand: unique symbol }
>()("ExportFileError", {
  message: Schema.String,
}) {}

export interface ExportFiles {
  readonly write: <E, R>(
    path: string,
    document: Stream.Stream<Uint8Array, E, R>,
  ) => Effect.Effect<number, E | ExportFileError, R>;
}
