import type { StructuredChar } from "#chars.ts";

import type { PlacedLine, TextRange } from "@zotlit/shared/sentence";
import { lineIndexAt, sentencesOf } from "@zotlit/shared/sentence";

import type { PdfRun, PdfSpan } from "./page-run.ts";
import type { LineRole } from "./sentence-layout.ts";
import {
  BULLET,
  END,
  endsBlock,
  lineRoles,
  printedPage,
} from "./sentence-layout.ts";

export { displayIssue } from "./sentence-layout.ts";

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
  readonly role: LineRole;
  issue: "formula" | "table" | "interrupted" | null;
}

const CONTINUATION =
  /^[\p{Ll},;)]|^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;

const HAN = /\p{sc=Han}/u;
const INLINE_PERIOD = /(?<=\b(?:[Ff]igs?|[Rr]efs?|vs|[a-z]\.[a-z]))\.(?=\s)/gu;
const PARAGRAPH_NUMBER = /(?<=^\d+)\.(?=\p{sc=Han})/gmu;
const INITIAL_PERIOD = /(?<=(?<!\S)\p{Lu})\.(?=\s+\p{Lu})/gu;
const PANEL_LETTER = /\b[Ff]igs?\.\s*\d+[\dA-Z,~– -]*$/u;
const CITATION =
  /\([^()]*(?:\bet al\.\s*,?\s*\d{4}|\[\d+\]|\d{4},\s*p\.\s*\d+)[^()]*\)/gu;
const NUMBERED_START = /^\d+(?:\s*(?:世纪|年)|\.\p{sc=Han})/u;
const CITED_AFTER_STOP =
  /(?<=[.。])\s*(?:\[\d+(?:[\s,;–-]+\d+)*\]|\d+(?:[\s,–-]+\d+)*)/gu;

function sentenceRanges(
  { source, offsets, lines }: ReturnType<typeof printedPage>,
  roles: readonly Part["role"][],
  chars: readonly StructuredChar[],
) {
  const ranges: (TextRange & { readonly segment: string })[] = [];
  const english = new Intl.Segmenter("en", { granularity: "sentence" });
  const chinese = new Intl.Segmenter("zh", { granularity: "sentence" });
  let start = 0;
  for (const [at, line] of lines.entries()) {
    const next = lines[at + 1];
    if (next && roles[at] === roles[at + 1] && !endsBlock(lines, at)) continue;
    const block = source
      .slice(start, line.end)
      .replaceAll(PARAGRAPH_NUMBER, "·")
      .replaceAll("\n", " ")
      .replaceAll(CITATION, (group) => group.replaceAll(".", "·"))
      .replaceAll(CITED_AFTER_STOP, (marker, index: number, text: string) => {
        const tail = text.slice(index + marker.length);
        if (
          marker.endsWith("]") &&
          /^\d/u.test(tail) &&
          !NUMBERED_START.test(tail)
        )
          return marker;
        const stop = chars[offsets[start + index - 1]!]!;
        const first = chars[offsets[start + index + marker.search(/\S/u)]!]!;
        const raised =
          first.baseline > stop.baseline && first.fontSize < stop.fontSize;
        return first.c === "[" || raised ? ")".repeat(marker.length) : marker;
      })
      .replaceAll(INITIAL_PERIOD, (dot, index: number, text: string) => {
        if (PANEL_LETTER.test(text.slice(0, index))) return dot;
        const at = start + index;
        return chars[offsets[at - 1]!]!.fontName ===
          chars[offsets[at]!]!.fontName
          ? "·"
          : dot;
      })
      .replaceAll(INLINE_PERIOD, "·");
    const segmenter = HAN.test(block) ? chinese : english;
    for (const { index, segment } of segmenter.segment(block)) {
      const from = start + index;
      const end = from + segment.trimEnd().length;
      if (end > from) ranges.push({ start: from, end, segment });
    }
    start = next?.start ?? source.length;
  }
  return ranges;
}

const UNRESOLVED_STOP =
  /(?:\D\.\d|\.\s+\p{Ll}+\p{Lu}|[.!?。！？]\s*[\p{sc=Greek}\p{Sm}])/u;
const UNCERTAIN_END = /(?:\p{Lu}{2,}\.|[\p{Ps}\p{Pi}]|[.!?。！？][”’"」』])$/u;
const UNCERTAIN_START = /^[\p{Ps}\p{Pi}\p{sc=Greek}\p{Sm}"\d]/u;

function uncertainBoundary(left: Part, right: Part) {
  return (
    UNCERTAIN_END.test(left.text) ||
    (END.test(left.text) &&
      UNCERTAIN_START.test(right.text) &&
      !(/。(?:\[\d+\])?$/u.test(left.text) && NUMBERED_START.test(right.text)))
  );
}

function dividePage(chars: readonly StructuredChar[]) {
  const page = printedPage(chars);
  const { source, offsets, lines } = page;
  const roles = lineRoles(lines);
  const ranges = sentenceRanges(page, roles, chars);
  const parts = ranges.map(({ start: from, end: to, segment }): Part => {
    const line = lineIndexAt({ lines }, from);
    const last = lineIndexAt({ lines }, to - 1);
    const marker = source.slice(from, to).match(BULLET)?.[0];
    const start =
      marker && from + marker.length < to ? from + marker.length : from;
    const text = source.slice(start, to).trim();
    const role = roles[line]!;
    const after = roles[last + 1];
    let issue: Part["issue"] = null;
    if (role === "formula" || role === "table") issue = role;
    else if (
      role === "body" &&
      ((to >= lines[last]!.end && !END.test(text) && after === "formula") ||
        (from === lines[line]!.start &&
          roles[line - 1] === "formula" &&
          CONTINUATION.test(text)))
    )
      issue = "formula";
    else if (role === "margin" || UNRESOLVED_STOP.test(segment))
      issue = "interrupted";
    return {
      start: offsets[start]!,
      end: offsets[to - 1]! + 1,
      text,
      size: lines[line]!.facts.fontSize,
      role,
      issue,
    };
  });
  const body: Part[] = [];
  for (const [at, part] of parts.entries()) {
    if (part.role !== "body") continue;
    const previous = body.at(-1);
    if (
      previous &&
      ((parts[at - 1]?.role === "caption" && continues(previous, part)) ||
        (parts[at - 1] === previous && uncertainBoundary(previous, part)))
    ) {
      previous.issue ??= "interrupted";
      part.issue ??= "interrupted";
    }
    body.push(part);
  }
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
): PdfSpan | Part["issue"] {
  const page = (at: number) => {
    const chars = charsOf(at);
    return chars && pageSentences(chars);
  };
  const here = page(pageIndex);
  const part = here?.parts.find(
    ({ start, end }) => start <= index && index < end,
  );
  if (!here || !part) return null;
  if (part.issue) return part.issue;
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
  if (before && !before.issue && continues(before, part))
    span.unshift(run(pageIndex - 1, before));
  if (after && !after.issue && continues(part, after))
    span.push(run(pageIndex + 1, after));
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
