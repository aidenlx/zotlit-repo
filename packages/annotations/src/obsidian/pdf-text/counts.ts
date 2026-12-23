import type { PdfCounts } from "@zotlit/db/pdf-text";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { PdfTextState } from "./service.ts";

/** Null: ZotLit does nothing more that lets a search find more. */
export function preparingProgress(
  state: PdfTextState,
): { readonly done: number; readonly total: number } | null {
  const { noText, unread } =
    state._tag === "On" ? state : { noText: 0, unread: 0 };
  const done = state.searchable + noText;
  const waiting = state.unindexed + unread;
  return waiting === 0 ? null : { done, total: done + waiting };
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
