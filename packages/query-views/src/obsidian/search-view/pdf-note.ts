import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

type NoReader = Extract<PdfTextState, { _tag: "NoReader" }>;

/** False: no PDF has a text yet, so a search says nothing about the pages. */
export const searchesPdfs = (pdfs: PdfTextState | null): boolean =>
  pdfs !== null && (pdfs._tag !== "NoReader" || pdfs.hasTexts);

type PdfFooter =
  | NoReader
  | { readonly _tag: "Reading"; readonly done: number; readonly total: number };

/** The line below the list. The help and the answer with no paper say themselves that the Reader is missing. */
export function pdfFooter(
  pdfs: PdfTextState | null,
  listsMatches: boolean,
): PdfFooter | null {
  switch (pdfs?._tag) {
    case "NoReader":
      return listsMatches ? pdfs : null;
    case "Reading": {
      // A PDF whose file is not on this computer is not one that ZotLit reads, so neither number counts it.
      const done = pdfs.searchable + pdfs.noText;
      return { _tag: "Reading", done, total: done + pdfs.unread };
    }
    default:
      return null;
  }
}

export const pdfFooterText = (footer: PdfFooter): string =>
  footer._tag === "NoReader"
    ? noReaderText(footer)
    : m.search_view_reading_pdfs(footer);

const noReaderText = ({ hasTexts }: NoReader): string =>
  hasTexts
    ? m.search_view_pdfs_need_reader_for_new()
    : m.search_view_pdfs_need_reader();

export function pdfNoteText(pdfs: PdfTextState | null): string | null {
  if (pdfs === null) return null;
  if (pdfs._tag === "NoReader") return noReaderText(pdfs);
  const { searchable, noText, fileMissing } = pdfs;
  const sentences = [
    searchable > 0 && m.search_view_pdfs_searchable({ count: searchable }),
    noText > 0 && m.search_view_pdfs_no_text({ count: noText }),
    fileMissing > 0 && m.search_view_pdfs_missing({ count: fileMissing }),
  ].filter((sentence) => sentence !== false);
  return sentences.length > 0 ? sentences.join(" ") : null;
}
