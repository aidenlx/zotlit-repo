import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

/** What the view says of the PDFs of the library when it lists no paper. */
interface PdfNote {
  /** ZotLit needs ZotLit Reader to read the PDFs that it did not read yet. */
  readonly needsReader: boolean;
  readonly searchable: number;
  readonly noText: number;
  readonly missing: number;
}

export function pdfNote(pdfs: PdfTextState | null): PdfNote | null {
  if (pdfs === null) return null;
  const { reader, unread, ...counts } = pdfs;
  const needsReader = !reader && unread > 0;
  return needsReader || Object.values(counts).some((count) => count > 0)
    ? { needsReader, ...counts }
    : null;
}

/** The progress while ZotLit reads the PDFs of the library: many minutes for a large one. */
export function pdfReading(
  pdfs: PdfTextState | null,
): { readonly done: number; readonly total: number } | null {
  if (!pdfs?.reader || pdfs.unread === 0) return null;
  const done = pdfs.searchable + pdfs.noText + pdfs.missing;
  return { done, total: done + pdfs.unread };
}

export const pdfNoteText = ({
  needsReader,
  searchable,
  noText,
  missing,
}: PdfNote): string =>
  [
    needsReader && m.search_view_pdfs_need_reader(),
    searchable > 0 && m.search_view_pdfs_searchable({ count: searchable }),
    noText > 0 && m.search_view_pdfs_no_text({ count: noText }),
    missing > 0 && m.search_view_pdfs_missing({ count: missing }),
  ]
    .filter((sentence) => sentence !== false)
    .join(" ");
