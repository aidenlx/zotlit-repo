export type Ranges = readonly (readonly [number, number])[];

export interface Segment {
  readonly text: string;
  readonly marked: boolean;
}

const ELLIPSIS = "…";
const GAP = " … ";
const CONTEXT = 12;
const WIDE_BLOCKS: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303f],
  [0x3040, 0x30ff],
  [0x3100, 0x31ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa960, 0xa97f],
  [0xac00, 0xd7af],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
  [0x20000, 0x3fffd],
];

const columns = (char: string): number => {
  const code = char.codePointAt(0)!;
  return WIDE_BLOCKS.some(([from, to]) => code >= from && code <= to) ? 2 : 1;
};

const widthOf = (text: string): number => {
  let width = 0;
  for (const char of text) width += columns(char);
  return width;
};

const isSpace = (char: string | undefined): boolean =>
  char !== undefined && char.trim() === "";

function forward(text: string, from: number, budget: number): number {
  let at = from;
  let width = 0;
  while (at < text.length) {
    const char = String.fromCodePoint(text.codePointAt(at)!);
    width += columns(char);
    if (width > budget) break;
    at += char.length;
  }
  return at;
}

function backward(text: string, to: number, budget: number): number {
  const chars = Array.from(text.slice(0, to));
  let at = to;
  let width = 0;
  for (let index = chars.length - 1; index >= 0; index--) {
    const char = chars[index]!;
    width += columns(char);
    if (width > budget) break;
    at -= char.length;
  }
  return at;
}

function wordStart(text: string, from: number, to: number): number {
  for (let at = to; at > from; at--) if (isSpace(text[at - 1])) return at;
  return from;
}

export function mergeRanges(ranges: Ranges): [number, number][] {
  const sorted = [...ranges].sort((a, b) =>
    a[0] === b[0] ? a[1] - b[1] : a[0] - b[0],
  );
  const out: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

function segmentsOf(
  text: string,
  [from, to]: readonly [number, number],
  ranges: Ranges,
): Segment[] {
  const out: Segment[] = [];
  const push = (start: number, end: number, marked: boolean) => {
    if (end <= start) return;
    const last = out.at(-1);
    const piece = text.slice(start, end);
    if (last?.marked === marked)
      out[out.length - 1] = { text: last.text + piece, marked };
    else out.push({ text: piece, marked });
  };
  let at = from;
  for (const [start, end] of mergeRanges(ranges)) {
    if (end <= at || start >= to) continue;
    push(at, start, false);
    push(Math.max(at, start), Math.min(end, to), true);
    at = Math.min(end, to);
  }
  push(at, to, false);
  return out;
}

const plain = (text: string): Segment => ({ text, marked: false });

const trimmedEnd = (text: string, end: number): number =>
  text.slice(0, end).trimEnd().length;

/** The first word start in from..to, after a space; with no space, the first character when its script has no spaces between words, else the match itself. */
function wordAfter(text: string, from: number, to: number): number {
  for (let at = from; at < to; at++)
    if (isSpace(text[at - 1]) && !isSpace(text[at])) return at;
  return columns(String.fromCodePoint(text.codePointAt(from)!)) === 2
    ? from
    : to;
}

/**
 * The text from a word shortly before its first match, with … where it cuts, so that the first line of it shows the match. The whole text when the match starts within twice that context of its start, or when it has no match.
 */
export function fromFirstMatch(
  text: string,
  ranges: Ranges,
  context = CONTEXT,
): Segment[] {
  const first = mergeRanges(ranges)[0];
  if (!first || widthOf(text.slice(0, first[0])) <= 2 * context)
    return segmentsOf(text, [0, text.length], ranges);
  const start = wordAfter(text, backward(text, first[0], context), first[0]);
  return [plain(ELLIPSIS), ...segmentsOf(text, [start, text.length], ranges)];
}

export function matchSnippet(
  text: string,
  ranges: Ranges,
  budget: number,
): Segment[] {
  if (widthOf(text) <= budget)
    return segmentsOf(text, [0, text.length], ranges);
  const visible = forward(text, 0, budget - ELLIPSIS.length);
  const first = mergeRanges(ranges)[0];
  if (!first || first[1] <= visible)
    return [
      ...segmentsOf(text, [0, trimmedEnd(text, visible)], ranges),
      plain(ELLIPSIS),
    ];
  const headCut = forward(text, 0, Math.floor(budget / 3));
  const wordEnd = wordStart(text, 0, headCut);
  const headEnd = trimmedEnd(text, wordEnd > 0 ? wordEnd : headCut);
  const room = budget - widthOf(text.slice(0, headEnd)) - GAP.length;
  const reach = backward(
    text,
    first[0],
    Math.min(CONTEXT, Math.floor(room / 3)),
  );
  let start = Math.max(headEnd, wordStart(text, reach, first[0]));
  if (forward(text, start, room) >= text.length)
    start = Math.max(headEnd, backward(text, text.length, room));
  while (start < text.length && isSpace(text[start])) start++;
  const whole = forward(text, start, room) >= text.length;
  const cut = forward(text, start, room - ELLIPSIS.length);
  const wordCut = wordStart(text, Math.max(start, first[1]), cut);
  const end = whole
    ? text.length
    : trimmedEnd(text, wordCut > Math.max(start, first[1]) ? wordCut : cut);
  return [
    ...segmentsOf(text, [0, headEnd], ranges),
    plain(GAP),
    ...segmentsOf(text, [start, end], ranges),
    ...(whole ? [] : [plain(ELLIPSIS)]),
  ];
}
