import type { PdfPlace } from "#core/search-view/hits.ts";

import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { CitationPlace } from "@zotlit/zotero-reads/contract/rpc.ts";

import { pagePassage } from "#core/search-view/hits.ts";

export function pageTarget({
  attachmentKey,
  pageIndex,
  text,
}: PdfPlace): OpenTarget {
  const { quote, terms, pagesAfter, at } = pagePassage(text);
  return {
    kind: "page",
    attachmentKey,
    anchor: {
      ...quote,
      terms,
      hint: {
        kind: "pdf",
        pageIndex: pageIndex + pagesAfter,
        // Only the start of the next page is in the text.
        ...(pagesAfter === 0 && { at }),
      },
    },
  };
}

export function citationTarget(place: CitationPlace): OpenTarget {
  const { attachmentKey, pageIndex, text } = place;
  const { quote } = pagePassage(
    place._tag === "Mention" ? { ...text, ranges: [place.onPage] } : text,
  );
  return {
    kind: "page",
    attachmentKey,
    anchor: { ...quote, hint: { kind: "pdf", pageIndex } },
  };
}
