import type {
  DocumentFacts,
  LineFacts,
  PageFacts,
  PageStructureRecord,
  RaisedRun,
  ReadPage,
} from "./types.ts";

const PART_PAGES = 32;

export const DOCUMENT_PART = 0;
const PAGE_PARTS_FROM = 1;

export const partOfPage = (pageIndex: number) => ({
  part: PAGE_PARTS_FROM + Math.floor(pageIndex / PART_PAGES),
  at: pageIndex % PART_PAGES,
});

const toTenths = (value: number): number => Math.round(value * 10);

const toDeltas = (values: readonly number[]): number[] =>
  values.map((value, at) => value - (values[at - 1] ?? 0));

function fromDeltas(deltas: readonly number[]): number[] {
  let value = 0;
  return deltas.map((delta) => (value += delta));
}

const LINE_FLAGS = { hyphenDropped: 1, endsParagraph: 2, clipped: 4 };

interface StoredLines {
  readonly text: string;
  readonly flags: string;
  readonly baseline: readonly number[];
  readonly baselineAboveBottom: readonly number[];
  readonly left: readonly number[];
  readonly width: readonly number[];
  readonly height: readonly number[];
  readonly font: readonly number[];
  readonly fontSize: readonly number[];
  readonly rotation: readonly number[];
  readonly raised: readonly (readonly [
    line: number,
    runs: readonly RaisedRun[],
  ])[];
}

function toStoredLines(lines: readonly LineFacts[]): StoredLines {
  const tenths = (length: (line: LineFacts) => number): number[] =>
    lines.map((line) => toTenths(length(line)));
  const baseline = tenths((line) => line.baseline);
  const bottom = tenths(({ box }) => box[1]);
  const left = tenths(({ box }) => box[0]);
  return {
    text: lines.map(({ text }) => `${text}\n`).join(""),
    flags: lines
      .map(
        ({ hyphenDropped, endsParagraph, clipped }) =>
          LINE_FLAGS.hyphenDropped * Number(hyphenDropped) +
          LINE_FLAGS.endsParagraph * Number(endsParagraph) +
          LINE_FLAGS.clipped * Number(clipped),
      )
      .join(""),
    baseline: toDeltas(baseline),
    baselineAboveBottom: baseline.map((value, at) => value - bottom[at]!),
    left,
    width: tenths(({ box }) => box[2]).map((right, at) => right - left[at]!),
    height: tenths(({ box }) => box[3]).map((top, at) => top - bottom[at]!),
    font: lines.map(({ font }) => font),
    fontSize: tenths(({ fontSize }) => fontSize),
    rotation: lines.map(({ rotation }) => rotation),
    raised: lines.flatMap(({ raised }, at) =>
      raised ? [[at, raised] as const] : [],
    ),
  };
}

function fromStoredLines(stored: StoredLines): LineFacts[] {
  const baselines = fromDeltas(stored.baseline);
  const raisedRuns = new Map(stored.raised);
  return stored.text
    .split("\n")
    .slice(0, -1)
    .map((text, at) => {
      const flags = Number(stored.flags[at]);
      const baseline = baselines[at]!;
      const left = stored.left[at]!;
      const raised = raisedRuns.get(at);
      const bottom = baseline - stored.baselineAboveBottom[at]!;
      return {
        text,
        hyphenDropped: (flags & LINE_FLAGS.hyphenDropped) !== 0,
        endsParagraph: (flags & LINE_FLAGS.endsParagraph) !== 0,
        clipped: (flags & LINE_FLAGS.clipped) !== 0,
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
        ...(raised && { raised }),
      };
    });
}

type OwnFacts = Omit<ReadPage, "status" | "lines">;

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

interface StoredPart {
  readonly status: readonly PageFacts["status"][];
  readonly facts: Columns<OwnFacts>;
  readonly lines: Columns<StoredLines>;
}

function toStoredPart(pages: readonly PageFacts[]): StoredPart {
  const read = pages.filter((page) => page.status === "read");
  return {
    status: pages.map(({ status }) => status),
    facts: toColumns(
      read.map(
        ({ view, rotate, userUnit, quality, tags, links, dois }): OwnFacts => ({
          view,
          rotate,
          userUnit,
          quality,
          tags,
          links,
          dois,
        }),
      ),
    ),
    lines: toColumns(read.map(({ lines }) => toStoredLines(lines))),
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
