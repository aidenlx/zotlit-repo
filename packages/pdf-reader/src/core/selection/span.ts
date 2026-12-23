/** An end of a selection: `offset` counts the characters of `readableChars` before it on its page. */
export interface TextEnd {
  readonly pageIndex: number;
  readonly offset: number;
}

export interface TextSpan {
  readonly anchor: TextEnd;
  readonly head: TextEnd;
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
  return {
    from: pageIndex === first.pageIndex ? first.offset : 0,
    to: pageIndex === last.pageIndex ? last.offset : length,
  };
}

export function headCharIndex({ anchor, head }: TextSpan): number {
  return compareEnds(anchor, head) < 0
    ? Math.max(head.offset - 1, 0)
    : head.offset;
}
