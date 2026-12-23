import type { StructuredChar } from "#chars.ts";

import type { TextSpan } from "@zotlit/db/pdf-record";

import type { PdfChar } from "./source.ts";

import { textFromStart, median } from "#printed-lines.ts";

const NUMBERS = /^(?=.*\d)[\d,\-‐–—−\s]+$/;

/**
 * Parts of the font size of the line. In 1,147 PDFs, raised numbers are 0.4 to
 * 0.85 of that size and 0.25 or more above the baseline. Nearly no digit is
 * between them and the digits of the text, so each limit is in that gap.
 */
const SMALL = 0.9;
const RAISED = 0.2;

type PlacedChar = StructuredChar & Pick<PdfChar, "rise">;

export function numericSuperscripts(chars: readonly PlacedChar[]): TextSpan[] {
  if (chars[0]!.rotation !== 0) return [];
  const printed = [...chars.entries()].filter(
    ([, { c, ignorable }]) => !ignorable && c.trim() !== "",
  );
  if (printed.length === 0) return [];
  const size = median(printed.map(([, char]) => char.fontSize));
  const baseline = median(printed.map(([, char]) => char.baseline));
  const isRaised = (char: PlacedChar): boolean =>
    char.fontSize < size * SMALL &&
    char.baseline + char.rise > baseline + size * RAISED;

  const runs: { first: number; last: number }[] = [];
  let run: { first: number; last: number } | null = null;
  for (const [at, char] of printed) {
    if (!isRaised(char)) run = null;
    else if (run) run.last = at;
    else runs.push((run = { first: at, last: at }));
  }

  const text = textFromStart(chars);
  return runs
    .map(({ first, last }): TextSpan => [
      textFromStart(chars.slice(0, first)).length,
      textFromStart(chars.slice(0, last + 1)).trimEnd().length,
    ])
    .filter(([start, end]) => NUMBERS.test(text.slice(start, end)));
}
