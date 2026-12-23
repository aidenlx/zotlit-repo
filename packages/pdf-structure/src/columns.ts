import type { StructuredChar } from "#chars.ts";

export type Extent = readonly [low: number, high: number];

/** A line in its own directions, so that text that runs up is as text that runs right. */
export interface TextLine {
  readonly vertical: boolean;
  readonly firstIndex: number;
  readonly chars: readonly StructuredChar[];
  readonly along: Extent;
  /** The height of most characters: a superscript or a tall sign does not change it. */
  readonly across: Extent;
}

/** Lines one above the other. The rectangle around them has no line of another column. */
export interface TextColumn {
  readonly vertical: boolean;
  readonly lines: readonly TextLine[];
  readonly along: Extent;
  readonly across: Extent;
}

export const gap = ([low, high]: Extent, at: number): number =>
  Math.max(low - at, at - high, 0);

export const middle = ([low, high]: Extent): number => (low + high) / 2;

export const overlaps = (a: Extent, b: Extent): boolean =>
  a[0] < b[1] && b[0] < a[1];

const around = (extents: readonly Extent[]): Extent => [
  Math.min(...extents.map(([low]) => low)),
  Math.max(...extents.map(([, high]) => high)),
];

const median = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[values.length >> 1]!;

export const alongOf = (char: StructuredChar, vertical: boolean): Extent =>
  vertical ? [char.rect[1], char.rect[3]] : [char.rect[0], char.rect[2]];

function lineOf(
  chars: readonly StructuredChar[],
  firstIndex: number,
): TextLine {
  const { rotation } = chars[0]!;
  const vertical = rotation === 90 || rotation === 270;
  const axis = vertical ? 0 : 1;
  return {
    vertical,
    firstIndex,
    chars,
    along: around(chars.map((char) => alongOf(char, vertical))),
    across: [
      median(chars.map(({ rect }) => rect[axis])),
      median(chars.map(({ rect }) => rect[axis + 2]!)),
    ],
  };
}

function textLines(chars: readonly StructuredChar[]): TextLine[] {
  const lines: TextLine[] = [];
  let start = 0;
  for (const [index, char] of chars.entries()) {
    if (!char.lineBreakAfter && index < chars.length - 1) continue;
    lines.push(lineOf(chars.slice(start, index + 1), start));
    start = index + 1;
  }
  return lines;
}

const join = (a: TextColumn, b: TextColumn): TextColumn => ({
  vertical: a.vertical,
  lines: [...a.lines, ...b.lines],
  along: around([a.along, b.along]),
  across: around([a.across, b.across]),
});

const apart = (a: TextLine, b: TextLine) =>
  Math.abs(middle(a.across) - middle(b.across));

export function textColumns(chars: readonly StructuredChar[]): TextColumn[] {
  const lines = textLines(chars);
  const columns = new Map<TextLine, TextColumn>(
    lines.map((line) => [line, { ...line, lines: [line] }]),
  );
  const stacked = lines
    .flatMap((a, index) =>
      lines
        .slice(index + 1)
        .filter((b) => a.vertical === b.vertical && overlaps(a.along, b.along))
        .map((b) => [a, b] as const),
    )
    .toSorted(([a, b], [c, d]) => apart(a, b) - apart(c, d));
  for (const [a, b] of stacked) {
    const one = columns.get(a)!;
    const other = columns.get(b)!;
    if (one === other) continue;
    const joined = join(one, other);
    const holdsAnother = lines.some(
      (line) =>
        line.vertical === joined.vertical &&
        overlaps(line.along, joined.along) &&
        gap(joined.across, middle(line.across)) === 0 &&
        ![one, other].includes(columns.get(line)!),
    );
    if (holdsAnother) continue;
    for (const line of joined.lines) columns.set(line, joined);
  }
  return [...new Set(columns.values())];
}
