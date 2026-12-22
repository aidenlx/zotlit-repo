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

const median = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[values.length >> 1]!;

function printedLine(chars: readonly StructuredChar[]): PrintedLine {
  const last = chars.at(-1)!;
  return {
    text: chars
      .map(
        ({ c, ignorable, spaceAfter }) =>
          `${ignorable ? "" : c}${spaceAfter ? " " : ""}`,
      )
      .join("")
      .replaceAll(/\s+/gu, " ")
      .trim(),
    hyphenDropped: last.ignorable === true && last.lineBreakAfter === true,
    endsParagraph: last.paragraphBreakAfter === true,
    y: Math.max(...chars.map(({ rect }) => rect[3])),
    fontSize: median(chars.map(({ fontSize }) => fontSize)),
  };
}

/** The lines of a page as the reader sees them, in reading order. A line with no text is left out. */
export function printedLines(
  structured: readonly StructuredChar[],
): PrintedLine[] {
  const lines: PrintedLine[] = [];
  let line: StructuredChar[] = [];
  const chars = readableChars(structured);
  for (const [at, char] of chars.entries()) {
    line.push(char);
    if (!char.lineBreakAfter && at < chars.length - 1) continue;
    const printed = printedLine(line);
    if (printed.text !== "") lines.push(printed);
    line = [];
  }
  return lines;
}
