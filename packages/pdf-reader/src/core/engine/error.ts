import { Schema } from "effect";

const PdfLoadFailure = Schema.Literals([
  "unreadable",
  "changed",
  "invalid",
  "password-required",
  "password-incorrect",
  "too-large",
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

export const PdfjsDataRefusal = Schema.Literals([
  "pack-absent",
  "pack-outdated",
  "reader-outdated",
  "pack-damaged",
]);

export type PdfjsDataRefusal = typeof PdfjsDataRefusal.Type;

/** The host has no PDF.js data for this reader: `page` is where the researcher installs or updates what is missing. */
export class PdfjsDataError extends Schema.TaggedError<
  PdfjsDataError,
  { readonly brand: unique symbol }
>()("PdfjsDataError", {
  refusal: PdfjsDataRefusal,
  page: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `The PDF.js data is not available: ${this.refusal}`;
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
