import type { StructuredChar } from "#chars.ts";

import { withWholeRows } from "@zotlit/db/pdf-text/printed-rows";
import type { PlacedLine, TextRange } from "@zotlit/shared/sentence";
import { lineIndexAt, sentencesOf } from "@zotlit/shared/sentence";

import type { PdfRun, PdfSpan } from "./page-run.ts";
import { pageText } from "./page-run.ts";

import { median } from "#printed-lines.ts";
import { isWordBreakingHyphen } from "#text-selection.ts";

export const LONGEST_PASSAGE_CHARACTERS = 600;

const cutsBesideHeadAndFoot = (lines: readonly PlacedLine[]): number[] =>
  lines.flatMap(({ start }, at) => {
    const before = lines[at - 1]?.facts;
    return (at === 1 || at === lines.length - 1) &&
      before?.endsParagraph === true &&
      !before.hyphenDropped
      ? [start]
      : [];
  });

function printedPage(readable: readonly StructuredChar[]) {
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
  return { source, offsets, lines };
}

function splitAt(
  { source, lines }: ReturnType<typeof printedPage>,
  cuts: readonly number[],
): TextRange[] {
  return sentencesOf({ text: source, lines }).flatMap(({ start, end }) => {
    const inside = cuts.filter((cut) => cut > start && cut < end);
    return [start, ...inside].map((start, at) => ({
      start,
      end: inside[at] ?? end,
    }));
  });
}

function sentencesOn(readable: readonly StructuredChar[]): TextRange[] {
  const page = printedPage(readable);
  return splitAt(page, cutsBesideHeadAndFoot(page.lines)).map(
    ({ start, end }) => ({
      start: page.offsets[start]!,
      end: page.offsets[end - 1]! + 1,
    }),
  );
}

interface Part extends TextRange {
  readonly text: string;
  readonly size: number;
  readonly aside: boolean;
}

const CAPTION = /^(?:(?:fig(?:ure)?|table)\.?\s*\d|[图圖表]\s*\d)/iu;
const NOTE = /^(?:\d{1,3}[.)]?|[*†‡])\s+\p{Lu}/u;
const FOLIO = /^\s*[-–—]?\s*\d+\s*[-–—]?\s*$/u;
const END = /[.!?。！？]["”’')\]）」』]*(?:\s?\[[\d, –-]+\]|\d+)?$/u;
const CONTINUATION =
  /^[\p{Ll},;)]|^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;

function dividePage(chars: readonly StructuredChar[]) {
  const { source, offsets, lines } = printedPage(chars);
  const size = median(lines.map(({ facts }) => facts.fontSize));
  const aside = lines.map(({ facts }, at) => {
    const first = at === 0;
    const last = at === lines.length - 1;
    return (
      CAPTION.test(facts.text) ||
      ((first || last) &&
        (FOLIO.test(facts.text) || facts.fontSize < size - 1)) ||
      (first && facts.endsParagraph && /\d$/u.test(facts.text)) ||
      (at >= lines.length / 2 - 1 &&
        NOTE.test(facts.text) &&
        (facts.fontSize < size || lines[at - 1]?.facts.endsParagraph === true))
    );
  });
  const cuts = lines.flatMap(({ start }, at) =>
    at > 0 && (aside[at] || aside[at - 1]) ? [start] : [],
  );
  const parts = splitAt({ source, offsets, lines }, cuts).map(
    ({ start: from, end: to }): Part => {
      const line = lineIndexAt({ lines }, from);
      return {
        start: offsets[from]!,
        end: offsets[to - 1]! + 1,
        text: source.slice(from, to).trim(),
        size: lines[line]!.facts.fontSize,
        aside: aside[line]!,
      };
    },
  );
  const body = parts.filter((part) => !part.aside);
  return { parts, first: body[0], last: body.at(-1) };
}

const divided = new WeakMap<
  readonly StructuredChar[],
  ReturnType<typeof dividePage>
>();

function continues(left: Part, right: Part): boolean {
  return (
    !END.test(left.text) &&
    CONTINUATION.test(right.text) &&
    Math.abs(left.size - right.size) < 1
  );
}

export function pageSentences(chars: readonly StructuredChar[]) {
  let result = divided.get(chars);
  if (!result) {
    result = dividePage(chars);
    divided.set(chars, result);
  }
  return result;
}

export function sentenceAt(
  pageIndex: number,
  index: number,
  charsOf: (pageIndex: number) => readonly StructuredChar[] | null,
): PdfSpan | null {
  const page = (at: number) => {
    const chars = charsOf(at);
    return chars && pageSentences(chars);
  };
  const here = page(pageIndex);
  const part = here?.parts.find(
    ({ start, end }) => start <= index && index < end,
  );
  if (!here || !part) return null;
  const run = (at: number, { start, end }: Part): PdfRun => ({
    pageIndex: at,
    start,
    end,
  });
  const current = run(pageIndex, part);
  const before =
    part === here.first && pageIndex > 0 ? page(pageIndex - 1)?.last : null;
  const after = part === here.last ? page(pageIndex + 1)?.first : null;
  const span: [PdfRun, ...PdfRun[]] = [current];
  if (before && continues(before, part))
    span.unshift(run(pageIndex - 1, before));
  if (after && continues(part, after)) span.push(run(pageIndex + 1, after));
  return span;
}

const tooLongForSentence = (span: PdfSpan): boolean =>
  span.reduce((sum, run) => sum + run.end - run.start, 0) >
  LONGEST_PASSAGE_CHARACTERS;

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
  return tooLongForSentence(wide) ? place : wide;
}
