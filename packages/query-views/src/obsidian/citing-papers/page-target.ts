import type { PdfPlace } from "#core/search-view/hits.ts";

import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { CitationPlace } from "@zotlit/zotero-reads/contract/rpc.ts";

import { pageQuote } from "#core/search-view/hits.ts";

export const pageTarget = ({
  attachmentKey,
  pageIndex,
  text,
}: PdfPlace): OpenTarget => ({
  kind: "page",
  attachmentKey,
  pageIndex,
  ...pageQuote(text),
});

/** Marks the sentence, or in the reference list the words that name the paper. */
export const citationTarget = (place: CitationPlace): OpenTarget =>
  pageTarget(
    place._tag === "Mention"
      ? { ...place, text: { ...place.text, ranges: [place.onPage] } }
      : place,
  );
