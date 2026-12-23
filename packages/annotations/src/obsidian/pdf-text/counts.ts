import * as m from "@zotlit/plugin-messages/messages.ts";

import type { PdfCounts, PdfTextState } from "./service.ts";

/** A PDF whose file is not on this computer is not one that ZotLit reads, so neither number counts it. */
export function readingProgress({
  searchable,
  noText,
  unread,
}: Extract<PdfTextState, { _tag: "Reading" }>) {
  const done = searchable + noText;
  return { done, total: done + unread };
}

export const unsearchableSentences = ({
  noText,
  fileMissing,
}: PdfCounts): string[] => [
  ...(noText > 0 ? [m.search_view_pdfs_no_text({ count: noText })] : []),
  ...(fileMissing > 0
    ? [m.search_view_pdfs_missing({ count: fileMissing })]
    : []),
];

export const countSentences = (counts: PdfCounts): string[] => [
  ...(counts.searchable > 0
    ? [m.search_view_pdfs_searchable({ count: counts.searchable })]
    : []),
  ...unsearchableSentences(counts),
];
