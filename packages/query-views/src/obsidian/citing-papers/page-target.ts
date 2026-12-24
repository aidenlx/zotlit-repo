import type { PdfPlace } from "#core/search-view/hits.ts";

import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";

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
