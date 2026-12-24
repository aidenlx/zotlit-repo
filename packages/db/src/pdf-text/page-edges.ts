import type { LineFacts, PageFacts } from "#pdf-record/index.ts";

type Box = LineFacts["box"];

/** A line at the top or the bottom of a page. */
export interface EdgeLine {
  readonly place: number;
  readonly text: string;
  /** In points, to the top of the line. */
  readonly fromTop: number;
  readonly fromBottom: number;
  readonly fontSize: number;
  /** The text with "#" for each number. */
  readonly words: string;
  readonly numbers: readonly number[];
  /** A Roman number follows only a Roman number, because a letter such as "x" can be a word too. */
  readonly isRoman: boolean;
}

/** The 2 of "4.2" and of "10.1371/journal.pone.0105472.t002" is no page number. A Roman number is a word at an end of the line, as in "xiv Contents". */
const NUMBER = /(?<!\d(?:\.[a-z]*)?)\d+|^[ivxlc]+(?!\S)|(?<!\S)[ivxlc]+$/gu;

const ROMAN_DIGITS: ReadonlyMap<string, number> = new Map([
  ["i", 1],
  ["v", 5],
  ["x", 10],
  ["l", 50],
  ["c", 100],
]);

const isRomanNumber = (number: string) => ROMAN_DIGITS.has(number[0]!);

function romanValue(text: string): number {
  const digits = Array.from(text, (letter) => ROMAN_DIGITS.get(letter)!);
  return digits.reduce(
    (sum, digit, at) =>
      digit < (digits[at + 1] ?? 0) ? sum - digit : sum + digit,
    0,
  );
}

/** The words of a line that is only a number. */
export const ONLY_NUMBER = "#";

const quarterTurn = ([left, bottom, right, top]: Box): Box => [
  bottom,
  -right,
  top,
  -left,
];

/** The page with its boxes and rotations as a reader sees them: `rotate` turns the page clockwise. */
export function asSeen(page: PageFacts): PageFacts {
  if (page.status === "failed" || page.rotate === 0) return page;
  const { rotate } = page;
  const turned = (box: Box) => {
    let seen = box;
    for (let turn = 0; turn < rotate; turn += 90) seen = quarterTurn(seen);
    return seen;
  };
  return {
    ...page,
    rotate: 0,
    view: turned(page.view),
    lines: page.lines.map((line) => ({
      ...line,
      box: turned(line.box),
      rotation: (line.rotation - rotate + 360) % 360,
    })),
  };
}

/** The first and the last items, each one time. */
export const endsOf = <Item>(
  items: readonly Item[],
  atEachEnd: number,
): readonly Item[] =>
  items.length <= 2 * atEachEnd
    ? items
    : [...items.slice(0, atEachEnd), ...items.slice(-atEachEnd)];

/** The lines at each end of a page that can be a head, a foot or a page number. Each limit of the rules for them was changed alone on 1,078 labelled pages: here, 3 misses a head or a foot on 23 more pages, and 5 takes out 3 more lines of content. */
const EDGE_LINES = 4;

/** The upright lines at the two ends of a page that `asSeen` gives, from the top. */
export function edgeLines(page: PageFacts): EdgeLine[] {
  if (page.status === "failed") return [];
  const { lines } = page;
  const [, bottom, , top] = page.view;
  const fromTop = Array.from(lines.keys())
    .filter((place) => lines[place]!.rotation === 0)
    .toSorted((a, b) => lines[b]!.box[3] - lines[a]!.box[3]);
  return endsOf(fromTop, EDGE_LINES).map((place) => {
    const line = lines[place]!;
    const text = line.text.normalize("NFKC").trim();
    const lowerCase = text.toLowerCase();
    const numbers = lowerCase.match(NUMBER) ?? [];
    return {
      place,
      text,
      fromTop: top - line.box[3],
      fromBottom: line.box[3] - bottom,
      fontSize: line.fontSize,
      words: lowerCase.replaceAll(NUMBER, ONLY_NUMBER).replaceAll(/\s+/gu, ""),
      numbers: numbers.map((number) =>
        isRomanNumber(number) ? romanValue(number) : Number(number),
      ),
      isRoman: numbers.some(isRomanNumber),
    };
  });
}
