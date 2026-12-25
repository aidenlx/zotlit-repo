import type { PageFacts } from "#pdf-record/index.ts";

import type { PdfLocator } from "@zotlit/shared/anchor";
import { quoteAt } from "@zotlit/shared/anchor-quote";
import type { LogicalBlock, LogicalPage } from "@zotlit/shared/document-view";
import { pageQuality } from "@zotlit/shared/page-quality";

import type { PageLines } from "./page-text.ts";
import { pageBodyWithBreaks, WORD } from "./page-text.ts";

const PARAGRAPH_END = "\n\n";

const SHORTEST_UNIQUE_PASSAGE = 8;
const MIN_ANCHOR_LENGTH = 32;

function endOfStart(paragraph: string): number {
  for (const { 0: word, index } of paragraph.matchAll(WORD)) {
    const end = index + word.length;
    if (end >= MIN_ANCHOR_LENGTH) return end;
  }
  return paragraph.length;
}

type FilePage = Required<Pick<PdfLocator, "pageIndex" | "md5">>;

function blocksOf(text: string, filePage: FilePage): LogicalBlock[] {
  if (text === "") return [];
  let next = 0;
  return text.split(PARAGRAPH_END).map((paragraph) => {
    const start = next;
    next += paragraph.length + PARAGRAPH_END.length;
    const isPassage =
      paragraph.replaceAll(/\s/gu, "").length >= SHORTEST_UNIQUE_PASSAGE;
    const { quote, at } = quoteAt(
      text,
      start,
      isPassage ? start + endOfStart(paragraph) : start,
    );
    return {
      text: paragraph,
      anchor: {
        exact: quote.exact.replaceAll(/\s+/gu, " "),
        prefix: "",
        suffix: "",
        hint: { kind: "pdf", ...filePage, at },
      },
    };
  });
}

export const pageView = (
  { page, lines }: { readonly page: PageFacts; readonly lines: PageLines },
  filePage: FilePage,
): LogicalPage => {
  const quality = pageQuality(page.status === "failed" ? null : page.quality);
  const blocks = blocksOf(pageBodyWithBreaks(page, lines), filePage);
  return {
    quality:
      quality === "read" && blocks.length === 0 ? "scanned-no-text" : quality,
    blocks,
  };
};
