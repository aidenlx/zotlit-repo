import type { StructuredChar } from "#chars.ts";

import { readableChars } from "#text-selection.ts";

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

function printedLine(chars: readonly StructuredChar[]): PrintedLine {
  const last = chars.at(-1)!;
  // A dash alone in a table cell divides no word.
  const onlyHyphens = chars.every(({ ignorable }) => ignorable);
  return {
    text: chars
      .map(
        ({ c, ignorable, spaceAfter }) =>
          `${ignorable && !onlyHyphens ? "" : c}${spaceAfter ? " " : ""}`,
      )
      .join("")
      .replaceAll(/\s+/gu, " ")
      .trim()
      // The fork decomposes each character, such as a Hangul syllable, into its parts.
      .normalize("NFC"),
    hyphenDropped:
      !onlyHyphens && last.ignorable === true && last.lineBreakAfter === true,
    endsParagraph: last.paragraphBreakAfter === true,
    y: Math.max(...chars.map(({ rect }) => rect[3])),
    fontSize: median(chars.map(({ fontSize }) => fontSize)),
  };
}

/** Each printed line with the characters that make it. */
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
