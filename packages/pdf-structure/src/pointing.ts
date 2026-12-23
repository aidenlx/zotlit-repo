import type { Rect, StructuredChar } from "#chars.ts";

/** A finger misses a line more easily than a column, so a finger past the end of a line stays on that line. */
const ACROSS_LINES = 3;

interface Point {
  readonly x: number;
  readonly y: number;
}

export interface NearestChar {
  readonly index: number;
  /** From the point to the character's box, in PDF units. */
  readonly distance: number;
}

const vertical = ({ rotation }: StructuredChar) =>
  rotation === 90 || rotation === 270;

function gaps([x1, y1, x2, y2]: Rect, x: number, y: number) {
  return [Math.max(x1 - x, x - x2, 0), Math.max(y1 - y, y - y2, 0)] as const;
}

function closest(
  chars: readonly StructuredChar[],
  { x, y }: Point,
  counts: (char: StructuredChar) => boolean = () => true,
): NearestChar | null {
  let nearest: NearestChar | null = null;
  let best = Number.POSITIVE_INFINITY;
  for (const [index, char] of chars.entries()) {
    if (!counts(char)) continue;
    const [dx, dy] = gaps(char.inlineRect, x, y);
    const weighed = vertical(char)
      ? Math.hypot(dx * ACROSS_LINES, dy)
      : Math.hypot(dx, dy * ACROSS_LINES);
    if (weighed >= best) continue;
    best = weighed;
    nearest = { index, distance: Math.hypot(dx, dy) };
  }
  return nearest;
}

/** Where the line of a character runs, from its first to its last edge along the text. */
function lineExtent(
  chars: readonly StructuredChar[],
  index: number,
): readonly [number, number] {
  const axis = vertical(chars[index]!) ? 1 : 0;
  let start = index;
  while (start > 0 && !chars[start - 1]!.lineBreakAfter) start--;
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const char of chars.slice(start)) {
    low = Math.min(low, char.inlineRect[axis]);
    high = Math.max(high, char.inlineRect[axis + 2]!);
    if (char.lineBreakAfter) break;
  }
  return [low, high];
}

/**
 * The character nearest to a point of the page. `from` is the character where
 * a moving end was: between two columns the end stays in the column of `from`,
 * until the point is on a line of the other column.
 */
export function nearestChar(
  chars: readonly StructuredChar[],
  point: Point,
  from?: number,
): NearestChar | null {
  const nearest = closest(chars, point);
  const held = from === undefined ? undefined : chars[from];
  if (!nearest || !held) return nearest;
  const other = chars[nearest.index]!;
  if (vertical(held) !== vertical(other)) return nearest;
  const axis = vertical(held) ? 1 : 0;
  const [low, high] = lineExtent(chars, from!);
  const [otherLow, otherHigh] = lineExtent(chars, nearest.index);
  const at = axis === 1 ? point.y : point.x;
  const sameColumn = otherLow <= high && otherHigh >= low;
  if (sameColumn || (at >= otherLow && at <= otherHigh)) return nearest;
  return closest(
    chars,
    point,
    (char) =>
      char.inlineRect[axis] <= high && char.inlineRect[axis + 2]! >= low,
  );
}

/** The offset on the side of a character where the point lies. */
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

const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u;
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const words = new Intl.Segmenter(undefined, { granularity: "word" });

const inWord = (char: StructuredChar) => WORD_CHARACTER.test(char.c);
const unspaced = (char: StructuredChar) => UNSPACED_SCRIPT.test(char.c);

/** Zotero ends each word at the end of its line. A finger means the whole of a word that the line end divides. */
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

/**
 * The word that a finger on a character means: Zotero's word with no quotation
 * marks around it, or a word of the dictionary in Chinese, Japanese and Korean.
 * A finger on a punctuation mark means the word beside it.
 */
export function wordAt(
  chars: readonly StructuredChar[],
  index: number,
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
    const word = words.segment(text).containing(starts[touched - from]);
    if (!word) return { from, to };
    const inside = (start: number) =>
      start >= word.index && start < word.index + word.segment.length;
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
