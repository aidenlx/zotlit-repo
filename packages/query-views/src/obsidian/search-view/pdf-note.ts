import {
  countSentences,
  preparingProgress,
} from "@zotlit/annotations/obsidian/pdf-text/counts.ts";
import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

type NoReading = Exclude<PdfTextState, { _tag: "On" }>;

/** False: no PDF has a text that a search can find now or later, so a search says nothing about the pages. */
export const searchesPdfs = (pdfs: PdfTextState | null): boolean =>
  pdfs !== null && (pdfs._tag === "On" || pdfs.searchable + pdfs.unindexed > 0);

type PdfFooter =
  | NoReading
  | {
      readonly _tag: "Preparing";
      readonly done: number;
      readonly total: number;
    }
  | { readonly _tag: "FileMissing"; readonly count: number };

/** With no matches, the help or the empty answer already says which PDFs a search leaves out. */
export function pdfFooter(
  pdfs: PdfTextState | null,
  listsMatches: boolean,
): PdfFooter | null {
  if (pdfs === null) return null;
  const progress = preparingProgress(pdfs);
  if (progress !== null) return { _tag: "Preparing", ...progress };
  if (!listsMatches) return null;
  if (pdfs._tag !== "On") return pdfs;
  return pdfs.fileMissing > 0
    ? { _tag: "FileMissing", count: pdfs.fileMissing }
    : null;
}

export function pdfFooterText(footer: PdfFooter): string {
  switch (footer._tag) {
    case "Preparing":
      return m.search_view_preparing_pdfs(footer);
    case "FileMissing":
      return m.search_view_pdfs_missing(footer);
    default:
      return noReadingText(footer);
  }
}

function noReadingText({ _tag, searchable }: NoReading): string {
  if (_tag === "NoReader")
    return searchable > 0
      ? m.search_view_pdfs_need_reader_for_new({ count: searchable })
      : m.search_view_pdfs_need_reader();
  const setting = m.settings_search_read_pdfs_name();
  return searchable > 0
    ? m.search_view_pdfs_off_for_new({ setting, count: searchable })
    : m.search_view_pdfs_off({ setting });
}

export function pdfNoteText(pdfs: PdfTextState | null): string | null {
  if (pdfs === null) return null;
  if (pdfs._tag === "On") return countSentences(pdfs).join(" ") || null;
  // The footer gives the progress, and a count of the searchable PDFs is not final.
  return preparingProgress(pdfs) === null ? noReadingText(pdfs) : null;
}
