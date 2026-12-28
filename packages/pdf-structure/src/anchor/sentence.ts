import type { StructuredChar } from "#chars.ts";

import { withWholeRows } from "@zotlit/db/pdf-text/printed-rows";
import type { PlacedLine, TextRange } from "@zotlit/shared/sentence";
import { sentencesOf } from "@zotlit/shared/sentence";

import type { PdfSpan } from "./page-run.ts";
import { pageText } from "./page-run.ts";

import { median } from "#printed-lines.ts";
import { isWordBreakingHyphen } from "#text-selection.ts";

const LONGEST_PASSAGE_CHARACTERS = 600;

const cutsBesideHeadAndFoot = (lines: readonly PlacedLine[]): number[] =>
  lines.flatMap(({ start }, at) => {
    const before = lines[at - 1]?.facts;
    return (at === 1 || at === lines.length - 1) &&
      before?.endsParagraph === true &&
      !before.hyphenDropped
      ? [start]
      : [];
  });

function sentencesOn(readable: readonly StructuredChar[]): TextRange[] {
  const { source, offsets, lineStarts } = pageText(readable, []);
  const lines = withWholeRows(
    lineStarts.map((start, at) => {
      const end = (lineStarts[at + 1] ?? source.length) - 1;
      const own = readable.slice(offsets[start], offsets[end]! + 1);
      const last = own.at(-1)!;
      return {
        start,
        end,
        text: source.slice(start, end),
        hyphenDropped: last.ignorable === true && isWordBreakingHyphen(last.c),
        endsParagraph: last.paragraphBreakAfter === true,
        box: [
          Math.min(...own.map(({ rect }) => rect[0])),
          Math.min(...own.map(({ rect }) => rect[1])),
          Math.max(...own.map(({ rect }) => rect[2])),
          Math.max(...own.map(({ rect }) => rect[3])),
        ] as const,
        fontSize: median(own.map(({ fontSize }) => fontSize)),
        rotation: last.rotation,
        baseline: median(own.map(({ baseline }) => baseline)),
      };
    }),
  ).map(({ start, end, ...facts }) => ({ pageIndex: 0, start, end, facts }));
  const cuts = cutsBesideHeadAndFoot(lines);
  return sentencesOf({ text: source, lines }).flatMap(({ start, end }) => {
    const inside = cuts.filter((cut) => cut > start && cut < end);
    return [start, ...inside].map((from, at) => ({
      start: offsets[from]!,
      end: offsets[(inside[at] ?? end) - 1]! + 1,
    }));
  });
}

export function sentencesAround(
  place: PdfSpan,
  charsOf: (pageIndex: number) => readonly StructuredChar[],
): PdfSpan {
  const first = place[0];
  const last = place.at(-1)!;
  const { start } = sentencesOn(charsOf(first.pageIndex)).find(
    (sentence) => sentence.end > first.start,
  )!;
  const { end } = sentencesOn(charsOf(last.pageIndex)).findLast(
    (sentence) => sentence.start < last.end,
  )!;
  const [head, ...rest] = place.map((run) => ({
    pageIndex: run.pageIndex,
    start: run === first ? Math.min(start, run.start) : run.start,
    end: run === last ? Math.max(end, run.end) : run.end,
  }));
  const wide: PdfSpan = [head!, ...rest];
  const length = wide.reduce((sum, run) => sum + run.end - run.start, 0);
  return length > LONGEST_PASSAGE_CHARACTERS ? place : wide;
}
