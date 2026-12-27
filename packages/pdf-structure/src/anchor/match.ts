import type { DurableAnchor } from "@zotlit/shared/anchor";
import type { MatchKey } from "@zotlit/shared/text-norm";
import {
  foldVariants,
  KEY_GAP,
  matchKey,
  unitFrom,
} from "@zotlit/shared/text-norm";

import type { PageRun, PdfSpan } from "./page-run.ts";
import { spanOf } from "./page-run.ts";

type UnitRange = readonly [start: number, end: number];

/** The text of an anchor with its context as one key, so that a hyphen at an edge of `exact` has its neighbours. */
export interface Quote {
  readonly key: MatchKey;
  readonly folded: string;
  readonly exact: UnitRange;
  readonly leadingHyphens: number;
  readonly trailingHyphens: number;
}

export interface Hit {
  readonly run: PageRun;
  /** Units of the key of the run. A hit that goes over lines of furniture has one part on each side of them. */
  readonly parts: readonly [UnitRange, ...UnitRange[]];
  /** The units of prefix and suffix that the page has too, counted from `exact`. */
  readonly agreement: number;
  /** The context that the quote has and the run can show. */
  readonly context: number;
  readonly isVerbatim: boolean;
  readonly edits: number;
}

const HYPHEN = /[-\u{ad}\u{2010}\u{2011}\u{2212}]/u;
const placesOfHyphens = (text: string): number[] =>
  text
    .split("")
    .flatMap((c, at) => (HYPHEN.test(c.normalize("NFKC")) ? [at] : []));

export function quoteOf({
  exact,
  prefix,
  suffix,
}: Pick<DurableAnchor, "exact" | "prefix" | "suffix">): Quote | null {
  const text = prefix + exact + suffix;
  const key = matchKey(text);
  const start = unitFrom(key, prefix.length);
  const end = unitFrom(key, prefix.length + exact.length);
  if (start === end) return null;
  return {
    key,
    folded: foldVariants(key.text),
    exact: [start, end],
    leadingHyphens: placesOfHyphens(
      text.slice(prefix.length, key.sourceStart[start]),
    ).length,
    trailingHyphens: placesOfHyphens(
      text.slice(key.sourceEnd[end - 1], prefix.length + exact.length),
    ).length,
  };
}

const DIGIT = /\p{Nd}/u;
const LETTER = /[\p{L}\p{M}]/u;
export const COMPARISON = /[<>≤≥=±≈~]/u;
/** "¼" is "1", U+2044 and "4" in a match key. */
const NUMBER_MARK = /[.,\u{2044}]/u;

const isDigitAt = (key: MatchKey, unit: number) =>
  DIGIT.test(key.text[unit] ?? "");
const hasGap = (
  key: MatchKey,
  unit: number,
  flag: keyof typeof KEY_GAP,
): boolean => (key.gaps[unit]! & KEY_GAP[flag]) !== 0;

type Unit = readonly [key: MatchKey, unit: number];

/** The same hyphen before both units, and the same space before a digit. */
function gapsAgree([one, at]: Unit, [other, otherAt]: Unit): boolean {
  if (one.gaps[at] === 0 && other.gaps[otherAt] === 0) return true;
  const hyphen = hasGap(one, at, "hyphen");
  const sameSpace =
    hasGap(one, at, "space") === hasGap(other, otherAt, "space");
  const canBeAbsent =
    hasGap(one, at, "lineEndHyphen") || hasGap(other, otherAt, "lineEndHyphen");
  if (hyphen !== hasGap(other, otherAt, "hyphen")) return canBeAbsent;
  if (!isDigitAt(other, otherAt)) return true;
  if (hyphen) return canBeAbsent || sameSpace;
  return !isDigitAt(other, otherAt - 1) || sameSpace;
}

export const isInNumber = (key: MatchKey, unit: number): boolean =>
  isDigitAt(key, unit) ||
  (NUMBER_MARK.test(key.text[unit] ?? "") &&
    isDigitAt(key, unit - 1) &&
    isDigitAt(key, unit + 1) &&
    key.gaps[unit] === 0 &&
    key.gaps[unit + 1] === 0);

