import type { PdfSpan } from "@zotlit/pdf-structure";

/** An end of a selection: `offset` counts the characters of `readableChars` before it on its page. */
export interface TextEnd {
  readonly pageIndex: number;
  readonly offset: number;
}

export interface TextSpan {
  readonly anchor: TextEnd;
  readonly head: TextEnd;
  readonly runs?: PdfSpan;
}

export function compareEnds(a: TextEnd, b: TextEnd): number {
  return a.pageIndex === b.pageIndex
    ? a.offset - b.offset
    : a.pageIndex - b.pageIndex;
}

export function isEmpty({ anchor, head }: TextSpan): boolean {
  return compareEnds(anchor, head) === 0;
}

export function orderedEnds({
  anchor,
  head,
}: TextSpan): readonly [first: TextEnd, last: TextEnd] {
  return compareEnds(anchor, head) <= 0 ? [anchor, head] : [head, anchor];
}

export function contains(span: TextSpan, inner: TextSpan): boolean {
  const [first, last] = orderedEnds(span);
  const [innerFirst, innerLast] = orderedEnds(inner);
  if (span.runs && innerFirst.pageIndex === innerLast.pageIndex) {
    const { pageIndex } = innerFirst;
    if (pageIndex < first.pageIndex || pageIndex > last.pageIndex) return false;
    const { from, to } = rangeOnPage(span, pageIndex, Infinity);
    return from <= innerFirst.offset && innerLast.offset <= to;
  }
  return (
    compareEnds(first, innerFirst) <= 0 && compareEnds(innerLast, last) <= 0
  );
}

export function acrossWords(origin: TextSpan, word: TextSpan): TextSpan {
  const [first, last] = orderedEnds(origin);
  const [wordFirst, wordLast] = orderedEnds(word);
  if (compareEnds(wordFirst, first) < 0)
    return { anchor: last, head: wordFirst };
  return {
    anchor: first,
    head: compareEnds(wordLast, last) > 0 ? wordLast : last,
  };
}

export function rangeOnPage(
  span: TextSpan,
  pageIndex: number,
  length: number,
): { readonly from: number; readonly to: number } {
  const [first, last] = orderedEnds(span);
  const { runs } = span;
  const run = runs?.find((part) => part.pageIndex === pageIndex);
  const start = run && run !== runs?.[0] ? run.start : 0;
  const end = run && run !== runs?.at(-1) ? run.end : length;
  return {
    from: pageIndex === first.pageIndex ? first.offset : start,
    to: pageIndex === last.pageIndex ? last.offset : end,
  };
}
