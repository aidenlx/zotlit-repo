import type { LineFacts } from "#pdf-record/index.ts";

type RowLine = Pick<
  LineFacts,
  "text" | "endsParagraph" | "box" | "fontSize" | "rotation" | "baseline"
>;

interface PrintedRow<Line> {
  readonly lines: readonly Line[];
  readonly box: LineFacts["box"];
  readonly fontSize: number;
  readonly lowestBaseline: number;
}

/** In font sizes. On 247 labelled PDFs, 1 to 1.5 join the same lines, 0.5 leaves rows of text divided, and 1.6 joins cells of a table. */
const LARGEST_SPACE = 1.25;
/** In font sizes. On the same PDFs, 1.25 joins the same text, 1 leaves rows of text divided, and 1.75 joins cells of a table. */
const LARGEST_OVERLAP = 1.5;
/** In font sizes. On the same PDFs, 0.8 to 0.99 join the same lines, 0.6 leaves rows of text divided, and 1 joins two rows of a table cell. */
const LARGEST_DROP = 0.9;

function isOnRow<Line extends RowLine>(
  { lines, box, fontSize, lowestBaseline }: PrintedRow<Line>,
  next: Line,
): boolean {
  const last = lines.at(-1)!;
  if (last.rotation !== 0 || next.rotation !== 0) return false;
  const [left, bottom, , top] = next.box;
  const size = Math.max(fontSize, next.fontSize);
  const space = left - last.box[2];
  return (
    bottom < box[3] &&
    top > box[1] &&
    space >= -LARGEST_OVERLAP * size &&
    space <= LARGEST_SPACE * size &&
    lowestBaseline - next.baseline <= LARGEST_DROP * size
  );
}

function rowsOf<Line extends RowLine>(
  lines: readonly Line[],
): PrintedRow<Line>[] {
  const rows: PrintedRow<Line>[] = [];
  for (const line of lines) {
    const row = rows.at(-1);
    if (row === undefined || !isOnRow(row, line)) {
      const { box, fontSize, baseline } = line;
      rows.push({ lines: [line], box, fontSize, lowestBaseline: baseline });
      continue;
    }
    rows[rows.length - 1] = {
      lines: [...row.lines, line],
      box: [
        Math.min(row.box[0], line.box[0]),
        Math.min(row.box[1], line.box[1]),
        Math.max(row.box[2], line.box[2]),
        Math.max(row.box[3], line.box[3]),
      ],
      fontSize: Math.max(row.fontSize, line.fontSize),
      lowestBaseline: Math.min(row.lowestBaseline, line.baseline),
    };
  }
  return rows;
}

/** In points. On the same PDFs, 1 to 10 give the same result. */
const EDGE_CHANGE = 2;
/** In font sizes. On the same PDFs, 0.6 to 1.5 give the same result, and 0.4 leaves 3 paragraphs divided. */
const LARGEST_ROW_GAP = 0.6;
/** On the same PDFs, 2 to 8 give the same result. */
const FEWEST_ROWS_OF_COLUMN = 3;
const EQUATION_NUMBER_AT_END = /[(（]\d+(?:\.\d+)*[a-z]?[)）]$/u;

function reachesColumnEdge<Line>(
  { box }: PrintedRow<Line>,
  rows: readonly PrintedRow<Line>[],
): boolean {
  const ends = rows
    .filter((row) => row.box[0] < box[2] && row.box[2] > box[0])
    .map((row) => row.box[2]);
  const countAt = (end: number) =>
    ends.filter((other) => Math.abs(other - end) <= EDGE_CHANGE).length;
  const own = countAt(box[2]);
  return (
    own >= FEWEST_ROWS_OF_COLUMN && ends.every((end) => countAt(end) <= own)
  );
}

function goesOnInNextRow<Line extends RowLine>(
  row: PrintedRow<Line>,
  next: PrintedRow<Line>,
  rows: readonly PrintedRow<Line>[],
): boolean {
  if (row.lines.length === 1 && next.lines.length === 1) return false;
  const isIndented = row.box[0] > next.box[0] + EDGE_CHANGE;
  return (
    row.fontSize === next.fontSize &&
    row.box[1] - next.box[3] <= LARGEST_ROW_GAP * row.fontSize &&
    next.box[0] <= row.box[0] + EDGE_CHANGE &&
    !(isIndented && EQUATION_NUMBER_AT_END.test(row.lines.at(-1)!.text)) &&
    reachesColumnEdge(row, rows)
  );
}

/** `endsParagraph` comes from Zotero's line rule, which starts a line and often a paragraph at a raised or lowered character of a formula. */
export function withWholeRows<Line extends RowLine>(
  lines: readonly Line[],
): Line[] {
  const rows = rowsOf(lines);
  return rows.flatMap((row, at) => {
    const next = rows[at + 1];
    return row.lines.map((line, place) =>
      line.endsParagraph &&
      (place < row.lines.length - 1 ||
        (next !== undefined && goesOnInNextRow(row, next, rows)))
        ? { ...line, endsParagraph: false }
        : line,
    );
  });
}
