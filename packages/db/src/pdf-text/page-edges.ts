import type { LineFacts, PageFacts } from "#pdf-record/index.ts";

type Box = LineFacts["box"];

/** A page as a reader sees it. */
export interface SeenPage {
  readonly view: Box;
  readonly lines: readonly SeenLine[];
}

interface SeenLine extends Pick<LineFacts, "text" | "box" | "fontSize"> {
  readonly isUpright: boolean;
}

export interface EdgeLine {
  readonly place: number;
  readonly text: string;
  /** Both distances are in points and go to the top of the line. */
  readonly fromTop: number;
  readonly fromBottom: number;
  readonly fontSize: number;
  /** The text in lower case, with "#" for each number and no spaces. */
  readonly words: string;
  readonly numbers: readonly number[];
  /** At least one of the numbers is Roman. It can be a word or a letter too, such as "Li" or "X". */
  readonly hasRomanNumber: boolean;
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

/** Stands for each number in the words of a line. */
const NUMBER_MARK = "#";

export const isOnlyNumber = ({ words }: EdgeLine) => words === NUMBER_MARK;

const quarterTurn = ([left, bottom, right, top]: Box): Box => [
  bottom,
  -right,
  top,
  -left,
];

/** `rotate` turns the page clockwise. */
export function asSeen(page: PageFacts): SeenPage {
  if (page.status === "failed") return { view: [0, 0, 0, 0], lines: [] };
  const { rotate } = page;
  const turned = (box: Box) => {
    let seen = box;
    for (let turn = 0; turn < rotate; turn += 90) seen = quarterTurn(seen);
    return seen;
  };
  return {
    view: turned(page.view),
    lines: page.lines.map(({ text, box, fontSize, rotation }) => ({
      text,
      box: turned(box),
      fontSize,
      isUpright: rotation === rotate,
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

/** On 1,078 labelled pages, 3 misses a head or a foot on 23 more pages, and 5 takes out 3 more lines of content. */
const EDGE_LINES = 4;

/** The upright lines at the two ends of a page, from the top. */
export function edgeLines({
  view: [, bottom, , top],
  lines,
}: SeenPage): EdgeLine[] {
  const fromTop = Array.from(lines.keys())
    .filter((place) => lines[place]!.isUpright)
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
      words: lowerCase.replaceAll(NUMBER, NUMBER_MARK).replaceAll(/\s+/gu, ""),
      numbers: numbers.map((number) =>
        isRomanNumber(number) ? romanValue(number) : Number(number),
      ),
      hasRomanNumber: numbers.some(isRomanNumber),
    };
  });
}
