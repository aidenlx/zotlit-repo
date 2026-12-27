import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import { quoteAt, withLeftOut } from "@zotlit/shared/anchor-quote";
import type { LogicalBlock, LogicalPage } from "@zotlit/shared/document-view";
import { foldVariants, matchKey } from "@zotlit/shared/text-norm";

import { qualityOfPage } from "./page-quality.ts";
import type { PageWithLines, TextWithBreaks } from "./page-text.ts";
import {
  pagesOverPageEnd,
  PARAGRAPH_BREAK,
  textWithBreaks,
  WORD,
} from "./page-text.ts";
import { leftOutOfPaper, paperText } from "./paper-text.ts";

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

export interface PagesWithLines {
  readonly at: (pageIndex: number) => PageWithLines | undefined;
}

interface Paragraph {
  readonly text: string;
  /** In the body of the page. */
  readonly start: number;
  readonly runsIn: boolean;
  /** What stands between the text and its rest on the next page. Null when it does not go on there. */
  readonly joint: "" | "\n" | null;
}

function paragraphsOf({
  body,
  runsInFrom,
  runsOnFrom,
  dividesWord,
}: TextWithBreaks): Paragraph[] {
  if (body === "") return [];
  let next = 0;
  return body.split(PARAGRAPH_BREAK).map((text) => {
    const start = next;
    next += text.length + PARAGRAPH_BREAK.length;
    const runsOn =
      runsOnFrom !== undefined && start <= runsOnFrom && runsOnFrom < next;
    return {
      text,
      start,
      runsIn: start === runsInFrom,
      joint: runsOn ? (dividesWord ? "" : "\n") : null,
    };
  });
}

/** The text at the start of a page that comes from the page before, with all that follows it on later pages. */
function runInText(pages: PagesWithLines, pageIndex: number): string | null {
  const own = pages.at(pageIndex);
  const runIn =
    own &&
    paragraphsOf(textWithBreaks(own.page, own.lines)).find(
      ({ runsIn }) => runsIn,
    );
  return runIn ? withRest(pages, pageIndex, runIn) : null;
}

function withRest(
  pages: PagesWithLines,
  pageIndex: number,
  { text, joint }: Paragraph,
): string {
  const rest = joint === null ? null : runInText(pages, pageIndex + 1);
  return rest === null ? text : text + joint + rest;
}

/** For a paragraph that has only a few words before the page end. */
function anchorOverPageEnd(
  pages: PagesWithLines,
  { pageIndex, md5 }: FilePage,
  { first, line }: { readonly first: string; readonly line: number },
): DurableAnchor<PdfLocator> {
  const page = pages.at(pageIndex)!;
  const next = pages.at(pageIndex + 1)!;
  const paper = paperText(pagesOverPageEnd(page, next) ?? [page, next]);
  const { start } = paper.lines[line]!;
  const units = matchKey(first).text.length;
  const { sourceEnd } = matchKey(paper.text.slice(start));
  const { quote, at } = quoteAt(
    paper.text,
    [start, start + sourceEnd[units - 1]!],
    { leftOut: leftOutOfPaper(paper), pageEnd: paper.pageStarts[1]! - 1 },
  );
  return {
    exact: onOneLine(first),
    prefix: onOneLine(quote.prefix),
    suffix: onOneLine(quote.suffix),
    hint: { kind: "pdf", pageIndex, endPageIndex: pageIndex + 1, at, md5 },
  };
}

/** `isStart`: the reader does not have the page before, so the view also gives the rest of its last paragraph. */
export function pageView(
  pages: PagesWithLines,
  { pageIndex, md5, isStart }: FilePage & { readonly isStart: boolean },
): LogicalPage {
  const own = pages.at(pageIndex)!;
  const withBreaks = textWithBreaks(own.page, own.lines);
  const { body, leftOut, lineStarts } = withBreaks;
  const pageKey = keyOf(withLeftOut(body, leftOut));
  const blockOf = (paragraph: Paragraph): LogicalBlock => {
    const { start } = paragraph;
    const text = withRest(pages, pageIndex, paragraph);
    const first = text.slice(0, endOfStart(text));
    const key = keyOf(first);
    if (key !== "" && first.length > paragraph.text.length)
      return {
        text,
        anchor: anchorOverPageEnd(
          pages,
          { pageIndex, md5 },
          { first, line: lineStarts.indexOf(start) },
        ),
      };
    const { quote, at } = quoteAt(body, [start, start + first.length], {
      leftOut,
    });
    const isClear =
      first.replaceAll(/\s/gu, "").length >= SHORTEST_CLEAR_CHARACTERS &&
      pageKey.indexOf(key) === pageKey.lastIndexOf(key);
    const goesOn = text.length > paragraph.text.length;
    return {
      text,
      anchor: {
        exact: key === "" ? "" : onOneLine(first),
        prefix: isClear ? "" : onOneLine(quote.prefix),
        suffix: isClear ? "" : onOneLine(quote.suffix),
        hint: {
          kind: "pdf",
          pageIndex,
          ...(goesOn && { endPageIndex: pageIndex + 1 }),
          at,
          md5,
        },
      },
    };
  };
  const quality = qualityOfPage(own.page, own.lines);
  return {
    quality: quality === "read" && body === "" ? "scanned-no-text" : quality,
    blocks: paragraphsOf(withBreaks)
      .filter(({ runsIn }) => isStart || !runsIn)
      .map(blockOf),
  };
}
