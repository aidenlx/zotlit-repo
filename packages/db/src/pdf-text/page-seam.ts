import type { LineFacts } from "#pdf-record/index.ts";

type SeamLine = Pick<LineFacts, "text" | "box" | "fontSize"> &
  Partial<Pick<LineFacts, "hyphenDropped">> & { readonly place: number };

/** The two lines that meet when a text goes over a page end. */
export interface PageSeam {
  /** The place of the last line of the text on the page. */
  readonly last: number;
  /** The place of its next line, on the next page. */
  readonly first: number;
}

/** A share of the size of the body. On 247 labelled PDFs, 0.95 joins 22 fewer sentences over a page end: some notes are only 0.4 points smaller than the body. */
const SMALLEST_BODY = 0.97;
const LARGEST_BODY = 1.08;

function bodySize(lines: readonly SeamLine[]): number {
  const characters = new Map<number, number>();
  for (const { fontSize, text } of lines)
    characters.set(fontSize, (characters.get(fontSize) ?? 0) + text.length);
  let size = 0;
  let most = 0;
  for (const [fontSize, count] of characters)
    if (count > most) [size, most] = [fontSize, count];
  return size;
}

/** The abstract of a title page is often smaller than the body too, and longer than the title and the authors above it. */
const MOST_NOTES_PER_BODY = 4;

const charactersOf = (lines: readonly SeamLine[]): number =>
  lines.reduce((sum, { text }) => sum + text.length, 0);

const HYPHEN_AT_END = /[-\u{2010}\u{2011}]$/u;
const SENTENCE_END = /[.!?。！？]["'”’」』)\]）]*[\d,\-– ]*$/u;
const LOWER_CASE_START = /^\s*["(“‘]?[\p{Ll},;)]/u;
const CAPTION_OR_HEADING_START =
  /^\s*(?:(?:fig(?:ure)?|table|표|그림|图|圖|表|図)[\s.．]*\d|\d+(?:[.．]\d+)*[.．]?\s+\S|第[一二三四五六七八九十\d]+[章節节部编編]|[一二三四五六七八九十]+[、．.]|[(（][一二三四五六七八九十\d]+[)）])/iu;
/** A title or a line of a table is often shorter than a line of a paragraph. */
const SHORTEST_FULL_LINE = 0.8;

const widthOf = ({ box }: SeamLine) => box[2] - box[0];

function goesOn(last: SeamLine, next: SeamLine): boolean {
  if (last.hyphenDropped === true || HYPHEN_AT_END.test(last.text)) return true;
  if (SENTENCE_END.test(last.text)) return false;
  return (
    LOWER_CASE_START.test(next.text) ||
    (!CAPTION_OR_HEADING_START.test(next.text) &&
      widthOf(last) >= SHORTEST_FULL_LINE * widthOf(next))
  );
}

/** Notes, captions and tables are often smaller than the body and stand between the two parts of a paragraph. Both pages come without their furniture. Null when no text goes over the page end. */
export function seamBetween(
  page: readonly SeamLine[],
  next: readonly SeamLine[],
): PageSeam | null {
  const size = bodySize([...page, ...next]);
  const isSmall = ({ fontSize }: SeamLine) => fontSize < SMALLEST_BODY * size;
  const isBody = (line: SeamLine) =>
    !isSmall(line) && line.fontSize <= LARGEST_BODY * size;
  const lastAt = page.findLastIndex((line) => !isSmall(line));
  const last = page[lastAt];
  const first = next.find((line) => !isSmall(line));
  const isTitlePage =
    charactersOf(page.slice(lastAt + 1)) >
    MOST_NOTES_PER_BODY * charactersOf(page.filter(isBody));
  if (
    last &&
    first &&
    isBody(last) &&
    isBody(first) &&
    !isTitlePage &&
    goesOn(last, first)
  )
    return { last: last.place, first: first.place };
  const printedLast = page.at(-1);
  const printedFirst = next[0];
  return printedLast &&
    printedFirst &&
    printedLast.fontSize === printedFirst.fontSize &&
    goesOn(printedLast, printedFirst)
    ? { last: printedLast.place, first: printedFirst.place }
    : null;
}
