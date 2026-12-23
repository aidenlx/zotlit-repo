import {
  countSentences,
  readingProgress,
} from "@zotlit/annotations/obsidian/pdf-text/counts.ts";
import type {
  NoReading,
  PdfTextState,
} from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

/** False: no PDF has a text yet, so a search says nothing about the pages. */
export const searchesPdfs = (pdfs: PdfTextState | null): boolean =>
  pdfs !== null && (!("hasTexts" in pdfs) || pdfs.hasTexts);

type PdfFooter =
  | NoReading
  | { readonly _tag: "Reading"; readonly done: number; readonly total: number };

/** The line below the list. The help and the answer with no paper say themselves why nothing reads the PDFs. */
export function pdfFooter(
  pdfs: PdfTextState | null,
  listsMatches: boolean,
): PdfFooter | null {
  switch (pdfs?._tag) {
    case "NoReader":
    case "Off":
      return listsMatches ? pdfs : null;
    case "Reading":
      return { _tag: "Reading", ...readingProgress(pdfs) };
    default:
      return null;
  }
}

export const pdfFooterText = (footer: PdfFooter): string =>
  footer._tag === "Reading"
    ? m.search_view_reading_pdfs(footer)
    : noReadingText(footer);

function noReadingText({ _tag, hasTexts }: NoReading): string {
  if (_tag === "NoReader")
    return hasTexts
      ? m.search_view_pdfs_need_reader_for_new()
      : m.search_view_pdfs_need_reader();
  const setting = m.settings_search_read_pdfs_name();
  return hasTexts
    ? m.search_view_pdfs_off_for_new({ setting })
    : m.search_view_pdfs_off({ setting });
}

export function pdfNoteText(pdfs: PdfTextState | null): string | null {
  if (pdfs === null) return null;
  if ("hasTexts" in pdfs) return noReadingText(pdfs);
  return countSentences(pdfs).join(" ") || null;
}
