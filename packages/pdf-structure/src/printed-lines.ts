import type { StructuredChar } from "#chars.ts";

import { readableChars, WORD_BREAKING_HYPHEN } from "#text-selection.ts";

export interface PrintedLine {
  readonly text: string;
  /** The line ends with a hyphen that is not in the text: the next line has the rest of the word. */
  readonly hyphenDropped: boolean;
  readonly endsParagraph: boolean;
  /** The top of the line, in points from the bottom of the page. */
  readonly y: number;
  readonly fontSize: number;
}

export interface LineOfChars<Char extends StructuredChar> {
  readonly printed: PrintedLine;
  readonly chars: readonly Char[];
}

export const median = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[values.length >> 1]!;

/** Keeps the space after the last character, so that its length is the place of the next one in the line. */
export const textFromStart = (chars: readonly StructuredChar[]): string =>
  chars
    .map(
      ({ c, ignorable, spaceAfter }) =>
        `${ignorable ? "" : c}${spaceAfter ? " " : ""}`,
    )
    .join("")
    .replaceAll(/\s+/gu, " ")
    .trimStart()
    // The fork decomposes each character, such as a Hangul syllable, into its parts.
    .normalize("NFC");

const ENDS_IN_WORD = /\S$/u;

function printedLine(chars: readonly StructuredChar[]): PrintedLine {
  const last = chars.at(-1)!;
  const text = textFromStart(chars);
  const endsWithHyphen =
    last.ignorable === true && last.c === WORD_BREAKING_HYPHEN;
  const hyphenDropped = endsWithHyphen && ENDS_IN_WORD.test(text);
  return {
    text: endsWithHyphen && !hyphenDropped ? text + last.c : text.trimEnd(),
    hyphenDropped,
    endsParagraph: last.paragraphBreakAfter === true,
    y: Math.max(...chars.map(({ rect }) => rect[3])),
    fontSize: median(chars.map(({ fontSize }) => fontSize)),
  };
}

export function linesOfChars<Char extends StructuredChar>(
  structured: readonly Char[],
): LineOfChars<Char>[] {
  const lines: LineOfChars<Char>[] = [];
  let line: Char[] = [];
  const chars = readableChars(structured);
  for (const [at, char] of chars.entries()) {
    line.push(char);
    if (!char.lineBreakAfter && at < chars.length - 1) continue;
    const printed = printedLine(line);
    if (printed.text !== "") lines.push({ printed, chars: line });
    line = [];
  }
  return lines;
}
