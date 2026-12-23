import type { Rect } from "#chars.ts";

import type {
  DocumentFacts,
  GraphicBox,
  LineFacts,
  PageFacts,
  PageGraphics,
  PageStructureRecord,
  ReadPage,
} from "./types.ts";

const PART_PAGES = 32;

/** The first part has the facts of the document, so that a read of a page does not load them. */
const PAGE_PARTS_FROM = 1;

export const partOfPage = (pageIndex: number) => ({
  part: PAGE_PARTS_FROM + Math.floor(pageIndex / PART_PAGES),
  at: pageIndex % PART_PAGES,
});

/** A number of points with one decimal, as a whole number of tenths. */
const toTenths = (value: number): number => Math.round(value * 10);

/** The difference from the value before is smaller than the value, and often the same. */
const toDeltas = (values: readonly number[]): number[] =>
  values.map((value, at) => value - (values[at - 1] ?? 0));

function fromDeltas(deltas: readonly number[]): number[] {
  let value = 0;
  return deltas.map((delta) => (value += delta));
}

/** One list for each property of the lines of a page, because a list of alike values compresses best. The lengths are in tenths of a point. */
interface StoredLines {
  /** The texts, each with a line end. No text has a line end of its own. */
  readonly text: string;
  /** One digit for each line: 1 for a dropped hyphen, plus 2 for a paragraph end. */
  readonly ends: string;
  readonly baseline: readonly number[];
  /** From the bottom of the box to the baseline. */
  readonly below: readonly number[];
  readonly left: readonly number[];
  readonly width: readonly number[];
  readonly height: readonly number[];
  readonly font: readonly number[];
  readonly fontSize: readonly number[];
  readonly rotation: readonly number[];
  readonly fill: readonly (number | null)[];
  /** -1 for no ID. */
  readonly mcid: readonly number[];
}

function toStoredLines(lines: readonly LineFacts[]): StoredLines {
  const tenths = (length: (line: LineFacts) => number): number[] =>
    lines.map((line) => toTenths(length(line)));
  const baseline = tenths((line) => line.baseline);
  const bottom = tenths(({ box }) => box[1]);
  const left = tenths(({ box }) => box[0]);
  return {
    text: lines.map(({ text }) => `${text}\n`).join(""),
    ends: lines
      .map(
        ({ hyphenDropped, endsParagraph }) =>
          Number(hyphenDropped) + 2 * Number(endsParagraph),
      )
      .join(""),
    baseline: toDeltas(baseline),
    below: baseline.map((value, at) => value - bottom[at]!),
    left,
    width: tenths(({ box }) => box[2]).map((right, at) => right - left[at]!),
    height: tenths(({ box }) => box[3]).map((top, at) => top - bottom[at]!),
    font: lines.map(({ font }) => font),
    fontSize: tenths(({ fontSize }) => fontSize),
    rotation: lines.map(({ rotation }) => rotation),
    fill: lines.map(({ fill }) => fill),
    mcid: toDeltas(lines.map(({ mcid }) => mcid ?? -1)),
  };
}

function fromStoredLines(stored: StoredLines): LineFacts[] {
  const baselines = fromDeltas(stored.baseline);
  const mcids = fromDeltas(stored.mcid);
  return stored.text
    .split("\n")
    .slice(0, -1)
    .map((text, at) => {
      const ends = Number(stored.ends[at]);
      const baseline = baselines[at]!;
      const left = stored.left[at]!;
      const bottom = baseline - stored.below[at]!;
      return {
        text,
        hyphenDropped: ends % 2 === 1,
        endsParagraph: ends >= 2,
        box: [
          left / 10,
          bottom / 10,
          (left + stored.width[at]!) / 10,
          (bottom + stored.height[at]!) / 10,
        ],
        font: stored.font[at]!,
        fontSize: stored.fontSize[at]! / 10,
        rotation: stored.rotation[at]!,
        baseline: baseline / 10,
        fill: stored.fill[at]!,
        mcid: mcids[at] === -1 ? null : mcids[at]!,
      };
    });
}

