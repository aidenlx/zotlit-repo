import type { Effect, Stream } from "effect";
import { Context } from "effect";

export interface PdfTextState {
  /** False: ZotLit reads no further PDF. */
  readonly readerConnected: boolean;
  readonly searchable: number;
  /** PDFs with no text, such as scans, and PDFs that the Reader cannot open. */
  readonly noText: number;
  readonly fileMissing: number;
  readonly unread: number;
}

export class PdfTextReading extends Context.Service<
  PdfTextReading,
  {
    /** Null: the library was not listed yet, or its source keeps no text of its PDFs. */
    readonly current: Effect.Effect<PdfTextState | null>;
    readonly changes: Stream.Stream<PdfTextState | null>;
  }
>()("zotlit/pdf-text/PdfTextReading") {}
