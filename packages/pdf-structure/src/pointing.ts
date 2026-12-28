import type { StructuredChar } from "#chars.ts";
import type { TextColumn, TextLine } from "#columns.ts";

import { isUnspaced } from "@zotlit/shared/text-norm";

import { alongOf, gap, middle, overlaps } from "#columns.ts";

interface Point {
  readonly x: number;
  readonly y: number;
}

export interface NearestChar {
  readonly index: number;
  readonly pdfDistance: number;
}

export interface MovingEnd {
  readonly vertical: boolean;
  /** The character that the end touched last, if it is on this page. */
  readonly touched?: number;
}

function least<T>(
  values: readonly T[],
  costOf: (value: T) => readonly [number, number],
): T | undefined {
  let best: { readonly value: T; readonly cost: readonly number[] } | undefined;
  for (const value of values) {
    const cost = costOf(value);
    const lower =
      !best ||
      cost[0] < best.cost[0]! ||
      (cost[0] === best.cost[0] && cost[1] < best.cost[1]!);
    if (lower) best = { value, cost };
  }
  return best?.value;
}

const distances = (
  { vertical, along, across }: Pick<TextLine, "vertical" | "along" | "across">,
  { x, y }: Point,
) =>
  vertical
    ? { along: gap(along, y), across: gap(across, x) }
    : { along: gap(along, x), across: gap(across, y) };

const sameRow = (a: TextLine, b: TextLine) =>
  a.vertical === b.vertical &&
  (gap(a.across, middle(b.across)) === 0 ||
    gap(b.across, middle(a.across)) === 0);

const fromMiddle = (
  { vertical, along, across }: Pick<TextLine, "vertical" | "along" | "across">,
  { x, y }: Point,
) => ({
  along: Math.abs(middle(along) - (vertical ? y : x)),
  across: Math.abs(middle(across) - (vertical ? x : y)),
});

const nearestLineOf = (lines: readonly TextLine[], point: Point) =>
  least(lines, (line) => [
    distances(line, point).across,
    fromMiddle(line, point).across,
  ]);

function touchedChar(
  columns: readonly TextColumn[],
  point: Point,
): number | undefined {
  const touched = columns
    .flatMap(({ lines }) => lines)
    .filter((line) => distances(line, point).along === 0)
    .flatMap(({ vertical, firstIndex, chars }) =>
      chars
        .filter(
          ({ rect: [x1, y1, x2, y2] }) =>
            gap([x1, x2], point.x) === 0 && gap([y1, y2], point.y) === 0,
        )
        .map((char) => ({
          index: firstIndex + chars.indexOf(char),
          vertical,
          along: alongOf(char, vertical),
          across: alongOf(char, !vertical),
        })),
    );
  // The boxes of an accent and its letter, or of two tight lines, overlap.
  return least(touched, (box) => {
    const { along, across } = fromMiddle(box, point);
    return [across, along];
  })?.index;
}

function columnsBeside(
  columns: readonly TextColumn[],
  point: Point,
  held: TextColumn | undefined,
): readonly TextColumn[] {
  const away = (column: TextColumn) => {
    const { along, across } = distances(column, point);
    return Math.hypot(along, across);
  };
  const own = held ?? least(columns, (column) => [away(column), 0]);
  const stacked = columns.filter(
    ({ vertical, along }) =>
      vertical === own!.vertical && overlaps(along, own!.along),
  );
  const under = stacked.filter((column) => away(column) === 0);
  return under.length > 0 ? under : stacked;
}

export function nearestChar(
  columns: readonly TextColumn[],
  point: Point,
  end?: MovingEnd,
): NearestChar | null {
  const sameDirection = columns.filter(
    ({ vertical }) => !end || vertical === end.vertical,
  );
  const touched = touchedChar(sameDirection, point);
  if (touched !== undefined) return { index: touched, pdfDistance: 0 };
  const last = end?.touched;
  const held = sameDirection.find(({ lines }) =>
    lines.some(
      ({ firstIndex, chars }) =>
        last !== undefined &&
        last >= firstIndex &&
        last < firstIndex + chars.length,
    ),
  );
  const lines = columnsBeside(sameDirection, point, held).flatMap(
    (column) => column.lines,
  );
  const nearestLine = nearestLineOf(lines, point);
  if (!nearestLine) return null;
  const { vertical } = nearestLine;
  const inRow = lines
    .filter((line) => sameRow(line, nearestLine))
    .flatMap(({ chars, firstIndex }) =>
      chars.map((char, at) => {
        const [x1, y1, x2, y2] = char.inlineRect;
        const { along, across } = distances(
          {
            vertical,
            along: alongOf(char, vertical),
            across: vertical ? [x1, x2] : [y1, y2],
          },
          point,
        );
        return { index: firstIndex + at, along, across };
      }),
    );
  const { index, along, across } = least(inRow, (char) => [
    char.along,
    char.across,
  ])!;
  return { index, pdfDistance: Math.hypot(along, across) };
}

