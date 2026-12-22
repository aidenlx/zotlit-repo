import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

interface PdfNote {
  readonly needsReader: boolean;
  readonly searchable: number;
  readonly noText: number;
  readonly fileMissing: number;
}

export function pdfNote(pdfs: PdfTextState | null): PdfNote | null {
  if (pdfs === null) return null;
  const { readerConnected, unread, ...counts } = pdfs;
  const needsReader = !readerConnected && unread > 0;
  return needsReader || Object.values(counts).some((count) => count > 0)
    ? { needsReader, ...counts }
    : null;
}

/** A PDF whose file is not on this computer is not one that ZotLit reads, so neither number counts it. */
export function pdfReading(
  pdfs: PdfTextState | null,
): { readonly done: number; readonly total: number } | null {
  if (!pdfs?.readerConnected || pdfs.unread === 0) return null;
  const done = pdfs.searchable + pdfs.noText;
  return { done, total: done + pdfs.unread };
}

export const pdfNoteText = ({
  needsReader,
  searchable,
  noText,
  fileMissing,
}: PdfNote): string =>
  [
    needsReader && m.search_view_pdfs_need_reader(),
    searchable > 0 && m.search_view_pdfs_searchable({ count: searchable }),
    noText > 0 && m.search_view_pdfs_no_text({ count: noText }),
    fileMissing > 0 && m.search_view_pdfs_missing({ count: fileMissing }),
  ]
    .filter((sentence) => sentence !== false)
    .join(" ");
