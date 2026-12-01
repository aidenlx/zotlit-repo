import { Schema } from "effect";

const PdfLoadFailure = Schema.Literals([
  "unreadable",
  "invalid",
  "password-required",
  "password-incorrect",
  "aborted",
  "engine-disposed",
]);

export type PdfLoadFailure = typeof PdfLoadFailure.Type;

export class PdfLoadError extends Schema.TaggedError<
  PdfLoadError,
  { readonly brand: unique symbol }
>()("PdfLoadError", {
  reason: PdfLoadFailure,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `The PDF could not be loaded: ${this.reason}`;
  }
}

export class PdfRenderError extends Schema.TaggedError<
  PdfRenderError,
  { readonly brand: unique symbol }
>()("PdfRenderError", { cause: Schema.Defect() }) {}