export function offsetBeside(
  chars: readonly StructuredChar[],
  index: number,
  { x, y }: Point,
): number {
  const { rotation, rect } = chars[index]!;
  const midX = (rect[0] + rect[2]) / 2;
  const midY = (rect[1] + rect[3]) / 2;
  const past =
    (rotation === 0 && x > midX) ||
    (rotation === 90 && y > midY) ||
    (rotation === 180 && x < midX) ||
    (rotation === 270 && y < midY);
  return past ? index + 1 : index;
}

/** The pieces in order make up the text. */
export type WordCutter = (text: string) => readonly string[];

const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u;
const HAN = /\p{Script=Han}/u;
const KANA_OR_HANGUL =
  /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

function cutWords(text: string, cutHan?: WordCutter): readonly string[] {
  if (cutHan && HAN.test(text) && !KANA_OR_HANGUL.test(text)) {
    try {
      return cutHan(text);
    } catch {
      // The dictionary of the cutter is absent or still loads.
    }
  }
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

const inWord = (char: StructuredChar) => WORD_CHARACTER.test(char.c);
const unspaced = ({ c }: StructuredChar) => isUnspaced(c.codePointAt(0)!);

/** Zotero sets `wordBreakAfter` at each line end, also inside a divided word. */
function endsWord(chars: readonly StructuredChar[], index: number): boolean {
  const char = chars[index]!;
  const next = chars[index + 1];
  if (!next || char.paragraphBreakAfter) return true;
  if (!char.lineBreakAfter) return char.wordBreakAfter ?? false;
  return !(char.ignorable || (unspaced(char) && unspaced(next)));
}

function touchedWordCharacter(
  chars: readonly StructuredChar[],
  index: number,
): number {
  const spaced = ({ spaceAfter, lineBreakAfter }: StructuredChar) =>
    spaceAfter || lineBreakAfter;
  for (let at = index; ; at--) {
    if (inWord(chars[at]!)) return at;
    if (at === 0 || spaced(chars[at - 1]!)) break;
  }
  for (let at = index; at < chars.length; at++) {
    if (inWord(chars[at]!)) return at;
    if (spaced(chars[at]!)) break;
  }
  return index;
}

export function wordAt(
  chars: readonly StructuredChar[],
  index: number,
  cutHan?: WordCutter,
): { readonly from: number; readonly to: number } {
  const touched = touchedWordCharacter(chars, index);
  let from = touched;
  let to = touched + 1;
  while (from > 0 && !endsWord(chars, from - 1)) from--;
  while (!endsWord(chars, to - 1)) to++;
  const run = chars.slice(from, to);
  if (!run.some(inWord)) return { from, to };
  if (run.some(unspaced)) {
    const starts: number[] = [];
    let text = "";
    for (const { c, ignorable } of run) {
      starts.push(text.length);
      if (!ignorable) text += c;
    }
    const at = starts[touched - from]!;
    let start = 0;
    let end = 0;
    for (const word of cutWords(text, cutHan)) {
      start = end;
      end += word.length;
      if (end > at) break;
    }
    const inside = (place: number) => place >= start && place < end;
    return {
      from: from + starts.findIndex(inside),
      to: from + starts.findLastIndex(inside) + 1,
    };
  }
  return {
    from: from + run.findIndex(inWord),
    to: from + run.findLastIndex(inWord) + 1,
  };
}

const CLOSING_OF: ReadonlyMap<string, string> = new Map([
  ["(", ")）"],
  ["（", ")）"],
  ["[", "]］"],
  ["［", "]］"],
  ["{", "}｝"],
  ["｛", "}｝"],
  ["【", "】"],
  ["〔", "〕"],
  ["《", "》"],
  ["「", "」"],
]);

export function endWithBrackets(
  chars: readonly StructuredChar[],
  { from, to }: { readonly from: number; readonly to: number },
): number {
  const open: string[] = [];
  const closes = (c: string) => open.at(-1)?.includes(c) ?? false;
  for (const { c } of chars.slice(from, to)) {
    const closing = CLOSING_OF.get(c);
    if (closing) open.push(closing);
    else if (closes(c)) open.pop();
  }
  let end = to;
  for (let at = to; at < chars.length && !inWord(chars[at]!); at++) {
    if (!closes(chars[at]!.c)) continue;
    open.pop();
    end = at + 1;
  }
  return end;
}
