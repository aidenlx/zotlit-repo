import { joinsRun } from "@zotlit/plugin-kernel/worker/citation-fragment.ts";

import { textDigest } from "./index-keys.ts";
import type {
  NoteScanRecord,
  SourceLocation,
  SourcePosition,
} from "./scan-note.ts";

export type AnchoredFields = Pick<
  NoteScanRecord,
  | "citations"
  | "citekeys"
  | "wikilinks"
  | "malformedWikilinks"
  | "annotations"
  | "malformedAnnotationCitations"
>;

export interface ShiftRun {
  readonly from: number;
  readonly delta: number;
  readonly line: number;
  readonly column: number;
}

export interface CitationShifts {
  readonly from: string;
  readonly to: string;
  readonly runs: readonly ShiftRun[];
}

type Anchor = Pick<SourceLocation, "offset"> & Partial<SourceLocation>;

export const NO_CITATIONS = textDigest("");

export function citationDigest(text: string, record: AnchoredFields): string {
  const source = ({ start, end }: SourcePosition) =>
    text.slice(start.offset, end.offset);
  const parts: (readonly [number, string])[] = [
    ...record.citations.map(
      ({ start, end, pandoc }) =>
        [start, `c${text.slice(start, end)}${JSON.stringify(pandoc)}`] as const,
    ),
    ...record.wikilinks.map(({ position, unusedFootnote }, index) => {
      const previous = record.wikilinks[index - 1]?.position.end.offset;
      const joined =
        previous !== undefined &&
        joinsRun(text.slice(previous, position.start.offset));
      return [
        position.start.offset,
        `${joined ? ";" : ""}${unusedFootnote ? "W" : "w"}${source(position)}`,
      ] as const;
    }),
    ...record.annotations.map(
      ({ position, unusedFootnote }) =>
        [
          position.start.offset,
          `${unusedFootnote ? "A" : "a"}${source(position)}`,
        ] as const,
    ),
    ...record.malformedWikilinks.map(
      ({ occurrence: { position } }) =>
        [position.start.offset, `m${source(position)}`] as const,
    ),
    ...record.malformedAnnotationCitations.map(
      ({ position }) =>
        [position.start.offset, `x${source(position)}`] as const,
    ),
  ];
  for (const occurrences of [
    record.citekeys,
    record.wikilinks,
    record.annotations,
  ]) {
    for (const { footnoteRef, position } of occurrences) {
      if (footnoteRef !== undefined)
        parts.push([footnoteRef, `f${source(position)}`]);
    }
  }
  return textDigest(
    parts
      .sort((a, b) => a[0] - b[0])
      .map(([, part]) => part)
      .join("\0"),
  );
}

export function citationAnchors(record: AnchoredFields): Anchor[] {
  return [
    ...record.citations.map(({ start }) => ({ offset: start })),
    ...[
      ...record.citekeys,
      ...record.wikilinks,
      ...record.malformedWikilinks.map(({ occurrence }) => occurrence),
      ...record.annotations,
      ...record.malformedAnnotationCitations,
    ].flatMap(({ position }) => [position.start, position.end]),
  ].sort((a, b) => a.offset - b.offset);
}

export function anchorDigest(anchors: readonly Anchor[]): string {
  return textDigest(
    anchors
      .map(({ offset, line, col }) =>
        line === undefined ? offset : `${offset}:${line}:${col}`,
      )
      .join(","),
  );
}

export function recordAnchorDigest(record: AnchoredFields): string {
  return anchorDigest(citationAnchors(record));
}

export function shiftRuns(
  before: readonly Anchor[],
  after: readonly Anchor[],
): ShiftRun[] {
  const runs: ShiftRun[] = [];
  let located = false;
  before.forEach((anchor, index) => {
    const next = after[index]!;
    const delta = next.offset - anchor.offset;
    const last = runs.at(-1);
    if (anchor.line === undefined) {
      if (last?.delta !== delta) {
        runs.push({ from: anchor.offset, delta, line: 0, column: 0 });
        located = false;
      }
      return;
    }
    const line = next.line! - anchor.line;
    const column = next.col! - anchor.col!;
    if (last?.delta === delta && !located) {
      runs[runs.length - 1] = { ...last, line, column };
      located = true;
    } else if (
      last?.delta !== delta ||
      last.line !== line ||
      last.column !== column
    ) {
      runs.push({ from: anchor.offset, delta, line, column });
      located = true;
    }
  });
  return runs;
}

function runAt(
  runs: readonly ShiftRun[],
  offset: number,
): ShiftRun | undefined {
  let found: ShiftRun | undefined;
  for (const run of runs) {
    if (run.from > offset) break;
    found = run;
  }
  return found;
}

export function shiftedStart(
  runs: readonly ShiftRun[],
  start: number,
): number | undefined {
  const run = runAt(runs, start);
  return run && start + run.delta;
}

export function shiftedPosition(
  runs: readonly ShiftRun[],
  { start, end }: SourcePosition,
): SourcePosition | undefined {
  const located = (at: SourceLocation): SourceLocation | undefined => {
    const run = runAt(runs, at.offset);
    return (
      run && {
        line: at.line + run.line,
        col: at.col + run.column,
        offset: at.offset + run.delta,
      }
    );
  };
  const from = located(start);
  const to = located(end);
  return from && to && { start: from, end: to };
}
