import type { Stream } from "effect";
import { Context } from "effect";

interface PdfCounts {
  readonly searchable: number;
  /** PDFs with no text, such as scans, and PDFs that the Reader cannot read. */
  readonly noText: number;
  readonly fileMissing: number;
}

export type PdfTextState =
  /** Nothing reads the PDFs. A search finds the texts of an earlier reading. */
  | { readonly _tag: "NoReader"; readonly hasTexts: boolean }
  | ({ readonly _tag: "Reading"; readonly unread: number } & PdfCounts)
  | ({ readonly _tag: "Done" } & PdfCounts);

export class PdfTextReading extends Context.Service<
  PdfTextReading,
  {
    /** Null: nothing is known yet, or the source keeps no text of its PDFs. */
    readonly changes: Stream.Stream<PdfTextState | null>;
  }
>()("zotlit/pdf-text/PdfTextReading") {}
