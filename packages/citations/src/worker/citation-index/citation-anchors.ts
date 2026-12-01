import { joinsRun } from "@zotlit/plugin-kernel/worker/citation-fragment.ts";

import { textDigest } from "./index-keys.ts";
import type { NoteScanRecord } from "./scan-note.ts";

export type AnchoredFields = Pick<
  NoteScanRecord,
  "citations" | "wikilinks" | "annotations"
>;

export interface ShiftRun {
  readonly from: number;
  readonly delta: number;
}

export interface CitationShifts {
  readonly from: string;
  readonly to: string;
  readonly runs: readonly ShiftRun[];
}

export const NO_CITATIONS = textDigest("");

export function citationDigest(text: string, record: AnchoredFields): string {
  const parts: (readonly [number, string])[] = [
    ...record.citations.map(
      ({ start, end }) => [start, `c${text.slice(start, end)}`] as const,
    ),
    ...record.wikilinks.map(({ position: { start, end } }, index) => {
      const previous = record.wikilinks[index - 1]?.position.end.offset;
      const joined =
        previous !== undefined && joinsRun(text.slice(previous, start.offset));
      return [
        start.offset,
        `${joined ? ";" : ""}w${text.slice(start.offset, end.offset)}`,
      ] as const;
    }),
    ...record.annotations.map(
      ({ position: { start, end } }) =>
        [start.offset, `a${text.slice(start.offset, end.offset)}`] as const,
    ),
  ];
  return textDigest(
    parts
      .sort((a, b) => a[0] - b[0])
      .map(([, part]) => part)
      .join("\0"),
  );
}

export function citationAnchors({
  citations,
  wikilinks,
  annotations,
}: AnchoredFields): number[] {
  return [
    ...citations.map(({ start }) => start),
    ...wikilinks.map(({ position }) => position.start.offset),
    ...annotations.map(({ position }) => position.start.offset),
  ].sort((a, b) => a - b);
}

export function anchorDigest(anchors: readonly number[]): string {
  return textDigest(anchors.join(","));
}

export function recordAnchorDigest(record: AnchoredFields): string {
  return anchorDigest(citationAnchors(record));
}

export function shiftRuns(
  before: readonly number[],
  after: readonly number[],
): ShiftRun[] {
  const runs: ShiftRun[] = [];
  before.forEach((from, index) => {
    const delta = after[index]! - from;
    if (runs.at(-1)?.delta !== delta) runs.push({ from, delta });
  });
  return runs;
}

export function shiftedStart(
  runs: readonly ShiftRun[],
  start: number,
): number | undefined {
  let delta: number | undefined;
  for (const run of runs) {
    if (run.from > start) break;
    delta = run.delta;
  }
  return delta === undefined ? undefined : start + delta;
}
