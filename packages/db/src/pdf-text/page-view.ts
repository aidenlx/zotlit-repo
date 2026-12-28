import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import type { LogicalBlock, LogicalPage } from "@zotlit/shared/document-view";
import { passageAnchor } from "@zotlit/shared/passage";
import { matchKey } from "@zotlit/shared/text-norm";

import { qualityOfPage } from "./page-quality.ts";
import type { PageWithLines, TextWithBreaks } from "./page-text.ts";
import {
  pagesOverPageEnd,
  PARAGRAPH_BREAK,
  textWithBreaks,
} from "./page-text.ts";
import { leftOutOfPaper, paperText } from "./paper-text.ts";

type FilePage = Required<Pick<PdfLocator, "pageIndex" | "md5">>;

export interface PagesWithLines {
  readonly at: (pageIndex: number) => PageWithLines | undefined;
}

interface Paragraph {
  readonly text: string;
  readonly start: number;
  readonly runsIn: boolean;
  readonly joinToNextPage: "" | "\n" | null;
}

function paragraphsOf({
  body,
  runsInStart,
  runsOnStart,
  pageEndDividesWord,
}: TextWithBreaks): Paragraph[] {
  if (body === "") return [];
  let next = 0;
  return body.split(PARAGRAPH_BREAK).map((text) => {
    const start = next;
    next += text.length + PARAGRAPH_BREAK.length;
    const runsOn =
      runsOnStart !== undefined && start <= runsOnStart && runsOnStart < next;
    return {
      text,
      start,
      runsIn: start === runsInStart,
      joinToNextPage: runsOn ? (pageEndDividesWord ? "" : "\n") : null,
    };
  });
}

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
  { text, joinToNextPage }: Paragraph,
): string {
  const rest = joinToNextPage === null ? null : runInText(pages, pageIndex + 1);
  return rest === null ? text : text + joinToNextPage + rest;
}

function anchorOverPageEnd(
  pages: PagesWithLines,
  { pageIndex, md5 }: FilePage,
  { text, line }: { readonly text: string; readonly line: number },
): DurableAnchor<PdfLocator> {
  const page = pages.at(pageIndex)!;
  const next = pages.at(pageIndex + 1)!;
  const paper = paperText(pagesOverPageEnd(page, next) ?? [page, next]);
  const { start } = paper.lines[line]!;
  const units = matchKey(text).text.length;
  const { sourceEnd } = matchKey(paper.text.slice(start));
  const endOfNextPage = sourceEnd.at(-1) ?? 0;
  return passageAnchor(
    {
      md5,
      pageIndex,
      text: paper.text,
      pageEnd: paper.pageStarts[1]! - 1,
      leftOut: leftOutOfPaper(paper),
    },
    { startOf: [start, start + (sourceEnd[units - 1] ?? endOfNextPage)] },
  );
}

export function pageView(
  pages: PagesWithLines,
  { pageIndex, md5, withRunIn }: FilePage & { readonly withRunIn: boolean },
): LogicalPage {
  const own = pages.at(pageIndex)!;
  const withBreaks = textWithBreaks(own.page, own.lines);
  const { body, leftOut, lineStarts } = withBreaks;
  const blockOf = (paragraph: Paragraph): LogicalBlock => {
    const { start } = paragraph;
    const text = withRest(pages, pageIndex, paragraph);
    return {
      text,
      anchor:
        text.length > paragraph.text.length
          ? anchorOverPageEnd(
              pages,
              { pageIndex, md5 },
              { text, line: lineStarts.indexOf(start) },
            )
          : passageAnchor(
              { md5, pageIndex, text: body, leftOut },
              { startOf: [start, start + text.length] },
            ),
    };
  };
  const quality = qualityOfPage(own.page, own.lines);
  const paragraphs = paragraphsOf(withBreaks);
  const starting = paragraphs.filter(({ runsIn }) => !runsIn);
  return {
    quality: quality === "read" && body === "" ? "scanned-no-text" : quality,
    ...(!withRunIn &&
      starting.length < paragraphs.length && { continuesEarlierBlock: true }),
    blocks: (withRunIn ? paragraphs : starting).map((paragraph) => ({
      ...blockOf(paragraph),
      ...(paragraph.runsIn && { continuesEarlierPage: true }),
    })),
  };
}
