import type { PageFacts } from "#pdf-record/index.ts";

import type { PdfLocator } from "@zotlit/shared/anchor";
import { quoteAt } from "@zotlit/shared/anchor-quote";
import type { LogicalBlock, LogicalPage } from "@zotlit/shared/document-view";
import { pageQuality } from "@zotlit/shared/page-quality";
import { foldVariants, matchKey } from "@zotlit/shared/text-norm";

import type { PageLines } from "./page-text.ts";
import { pageBodyWithBreaks, WORD } from "./page-text.ts";

const PARAGRAPH_END = "\n\n";

const SHORTEST_CLEAR_CHARACTERS = 8;
const MIN_ANCHOR_LENGTH = 32;

function endOfStart(paragraph: string): number {
  for (const { 0: word, index } of paragraph.matchAll(WORD)) {
    const end = index + word.length;
    if (end >= MIN_ANCHOR_LENGTH) return end;
  }
  return paragraph.length;
}

const keyOf = (text: string): string => foldVariants(matchKey(text).text);
const onOneLine = (text: string): string => text.replaceAll(/\s+/gu, " ");

type FilePage = Required<Pick<PdfLocator, "pageIndex" | "md5">>;

function blocksOf(
  text: string,
  textWithFurniture: string,
  filePage: FilePage,
): LogicalBlock[] {
  if (text === "") return [];
  const keyWithFurniture = keyOf(textWithFurniture);
  let next = 0;
  return text.split(PARAGRAPH_END).map((paragraph) => {
    const start = next;
    next += paragraph.length + PARAGRAPH_END.length;
    const first = paragraph.slice(0, endOfStart(paragraph));
    const key = keyOf(first);
    const { quote, at } = quoteAt(text, [
      start,
      key === "" ? start : start + first.length,
    ]);
    const isClear =
      first.replaceAll(/\s/gu, "").length >= SHORTEST_CLEAR_CHARACTERS &&
      keyWithFurniture.indexOf(key) === keyWithFurniture.lastIndexOf(key);
    return {
      text: paragraph,
      anchor: {
        exact: onOneLine(quote.exact),
        prefix: isClear ? "" : onOneLine(quote.prefix),
        suffix: isClear ? "" : onOneLine(quote.suffix),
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
  const blocks = blocksOf(
    pageBodyWithBreaks(page, lines),
    pageBodyWithBreaks(page, { ...lines, furniture: [] }),
    filePage,
  );
  return {
    quality:
      quality === "read" && blocks.length === 0 ? "scanned-no-text" : quality,
    blocks,
  };
};
