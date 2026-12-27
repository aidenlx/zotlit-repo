import type { LineFacts } from "#pdf-record/index.ts";

type SeamLine = Pick<LineFacts, "text" | "box" | "fontSize"> &
  Partial<Pick<LineFacts, "hyphenDropped" | "endsParagraph">> & {
    readonly place: number;
  };

export interface PageSeam {
  readonly runsOnAt: number;
  readonly runsInAt: number;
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
const COLON_AT_END = /[:：]\s*$/u;
const LOWER_CASE_START = /^\s*["(“‘]?[\p{Ll},;)]/u;
const CAPTION_START =
  /^\s*(?:fig(?:ure)?|table|표|그림|图|圖|表|図)[\s.．]*\d/iu;
const HEADING_START =
  /^\s*(?:\d+(?:[.．]\d+)*[.．]?\s+\S|第[一二三四五六七八九十\d]+[章節节部编編]|[一二三四五六七八九十]+[、．.]|[(（][一二三四五六七八九十\d]+[)）])/iu;
/** Shares of the usual width of a line. A title, an address or a line of a table is often shorter. */
const SHORTEST_LAST_LINE = 0.8;
/** On 247 labelled PDFs, the titles of narrow columns are up to 0.91. */
const SHORTEST_FIRST_LINE = 0.92;

const widthOf = ({ box }: SeamLine) => box[2] - box[0];

function widthOnPage(line: SeamLine, page: readonly SeamLine[]): number {
  const widths = page
    .filter(({ fontSize }) => fontSize === line.fontSize)
    .map(widthOf)
    .toSorted((a, b) => a - b);
  return widthOf(line) / widths[Math.floor(widths.length / 2)]!;
}

function endsCaption(last: SeamLine, page: readonly SeamLine[]): boolean {
  const start =
    page
      .slice(0, page.indexOf(last))
      .findLastIndex(({ endsParagraph }) => endsParagraph) + 1;
  return CAPTION_START.test(page[start]!.text);
}

function goesOn(
  last: SeamLine,
  next: SeamLine,
  { page, nextPage }: Record<"page" | "nextPage", readonly SeamLine[]>,
): boolean {
  if (endsCaption(last, page)) return false;
  if (last.hyphenDropped === true || HYPHEN_AT_END.test(last.text))
    return !CAPTION_START.test(next.text);
  if (SENTENCE_END.test(last.text)) return false;
  // The quote or the list after a colon can be the smaller lines.
  const goesPastLines = last !== page.at(-1) || next !== nextPage[0];
  if (goesPastLines && COLON_AT_END.test(last.text)) return false;
  if (widthOnPage(last, page) < SHORTEST_LAST_LINE) return false;
  if (LOWER_CASE_START.test(next.text)) return true;
  if (CAPTION_START.test(next.text) || HEADING_START.test(next.text))
    return false;
  const endsText = SENTENCE_END.test(next.text) || COLON_AT_END.test(next.text);
  return (
    widthOf(last) >= SHORTEST_LAST_LINE * widthOf(next) &&
    (endsText || widthOnPage(next, nextPage) >= SHORTEST_FIRST_LINE)
  );
}

/** Notes, captions and tables are often smaller than the body and stand between the two parts of a paragraph. Both pages come without their furniture. */
export function seamBetween(
  page: readonly SeamLine[],
  nextPage: readonly SeamLine[],
): PageSeam | null {
  const size = bodySize([...page, ...nextPage]);
  const isSmall = ({ fontSize }: SeamLine) => fontSize < SMALLEST_BODY * size;
  const isBody = (line: SeamLine) =>
    !isSmall(line) && line.fontSize <= LARGEST_BODY * size;
  const lastAt = page.findLastIndex((line) => !isSmall(line));
  const last = page[lastAt];
  const first = nextPage.find((line) => !isSmall(line));
  const isTitlePage =
    charactersOf(page.slice(lastAt + 1)) >
    MOST_NOTES_PER_BODY * charactersOf(page.filter(isBody));
  if (
    last &&
    first &&
    isBody(last) &&
    isBody(first) &&
    !isTitlePage &&
    goesOn(last, first, { page, nextPage })
  )
    return { runsOnAt: last.place, runsInAt: first.place };
  const printedLast = page.at(-1);
  const printedFirst = nextPage[0];
  return printedLast &&
    printedFirst &&
    printedLast.fontSize === printedFirst.fontSize &&
    goesOn(printedLast, printedFirst, { page, nextPage })
    ? { runsOnAt: printedLast.place, runsInAt: printedFirst.place }
    : null;
}