interface StoredGraphics {
  readonly status: PageGraphics["status"];
  /** One letter for each box. */
  readonly types: string;
  readonly left: readonly number[];
  readonly bottom: readonly number[];
  readonly width: readonly number[];
  readonly height: readonly number[];
}

const toStoredGraphics = ({ status, boxes }: PageGraphics): StoredGraphics => ({
  status,
  types: boxes.map(({ type }) => type).join(""),
  left: boxes.map(({ box }) => box[0]),
  bottom: boxes.map(({ box }) => box[1]),
  width: boxes.map(({ box }) => box[2] - box[0]),
  height: boxes.map(({ box }) => box[3] - box[1]),
});

const fromStoredGraphics = ({
  status,
  types,
  left,
  bottom,
  width,
  height,
}: StoredGraphics): PageGraphics => ({
  status,
  boxes: left.map((x, at) => {
    const y = bottom[at]!;
    const box: Rect = [x, y, x + width[at]!, y + height[at]!];
    return { type: types[at] as GraphicBox["type"], box };
  }),
});

type OwnFacts = Omit<ReadPage, "status" | "lines" | "graphics">;

type Columns<Row> = { readonly [Key in keyof Row]: readonly Row[Key][] };

function toColumns<Row extends object>(rows: readonly Row[]): Columns<Row> {
  const columns: { [Key in keyof Row]?: Row[Key][] } = {};
  for (const key of Object.keys(rows[0] ?? {}) as (keyof Row)[])
    columns[key] = rows.map((row) => row[key]);
  return columns as Columns<Row>;
}

const rowAt = <Row extends object>(columns: Columns<Row>, at: number): Row =>
  Object.fromEntries(
    Object.entries<readonly unknown[]>(columns).map(([key, values]) => [
      key,
      values[at],
    ]),
  ) as Row;

/** One list for each property, with a value for each page that is read. */
interface StoredPart {
  readonly status: readonly PageFacts["status"][];
  readonly facts: Columns<OwnFacts>;
  readonly lines: Columns<StoredLines>;
  readonly graphics: Columns<StoredGraphics>;
}

function toStoredPart(pages: readonly PageFacts[]): StoredPart {
  const read = pages.filter((page) => page.status === "read");
  return {
    status: pages.map(({ status }) => status),
    facts: toColumns(
      read.map(
        ({ view, rotate, userUnit, quality, tags, links }): OwnFacts => ({
          view,
          rotate,
          userUnit,
          quality,
          tags,
          links,
        }),
      ),
    ),
    lines: toColumns(read.map(({ lines }) => toStoredLines(lines))),
    graphics: toColumns(read.map(({ graphics }) => toStoredGraphics(graphics))),
  };
}

export function decodePages(part: string): PageFacts[] {
  const stored = JSON.parse(part) as StoredPart;
  let read = 0;
  return stored.status.map((status) => {
    if (status === "failed") return { status };
    const at = read++;
    return {
      status,
      ...rowAt(stored.facts, at),
      lines: fromStoredLines(rowAt(stored.lines, at)),
      graphics: fromStoredGraphics(rowAt(stored.graphics, at)),
    };
  });
}

/** JSON texts: first the facts of the document, then one text for each 32 pages. */
export function encodeRecord({
  pages,
  ...document
}: PageStructureRecord): string[] {
  const parts = Array.from(
    { length: Math.ceil(pages.length / PART_PAGES) },
    (_, part) =>
      toStoredPart(pages.slice(part * PART_PAGES, (part + 1) * PART_PAGES)),
  );
  return [document satisfies DocumentFacts, ...parts].map((part) =>
    JSON.stringify(part),
  );
}

export function decodeRecord(parts: readonly string[]): PageStructureRecord {
  const [document, ...pages] = parts;
  return {
    ...(JSON.parse(document!) as DocumentFacts),
    pages: pages.flatMap(decodePages),
  };
}