/** What makes the number that starts at `unit` another number: a sign, a comparison, a digit or a decimal mark. */
export function numberLead(key: MatchKey, unit: number): string {
  const before = key.text[unit - 1] ?? "";
  if (hasGap(key, unit, "hyphen")) {
    if (hasGap(key, unit, "space")) return "";
    return hasGap(key, unit, "minus") ||
      hasGap(key, unit, "spaceBeforeHyphen") ||
      !LETTER.test(before)
      ? "-"
      : "word-";
  }
  if (COMPARISON.test(before)) return before;
  return !hasGap(key, unit, "space") && isInNumber(key, unit - 1) ? before : "";
}

export function numberTail(key: MatchKey, end: number): string {
  if (hasGap(key, end, "hyphen"))
    return hasGap(key, end, "spaceBeforeHyphen") ? "" : "-";
  return !hasGap(key, end, "space") && isInNumber(key, end)
    ? key.text[end]!
    : "";
}

const STARTS_WITH_NUMBER = /^[.,]?\p{Nd}/u;

/** `exact` can be a part of a number, such as "10" of "-10". The rest of that number must agree too. */
function startAgrees(quote: Quote, key: MatchKey, start: number): boolean {
  const [from] = quote.exact;
  if (quote.leadingHyphens > 0)
    return gapsAgree([quote.key, from], [key, start]);
  if (!STARTS_WITH_NUMBER.test(quote.key.text.slice(from, from + 3)))
    return true;
  if (
    hasGap(key, start, "lineEndHyphen") ||
    hasGap(quote.key, from, "lineEndHyphen")
  )
    return true;
  const have = numberLead(key, start);
  const want = numberLead(quote.key, from);
  const hasNoContext = from === 0;
  return (
    have === want ||
    (hasNoContext && (have === "word-" || COMPARISON.test(have))) ||
    (have === "" && !want.endsWith("-") && !COMPARISON.test(want))
  );
}

function endAgrees(quote: Quote, key: MatchKey, end: number): boolean {
  const [, to] = quote.exact;
  if (quote.trailingHyphens > 0 || !isDigitAt(quote.key, to - 1)) return true;
  const have = numberTail(key, end);
  const hasNoContext = to === quote.key.text.length;
  return (
    have === "" ||
    have === numberTail(quote.key, to) ||
    (hasNoContext && have === "-")
  );
}

/** The hyphens of `exact` before its first unit and after its last one are a part of the place. */
export function spanOfHit({ run, parts }: Hit, quote: Quote): PdfSpan {
  const { source, key } = run;
  const ranges = parts.map(([start, end]): [number, number] => [
    key.sourceStart[start]!,
    key.sourceEnd[end - 1]!,
  ]);
  const first = ranges[0]!;
  const last = ranges.at(-1)!;
  const [start] = parts[0];
  const end = parts.at(-1)![1];
  if (quote.leadingHyphens > 0) {
    const gapStart = start === 0 ? 0 : key.sourceEnd[start - 1]!;
    const hyphen = placesOfHyphens(source.slice(gapStart, first[0])).at(
      -quote.leadingHyphens,
    );
    if (hyphen !== undefined) first[0] = gapStart + hyphen;
  }
  if (quote.trailingHyphens > 0) {
    const hyphen = placesOfHyphens(
      source.slice(last[1], key.sourceStart[end] ?? source.length),
    )[quote.trailingHyphens - 1];
    if (hyphen !== undefined) last[1] += hyphen + 1;
  }
  return spanOf(run, ranges);
}

const edgesAgree = (
  quote: Quote,
  { key }: PageRun,
  [start, end]: UnitRange,
): boolean => startAgrees(quote, key, start) && endAgrees(quote, key, end);

export function hitOf(
  quote: Quote,
  run: PageRun,
  { parts, edits }: Pick<Hit, "parts" | "edits">,
): Hit {
  const [from, to] = quote.exact;
  const start = parts[0][0];
  const end = parts.at(-1)![1];
  const before = Math.min(from, start);
  const after = Math.min(quote.folded.length - to, run.folded.length - end);
  let lead = 0;
  while (
    lead < before &&
    run.folded[start - 1 - lead] === quote.folded[from - 1 - lead]
  )
    lead++;
  let tail = 0;
  while (tail < after && run.folded[end + tail] === quote.folded[to + tail])
    tail++;
  return {
    run,
    parts,
    edits,
    agreement: lead + tail,
    context: before + after,
    isVerbatim:
      parts.map((part) => run.key.text.slice(...part)).join("") ===
      quote.key.text.slice(from, to),
  };
}

