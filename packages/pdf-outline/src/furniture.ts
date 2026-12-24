import type { DocumentLayout, LayoutLine, PageLayout } from "./layout.ts";
import { numbersIn } from "./layout.ts";

type Row = PageLayout["rows"][number];

interface EdgeRow {
  readonly row: Row;
  /** The rows of the page, from this edge on. */
  readonly inward: readonly Row[];
  /** From the edge of the page, from 0. */
  readonly depth: number;
  readonly atTop: boolean;
  /** To the next row, in heights of this row. */
  readonly gap: number;
  readonly pageIndex: number;
}

/** Upright pages of a journal often have a download notice that runs along a side. */
function sideLines({ rows, lines, rotation }: PageLayout): LayoutLine[] {
  if (rotation !== 0) return [];
  const body = rows.slice(2, -2).flatMap((row) => row.lines);
  const left = body.length > 0 ? Math.min(...body.map((l) => l.box[0])) : 0;
  const right = body.length > 0 ? Math.max(...body.map((l) => l.box[2])) : 1e9;
  return lines.filter(
    ({ rotation: turned, chars, box }) =>
      turned !== 0 && chars >= 3 && (box[2] <= left + 2 || box[0] >= right - 2),
  );
}

function isRunningText(document: DocumentLayout, line: LayoutLine): boolean {
  const { text, pages } = line.repeats;
  const letters = line.keyLength - (line.key.match(/#/g)?.length ?? 0);
  return (
    letters >= 3 &&
    !line.isCaption &&
    (text >= 2 ||
      (pages <= 3 && text >= 1) ||
      (document.edgePages.get(line.key) ?? 0) >=
        Math.max(3, 0.01 * document.pages.length))
  );
}

function isPrintedNumber(
  { numberShifts }: DocumentLayout,
  line: LayoutLine,
  { depth, gap, row, pageIndex }: EdgeRow,
): boolean {
  if (!line.isPageNumber || depth > 1) return false;
  const numbers = numbersIn(line.text);
  const { position } = line.repeats;
  return (
    numbers.some((number) => numberShifts.has(number - pageIndex)) ||
    (numbers.length === 0 && position >= 1 && gap > 0.5) ||
    (depth === 0 && position >= 2 && gap > 0.9 && row.lines.length <= 2)
  );
}

/** A row at the edge of a later page, set apart from the text and in another style. */
function isSeparate(
  { bodySize, bodyFont }: DocumentLayout,
  { depth, gap, row, pageIndex }: EdgeRow,
): boolean {
  return (
    depth === 0 &&
    pageIndex > 0 &&
    row.lines.length <= 3 &&
    gap > 0.9 &&
    row.lines.every(({ repeats, isCaption, fontSize, font }) => {
      const { position, pages } = repeats;
      return (
        pages > 0 &&
        position / pages >= 0.6 &&
        position >= 3 &&
        !isCaption &&
        (Math.abs(fontSize - bodySize) > 0.4 || font !== bodyFont) &&
        fontSize < 1.25 * bodySize
      );
    })
  );
}

/** A row of small text on the first page, above more small text with a legal notice. */
function isFirstFooter(
  { bodySize }: DocumentLayout,
  { atTop, depth, inward, row, pageIndex }: EdgeRow,
): boolean {
  const isSmall = ({ fontSize }: LayoutLine): boolean =>
    fontSize <= bodySize - 0.8;
  return (
    pageIndex === 0 &&
    !atTop &&
    inward
      .slice(depth + 1, depth + 4)
      .some(({ lines }) =>
        lines.some((line) => line.isLegal && isSmall(line)),
      ) &&
    row.lines.every(isSmall)
  );
}

/** A row on top of the first page, above one with a legal notice or the page number. */
function isFirstHeader(
  { bodySize, numberShifts }: DocumentLayout,
  { atTop, depth, inward, row, pageIndex }: EdgeRow,
): boolean {
  const isPlain = ({ fontSize }: LayoutLine): boolean =>
    fontSize <= 1.1 * bodySize;
  return (
    pageIndex === 0 &&
    atTop &&
    depth < 2 &&
    row.lines.every(isPlain) &&
    inward
      .slice(depth + 1, 3)
      .some(({ lines }) =>
        lines.some(
          (line) =>
            isPlain(line) &&
            (line.isLegal ||
              numbersIn(line.suffix).some((number) =>
                numberShifts.has(number - pageIndex),
              )),
        ),
      )
  );
}

/** The lines of a page that are not its text: running heads, page numbers and notices. */
export function pageFurniture(
  document: DocumentLayout,
  pageIndex: number,
): ReadonlySet<LayoutLine> {
  const page = document.pages[pageIndex]!;
  const furniture = new Set(sideLines(page));
  for (const atTop of [true, false]) {
    const inward = (atTop ? page.rows : page.rows.toReversed()).filter((row) =>
      row.lines.some((line) => !furniture.has(line)),
    );
    for (const [depth, row] of inward.slice(0, 4).entries()) {
      const next = inward[depth + 1];
      const gap = next
        ? (atTop ? row.bottom - next.top : next.bottom - row.top) /
          Math.max(4, row.top - row.bottom)
        : 9;
      const edge = { row, inward, depth, atTop, gap, pageIndex };
      const strong = new Set(
        row.lines.filter(
          (line) =>
            isRunningText(document, line) ||
            (pageIndex === 0 &&
              line.isLegal &&
              !isPrintedNumber(document, line, edge)),
        ),
      );
      const found = new Set(
        row.lines.filter(
          (line) => strong.has(line) || isPrintedNumber(document, line, edge),
        ),
      );
      if (found.size === 0) {
        if (
          isSeparate(document, edge) ||
          isFirstFooter(document, edge) ||
          isFirstHeader(document, edge)
        )
          for (const line of row.lines) furniture.add(line);
        else if (depth >= 2) break;
        continue;
      }
      const takesRow =
        strong.size > 0 && (gap > 0.9 || found.size / row.lines.length >= 0.5);
      for (const line of row.lines)
        if (found.has(line) || (takesRow && !line.isCaption))
          furniture.add(line);
    }
  }
  return furniture;
}
