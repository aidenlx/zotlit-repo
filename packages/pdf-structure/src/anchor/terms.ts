import type { MatchKey } from "@zotlit/shared/text-norm";
import { foldVariants, isUnspaced, matchKey } from "@zotlit/shared/text-norm";

import type { AnchorChar, PageRun, PdfRun, PdfSpan } from "./page-run.ts";
import { pageRun, pageText, spanOf } from "./page-run.ts";

type UnitRange = readonly [start: number, end: number];

const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;

function isInsideWord({ text, gaps }: MatchKey, unit: number): boolean {
  if (gaps[unit] !== 0) return false;
  const around = [text[unit - 1], text[unit]];
  return around.every(
    (c) =>
      c !== undefined &&
      LETTER_OR_NUMBER.test(c) &&
      !isUnspaced(c.codePointAt(0)!),
  );
}

function rangesOf(term: string, { folded, key }: PageRun): UnitRange[] {
  const wanted = foldVariants(matchKey(term).text);
  if (wanted === "") return [];
  const all: UnitRange[] = [];
  for (
    let at = folded.indexOf(wanted);
    at !== -1;
    at = folded.indexOf(wanted, at + wanted.length)
  )
    all.push([at, at + wanted.length]);
  const words = all.filter(
    ([start, end]) => !isInsideWord(key, start) && !isInsideWord(key, end),
  );
  return words.length > 0 ? words : all;
}

function merged(ranges: readonly UnitRange[]): UnitRange[] {
  const out: [number, number][] = [];
  for (const [start, end] of ranges.toSorted(([a], [b]) => a - b)) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** `charsOf` gives the `readableChars` of a page. */
export function termRuns(
  place: PdfSpan,
  terms: readonly string[],
  charsOf: (pageIndex: number) => readonly AnchorChar[],
): PdfRun[] {
  const run = pageRun(
    place.map(({ pageIndex, start, end }, part) => ({
      pageIndex: part,
      text: pageText(charsOf(pageIndex).slice(start, end), []),
    })),
  );
  const ranges = merged(terms.flatMap((term) => rangesOf(term, run)));
  return ranges.flatMap(([start, end]) =>
    spanOf(run, [
      [run.key.sourceStart[start]!, run.key.sourceEnd[end - 1]!],
    ]).map(({ pageIndex: part, start: from, end: to }): PdfRun => ({
      pageIndex: place[part]!.pageIndex,
      start: place[part]!.start + from,
      end: place[part]!.start + to,
    })),
  );
}
