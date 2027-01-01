import type { PageOfItems } from "@zotlit/pdf-structure";
import { joinLines, sentencesOf } from "@zotlit/pdf-structure";

/** The find controller counts the characters of a page without its line ends. */
export type FindOffset = number;

export interface PageText {
  readonly text: string;
  readonly lines: readonly {
    readonly start: FindOffset;
    readonly baseline: number;
  }[];
}

export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export function pageTextOf({ items }: PageOfItems): PageText {
  const lines: PageText["lines"][number][] = [];
  let text = "";
  let isLineStart = true;
  for (const { str, transform, hasEOL } of items) {
    if (str === "" && !hasEOL) continue;
    if (isLineStart) {
      if (lines.length > 0) text += "\n";
      lines.push({
        start: text.length - lines.length,
        baseline: transform[5] ?? 0,
      });
    }
    text += str;
    isLineStart = hasEOL;
  }
  return { text, lines };
}

function lineAt({ lines }: PageText, offset: number): number {
  let first = 0;
  let last = lines.length - 1;
  while (first < last) {
    const middle = (first + last + 1) >> 1;
    if (lines[middle]!.start <= offset) first = middle;
    else last = middle - 1;
  }
  return first;
}

export function inText(
  page: PageText,
  start: FindOffset,
  length: number,
): TextRange {
  const last = start + length - 1;
  return {
    start: start + lineAt(page, start),
    end: last + lineAt(page, last) + 1,
  };
}

const lineStartIn = (page: PageText, at: number) =>
  page.text.lastIndexOf("\n", at - 1) + 1;

const countedAt = (page: PageText, at: number) =>
  at - (page.text.slice(0, at).match(/\n/g)?.length ?? 0);

export function offsetUnder({ lines }: PageText, top: number): FindOffset {
  return lines.find(({ baseline }) => baseline < top)?.start ?? Infinity;
}

const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]/u;

export function offsetOfTitle(
  page: PageText,
  title: string,
  top: number | null,
): FindOffset | null {
  const wanted = Array.from(title.normalize("NFKC").toLowerCase())
    .filter((letter) => !NOT_LETTER_OR_DIGIT.test(letter))
    .join("");
  if (wanted === "") return null;
  const from: number[] = [];
  let letters = "";
  for (const { 0: letter, index } of page.text.matchAll(/[\p{L}\p{N}]/gu)) {
    const plain = letter.normalize("NFKC").toLowerCase();
    for (let unit = 0; unit < plain.length; unit++) from.push(index);
    letters += plain;
  }
  const found: { readonly start: FindOffset; readonly away: number }[] = [];
  for (
    let at = letters.indexOf(wanted);
    at !== -1;
    at = letters.indexOf(wanted, at + 1)
  ) {
    const start = countedAt(page, lineStartIn(page, from[at]!));
    const { baseline } = page.lines[lineAt(page, start)]!;
    found.push({ start, away: top === null ? 0 : Math.abs(top - baseline) });
  }
  return found.length === 0
    ? null
    : found.reduce((best, next) => (next.away < best.away ? next : best)).start;
}

const LONGEST_SENTENCE = 600;

export const sentencesIn = ({ text }: PageText): readonly TextRange[] =>
  sentencesOf({
    text,
    lines: [
      {
        pageIndex: 0,
        start: 0,
        end: text.length,
        facts: {
          text,
          hyphenDropped: false,
          endsParagraph: false,
          box: [0, 0, 0, 0],
          fontSize: 0,
        },
      },
    ],
  }).filter(({ start, end }) => end - start <= LONGEST_SENTENCE);

export interface Piece {
  readonly text: string;
  readonly isHit: boolean;
}

export function piecesOf(
  text: string,
  matches: readonly (readonly [start: number, end: number])[],
): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const [start, end] of matches) {
    pieces.push(
      { text: text.slice(at, start), isHit: false },
      { text: text.slice(start, end), isHit: true },
    );
    at = end;
  }
  return [...pieces, { text: text.slice(at), isHit: false }];
}

const LINE_END = /[-\u2010\u00ad]\n|\s*\n\s*/gu;
const LETTER_END = /\p{L}$/u;
const LOWER_CASE = /^\p{Ll}/u;

export function inOneLine(pieces: readonly Piece[]): Piece[] {
  const whole = pieces.map(({ text }) => text).join("");
  const units = whole.split("");
  for (const { 0: end, index } of whole.matchAll(LINE_END)) {
    const before = whole.slice(0, index);
    const after = whole.slice(index + end.length);
    const hyphen = end.trim();
    units.fill("", index, index + end.length);
    if (hyphen === "") {
      const joined = joinLines([before, after]);
      units[index] = joined.slice(before.length, joined.length - after.length);
    } else if (!LETTER_END.test(before) || !LOWER_CASE.test(after))
      units[index] = hyphen;
  }
  let at = 0;
  return pieces.flatMap(({ text, isHit }) => {
    const shown = units
      .slice(at, (at += text.length))
      .join("")
      .replaceAll(/\s+/g, " ");
    return shown === "" ? [] : [{ text: shown, isHit }];
  });
}
