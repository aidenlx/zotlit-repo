import type { Effect, Stream } from "effect";
import { Context } from "effect";

/** What a search can read of the PDFs of the library. */
export interface PdfTextState {
  /** False: ZotLit Reader is not connected, so ZotLit reads no further PDF. */
  readonly reader: boolean;
  readonly searchable: number;
  /** PDFs with no text, such as scans, and PDFs that the Reader cannot open. */
  readonly noText: number;
  /** PDFs whose file is not on this computer. */
  readonly missing: number;
  readonly unread: number;
}

/** Reads the text of the PDFs of the library, one PDF at a time, while ZotLit Reader is connected. */
export class PdfTextReading extends Context.Service<
  PdfTextReading,
  {
    /** Null: the library was not listed yet, or its source keeps no text of its PDFs. */
    readonly current: Effect.Effect<PdfTextState | null>;
    readonly changes: Stream.Stream<PdfTextState | null>;
  }
>()("zotlit/pdf-text/PdfTextReading") {}
