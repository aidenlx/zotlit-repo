import type { Stream } from "effect";
import { Context } from "effect";

export interface PdfCounts {
  readonly searchable: number;
  /** PDFs with no text, such as scans, and PDFs that the Reader cannot read. */
  readonly noText: number;
  readonly fileMissing: number;
}

/** Nothing reads the PDFs. A search finds the texts of an earlier reading. */
export interface NoReading {
  /** With no Reader, the state is NoReader also when the reading is off. */
  readonly _tag: "NoReader" | "Off";
  readonly hasTexts: boolean;
}

export type PdfTextState =
  | NoReading
  | ({ readonly _tag: "Reading"; readonly unread: number } & PdfCounts)
  | ({ readonly _tag: "Done" } & PdfCounts);

export class PdfTextReading extends Context.Service<
  PdfTextReading,
  {
    /** Null: nothing is known yet, or the source keeps no text of its PDFs. */
    readonly changes: Stream.Stream<PdfTextState | null>;
  }
>()("zotlit/pdf-text/PdfTextReading") {}