function unitsAgree(
  quote: Quote,
  run: PageRun,
  { from, at, length }: { from: number; at: number; length: number },
): boolean {
  for (let unit = 0; unit < length; unit++)
    if (
      run.folded[at + unit] !== quote.folded[from + unit] ||
      (unit > 0 && !gapsAgree([quote.key, from + unit], [run.key, at + unit]))
    )
      return false;
  return true;
}

export function textHits(quote: Quote, run: PageRun): Hit[] {
  const [from, to] = quote.exact;
  const exact = quote.folded.slice(from, to);
  const hits: Hit[] = [];
  for (
    let at = run.folded.indexOf(exact);
    at !== -1;
    at = run.folded.indexOf(exact, at + 1)
  ) {
    const range: UnitRange = [at, at + exact.length];
    if (
      unitsAgree(quote, run, { from, at, length: exact.length }) &&
      edgesAgree(quote, run, range)
    )
      hits.push(hitOf(quote, run, { parts: [range], edits: 0 }));
  }
  return hits;
}

const WORD_WITH_SPACES = /[\p{sc=Latin}\p{sc=Hangul}\p{N}]/u;

/** The most lines of furniture between two lines of one text. */
const FURNITURE_LINES = 6;

/** A page can end with a long footnote, and the next one can start with a table. */
function laterLines({ key, lineStarts, segments }: PageRun, index: number) {
  const next = segments.find(
    ({ pageIndex }) => pageIndex > segments[0]!.pageIndex,
  );
  const near = index + 1 + FURNITURE_LINES;
  const nextPage = next && unitFrom(key, next.sourceStart);
  return lineStarts.filter(
    (start, line) =>
      line > index &&
      (line < near ||
        (nextPage !== undefined &&
          start >= nextPage &&
          lineStarts[index]! <= nextPage)),
  );
}

/** For a page whose furniture is not known, and for a text over a page end: `exact` stops at the end of one line and goes on at the start of a later one. */
export function hitsOverLines(quote: Quote, run: PageRun): Hit[] {
  const [from, to] = quote.exact;
  const { key, folded, lineStarts } = run;
  const hits: Hit[] = [];
  const cutAgrees = (lineEnd: number, cut: number): boolean => {
    const want = hasGap(quote.key, cut, "hyphen");
    const have = hasGap(key, lineEnd, "hyphen");
    if (want !== have) return hasGap(key, lineEnd, "lineEndHyphen");
    return (
      want ||
      hasGap(quote.key, cut, "space") ||
      !WORD_WITH_SPACES.test(quote.key.text[cut - 1]!) ||
      !WORD_WITH_SPACES.test(quote.key.text[cut]!)
    );
  };
  for (const [index, lineEnd] of lineStarts.entries()) {
    const longest = Math.min(to - from - 1, lineEnd);
    const cuts: number[] = [];
    for (let cut = from + 1; cut <= from + longest; cut++)
      if (
        folded[lineEnd - 1] === quote.folded[cut - 1] &&
        cutAgrees(lineEnd, cut) &&
        unitsAgree(quote, run, {
          from,
          at: lineEnd - (cut - from),
          length: cut - from,
        })
      )
        cuts.push(cut);
    if (cuts.length === 0) continue;
    for (const next of laterLines(run, index))
      for (const cut of cuts) {
        const parts = [
          [lineEnd - (cut - from), lineEnd],
          [next, next + (to - cut)],
        ] as const;
        if (
          unitsAgree(quote, run, { from: cut, at: next, length: to - cut }) &&
          edgesAgree(quote, run, [parts[0][0], parts[1][1]])
        )
          hits.push(hitOf(quote, run, { parts, edits: 0 }));
      }
  }
  return hits;
}
