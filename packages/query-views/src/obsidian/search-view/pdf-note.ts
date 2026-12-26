import {
  countSentences,
  preparingProgress,
} from "@zotlit/annotations/obsidian/pdf-text/counts.ts";
import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { CloudPagesState } from "./cloud-pages.ts";

/** What a search finds in the PDFs: in the texts on this device, or in those that ZotLit Cloud has. */
export type SearchedPdfs = PdfTextState | CloudPagesState;

type NoReading = Exclude<PdfTextState, { _tag: "On" }>;

/** Why ZotLit Cloud finds no page, which the person can change. */
const NO_CLOUD_PAGES = {
  CloudOff: () =>
    m.search_view_phone_pdfs_off({
      setting: m.settings_search_sync_pdf_text_name(),
    }),
  CloudNoPlan: () => m.search_view_phone_pdfs_need_plan(),
  CloudOffline: () => m.search_view_phone_pdfs_offline(),
  CloudFailed: () => m.search_view_phone_pdfs_failed(),
};
type NoCloudPages = { readonly _tag: keyof typeof NO_CLOUD_PAGES };

const isNoCloudPages = (pdfs: SearchedPdfs): pdfs is NoCloudPages =>
  pdfs._tag in NO_CLOUD_PAGES;

const isNoReading = (pdfs: SearchedPdfs): pdfs is NoReading =>
  pdfs._tag === "NoReader" || pdfs._tag === "Off";

/** False: no PDF has a text that a search can find now or later, so a search says nothing about the pages. */
export function searchesPdfs(pdfs: SearchedPdfs | null): boolean {
  if (pdfs === null || isNoCloudPages(pdfs)) return false;
  return !isNoReading(pdfs) || pdfs.searchable + pdfs.unindexed > 0;
}

type PdfFooter =
  | NoReading
  | NoCloudPages
  | { readonly _tag: "Searching" }
  | {
      readonly _tag: "Preparing";
      readonly done: number;
      readonly total: number;
    }
  | { readonly _tag: "FileMissing"; readonly count: number };

function pdfProgress(
  pdfs: SearchedPdfs,
): Extract<PdfFooter, { _tag: "Searching" | "Preparing" }> | null {
  switch (pdfs._tag) {
    case "CloudSearching":
      return { _tag: "Searching" };
    case "CloudPreparing":
      return { _tag: "Preparing", done: pdfs.done, total: pdfs.total };
    case "On":
    case "Off":
    case "NoReader": {
      const progress = preparingProgress(pdfs);
      return progress && { _tag: "Preparing", ...progress };
    }
    default:
      return null;
  }
}

/** With no matches, the help or the empty answer already says which PDFs a search leaves out. */
export function pdfFooter(
  pdfs: SearchedPdfs | null,
  listsMatches: boolean,
): PdfFooter | null {
  if (pdfs === null) return null;
  const progress = pdfProgress(pdfs);
  if (progress !== null) return progress;
  if (!listsMatches) return null;
  if (isNoCloudPages(pdfs) || isNoReading(pdfs)) return pdfs;
  return pdfs._tag === "On" && pdfs.fileMissing > 0
    ? { _tag: "FileMissing", count: pdfs.fileMissing }
    : null;
}

export function pdfFooterText(footer: PdfFooter): string {
  switch (footer._tag) {
    case "Searching":
      return m.search_view_searching_pdfs();
    case "Preparing":
      return m.search_view_preparing_pdfs(footer);
    case "FileMissing":
      return m.search_view_pdfs_missing(footer);
    case "NoReader":
    case "Off":
      return noReadingText(footer);
    default:
      return NO_CLOUD_PAGES[footer._tag]();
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

export function pdfNoteText(pdfs: SearchedPdfs | null): string | null {
  if (pdfs === null) return null;
  if (isNoCloudPages(pdfs)) return NO_CLOUD_PAGES[pdfs._tag]();
  if (pdfs._tag === "On") return countSentences(pdfs).join(" ") || null;
  // The footer gives the progress, and a count of the searchable PDFs is not final.
  return isNoReading(pdfs) && pdfProgress(pdfs) === null
    ? noReadingText(pdfs)
    : null;
}
