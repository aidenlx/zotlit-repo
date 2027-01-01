import { foldChinese } from "@zotlit/pdf-structure";

import type { FindOffset, PageText, Piece, TextRange } from "./page-text.ts";
import { inOneLine, inText, sentencesIn } from "./page-text.ts";

export interface PageSpan {
  readonly pageIndex: number;
  readonly start: FindOffset;
  readonly length: number;
}

export interface Hit {
  readonly match: { readonly pageIndex: number; readonly matchIndex: number };
  readonly spans: readonly [PageSpan, ...PageSpan[]];
}

interface PageHits {
  readonly starts: readonly FindOffset[];
  hit(at: number): Hit;
}

export interface Hits {
  readonly total: number;
  readonly pages: readonly (PageHits | undefined)[];
  readonly firstHits: readonly number[];
}

export function hitsOf(pages: readonly (PageHits | undefined)[]): Hits {
  const firstHits = [0];
  for (const page of pages)
    firstHits.push(firstHits.at(-1)! + (page?.starts.length ?? 0));
  return { total: firstHits.at(-1)!, pages, firstHits };
}

function countSortedWhile(
  values: readonly number[],
  passes: (value: number) => boolean,
): number {
  let from = 0;
  let to = values.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if (passes(values[middle]!)) from = middle + 1;
    else to = middle;
  }
  return from;
}

export function hitAt({ pages, firstHits }: Hits, index: number): Hit {
  const pageIndex = countSortedWhile(firstHits, (first) => first <= index) - 1;
  return pages[pageIndex]!.hit(index - firstHits[pageIndex]!);
}

export interface Place {
  readonly pageIndex: number;
  readonly start: FindOffset;
}

export function hitsBefore(
  { total, pages, firstHits }: Hits,
  { pageIndex, start }: Place,
): number {
  const first = firstHits[pageIndex];
  if (first === undefined) return total;
  return (
    first + countSortedWhile(pages[pageIndex]?.starts ?? [], (at) => at < start)
  );
}

export function stepFrom(
  hits: Hits,
  by: 1 | -1,
  from: {
    readonly at: number | null;
    readonly inView: () => Place;
    readonly settled: boolean;
  },
): number | null {
  const { at, inView, settled } = from;
  const { total } = hits;
  if (total === 0) return null;
  const next =
    at === null ? hitsBefore(hits, inView()) - (by === 1 ? 0 : 1) : at + by;
  if (next >= 0 && next < total) return next;
  return settled ? (next + total) % total : null;
}

const LONGEST_QUERY = 200;

export function firstWords(text: string): string {
  const line = text.trim().replaceAll(/\s+/g, " ");
  if (line.length <= LONGEST_QUERY) return line;
  const cut = line.slice(0, LONGEST_QUERY + 1);
  const space = cut.lastIndexOf(" ");
  return space === -1 ? line.slice(0, LONGEST_QUERY) : cut.slice(0, space);
}

const SHORTEST_PART_OF_A_WORD = 3;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function wordsOf(query: string): readonly string[] | null {
  const words = [...new Set(query.split(/\s+/).filter(Boolean))];
  return words.length > 1 ? words : null;
}

const plain = (text: string) =>
  foldChinese(text)
    .normalize("NFKD")
    .replaceAll(/[\p{M}\s\u00ad\u2010-]/gu, "")
    .toLowerCase();

const UNSPACED_SCRIPT =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;

const continuesWord = (text: string | undefined) =>
  text !== undefined &&
  /[\p{L}\p{N}]/u.test(text) &&
  !UNSPACED_SCRIPT.test(text);

export function sentencesWithAll(
  page: PageText,
  pageIndex: number,
  {
    words,
    matches,
  }: {
    readonly words: readonly string[];
    readonly matches: readonly (readonly [start: FindOffset, length: number])[];
  },
): PageHits {
  const wanted = words.map((word) => plain(word));
  const found = matches.flatMap(([start, length], matchIndex) => {
    const range = inText(page, start, length);
    const text = page.text.slice(range.start, range.end);
    const partial =
      !UNSPACED_SCRIPT.test(text) &&
      (continuesWord(page.text[range.start - 1]) ||
        continuesWord(page.text[range.end])) &&
      Array.from(graphemes.segment(text)).length < SHORTEST_PART_OF_A_WORD;
    if (partial) return [];
    return [
      {
        range,
        word: plain(text),
        matchIndex,
        span: { pageIndex, start, length },
      },
    ];
  });
  const hits: Hit[] = [];
  for (const { start, end } of found.length < wanted.length
    ? []
    : sentencesIn(page)) {
    const inside = found.filter(
      ({ range }) => range.start >= start && range.end <= end,
    );
    const [first, ...rest] = inside;
    if (
      !first ||
      !wanted.every((word) => inside.some((match) => match.word === word))
    )
      continue;
    hits.push({
      match: { pageIndex, matchIndex: first.matchIndex },
      spans: [first.span, ...rest.map(({ span }) => span)],
    });
  }
  return {
    starts: hits.map(({ spans }) => spans[0].start),
    hit: (at) => hits[at]!,
  };
}

const BEFORE = 30;
const AFTER = 60;
const LONGEST_GAP = 60;

function around(
  { text }: PageText,
  { start, end }: TextRange,
  whole: TextRange | undefined,
): {
  readonly from: number;
  readonly to: number;
  readonly cut: { readonly before: string; readonly after: string };
} {
  if (whole)
    return { from: whole.start, to: whole.end, cut: { before: "", after: "" } };
  const wide = Math.max(0, start - BEFORE);
  const space = text.slice(wide, start).search(/\s/);
  const from = wide === 0 || space === -1 ? wide : wide + space + 1;
  const reach = end + AFTER;
  const word = text.slice(end, reach + 1).search(/\s\S*$/);
  const to = reach >= text.length || word === -1 ? reach : end + word;
  return {
    from,
    to,
    cut: { before: from > 0 ? "…" : "", after: to < text.length ? "…" : "" },
  };
}

export function excerptOf(
  pageAt: (pageIndex: number) => PageText | undefined,
  { spans }: Hit,
  { sentence }: { readonly sentence: boolean },
): Piece[] {
  const placed = spans.flatMap(({ pageIndex, start, length }) => {
    const page = pageAt(pageIndex);
    return page ? [{ page, ...inText(page, start, length) }] : [];
  });
  const first = placed[0];
  const last = placed.at(-1);
  if (!first || !last) return [];
  const wholeOf = ({ page, start }: typeof first) =>
    sentence
      ? sentencesIn(page).find(
          (range) => range.start <= start && range.end > start,
        )
      : undefined;
  const { from, cut: start } = around(first.page, first, wholeOf(first));
  const { to, cut: end } = around(last.page, last, wholeOf(last));
  const pieces: Piece[] = [
    { text: start.before, isHit: false },
    { text: first.page.text.slice(from, first.start), isHit: false },
  ];
  for (const [index, { page, start, end }] of placed.entries()) {
    const before = placed[index - 1];
    if (before) {
      const gap =
        before.page === page ? page.text.slice(before.end, start) : "\n";
      pieces.push({
        text: gap.length > LONGEST_GAP && !sentence ? " … " : gap,
        isHit: false,
      });
    }
    pieces.push({ text: page.text.slice(start, end), isHit: true });
  }
  pieces.push(
    { text: last.page.text.slice(last.end, to), isHit: false },
    { text: end.after, isHit: false },
  );
  return inOneLine(pieces);
}
