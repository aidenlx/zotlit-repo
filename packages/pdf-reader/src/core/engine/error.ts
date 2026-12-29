import { Schema } from "effect";

const PdfLoadFailure = Schema.Literals([
  "unreadable",
  "changed",
  "invalid",
  "password-required",
  "password-incorrect",
  "too-large",
  "in-icloud",
  "aborted",
  "engine-disposed",
  "pdfjs-data",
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

/** Whether a read failed with the source's `changed` refusal, after which a watched source loads the file again. */
export function changedRead(error: PdfLoadError): boolean {
  const { cause } = error;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "reason" in cause &&
    cause.reason === "changed"
  );
}

export class PdfRenderError extends Schema.TaggedError<
  PdfRenderError,
  { readonly brand: unique symbol }
>()("PdfRenderError", { cause: Schema.Defect() }) {}
