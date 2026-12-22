import type { PdfTextPage } from "./record.ts";
import { DROPPED_HYPHEN } from "./record.ts";

/** The version of the rules of this file and of the printed labels. An index of another version is made again from the records. */
export const PAGE_RULES_VERSION = 1;

/** So that a phrase over the page end is found. */
const NEXT_PAGE_CHARACTERS = 100;

const EDGE_LINES = 3;

const RUNNING_HEAD = { minCharacters: 3, minPages: 3, minPageShare: 0.01 };

export interface PageText {
  readonly text: string;
  readonly ownLength: number;
}

interface Line {
  readonly text: string;
  readonly y: number;
  readonly hyphenDropped: boolean;
}

function linesOf({ text, lines }: PdfTextPage): Line[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line, at) => {
      const hyphenDropped = line.endsWith(DROPPED_HYPHEN);
      return {
        text: hyphenDropped ? line.slice(0, -1) : line,
        y: lines[at]!.y,
        hyphenDropped,
      };
    });
}

function edgeLines(lines: readonly Line[]): ReadonlySet<Line> {
  const fromTop = lines.toSorted((a, b) => b.y - a.y);
  return new Set([
    ...fromTop.slice(0, EDGE_LINES),
    ...fromTop.slice(-EDGE_LINES),
  ]);
}

export const edgeTexts = (page: PdfTextPage): string[] =>
  Array.from(edgeLines(linesOf(page)), ({ text }) => text);

const textWithoutPageNumber = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\d\s\p{P}ivxlc]*$/u, "")
    .replace(/^[\d\s\p{P}]*/u, "")
    .replaceAll(/\d+/gu, "#")
    .replaceAll(/\s+/gu, "");

const PAGE_NUMBER = /^[\s\divxlcIVXLC.\-–—•·]+$/u;

/** The places of the lines of each page that are a running head, a running foot or only a page number. */
export function furnitureOf(pages: readonly PdfTextPage[]): number[][] {
  const linesOfPages = pages.map(linesOf);
  const edges = linesOfPages.map(edgeLines);
  const pagesOf = new Map<string, number>();
  for (const edge of edges)
    for (const head of new Set(
      Array.from(edge, ({ text }) => textWithoutPageNumber(text)),
    ))
      if (head.length >= RUNNING_HEAD.minCharacters)
        pagesOf.set(head, (pagesOf.get(head) ?? 0) + 1);
  const enough = Math.max(
    RUNNING_HEAD.minPages,
    Math.ceil(RUNNING_HEAD.minPageShare * pages.length),
  );
  return linesOfPages.map((lines, page) =>
    lines.flatMap((line, at) =>
      edges[page]!.has(line) &&
      ((pagesOf.get(textWithoutPageNumber(line.text)) ?? 0) >= enough ||
        PAGE_NUMBER.test(line.text))
        ? [at]
        : [],
    ),
  );
}

const HYPHEN_AT_END = /(?<=\p{L})[-\u{2010}\u{2011}]$/u;
const LOWER_CASE_START = /^\p{Ll}/u;

export function pageBody(
  page: PdfTextPage,
  furniture: readonly number[],
): string {
  return linesOf(page)
    .filter((_, at) => !furniture.includes(at))
    .map(({ text, hyphenDropped }, at, lines) => {
      if (hyphenDropped) return text;
      const cut = LOWER_CASE_START.test(lines[at + 1]?.text ?? "");
      return cut && HYPHEN_AT_END.test(text) ? text.slice(0, -1) : `${text} `;
    })
    .join("")
    .trim();
}

const WORD_REST =
  /^[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]*/u;

const startOf = (text: string): string =>
  text.slice(0, NEXT_PAGE_CHARACTERS) +
  WORD_REST.exec(text.slice(NEXT_PAGE_CHARACTERS))![0];

export const withNextPage = (body: string, next: string): PageText => ({
  text: body === "" || next === "" ? body : `${body}\n${startOf(next)}`,
  ownLength: body.length,
});
