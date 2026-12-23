import {
  countSentences,
  preparingProgress,
} from "@zotlit/annotations/obsidian/pdf-text/counts.ts";
import type {
  NoReading,
  PdfTextState,
} from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

const readsNoPdf = (pdfs: PdfTextState): pdfs is NoReading =>
  pdfs._tag === "NoReader" || pdfs._tag === "Off";

/** False: no PDF has a text that a search can find, so a search says nothing about the pages. */
export const searchesPdfs = (pdfs: PdfTextState | null): boolean =>
  pdfs !== null && (!readsNoPdf(pdfs) || pdfs.searchable > 0);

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
  switch (pdfs?._tag) {
    case "NoReader":
    case "Off":
      return listsMatches ? pdfs : null;
    case "Preparing":
      return { _tag: "Preparing", ...preparingProgress(pdfs) };
    case "Done":
      return listsMatches && pdfs.unreadFileMissing > 0
        ? { _tag: "FileMissing", count: pdfs.unreadFileMissing }
        : null;
    default:
      return null;
  }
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
  if (readsNoPdf(pdfs)) return noReadingText(pdfs);
  return countSentences(pdfs).join(" ") || null;
}
