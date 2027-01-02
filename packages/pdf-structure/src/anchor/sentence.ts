import type { StructuredChar } from "#chars.ts";
import type { LineRole } from "#printed-lines.ts";

import type { PlacedLine, TextRange } from "@zotlit/shared/sentence";
import { lineIndexAt, sentencesOf } from "@zotlit/shared/sentence";

import type { PdfRun, PdfSpan } from "./page-run.ts";

import {
  BULLET,
  END,
  changesColumn,
  endsBlock,
  insideParentheses,
  lineRoles,
  marginBand,
  printedPage,
} from "#printed-lines.ts";

export { displayIssue } from "#printed-lines.ts";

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
  readonly preceding: string;
  readonly firstLine: number;
  readonly lastLine: number;
  readonly size: number;
  readonly mixedFace: boolean;
  readonly closed: boolean;
  readonly role: LineRole;
  issue: "formula" | "table" | "interrupted" | null;
}

export interface SentenceCandidate {
  readonly runs: PdfSpan;
  readonly parts: readonly Part[];
  readonly edge: boolean;
}

const CONTINUATION = /^[\p{Ll}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana},;)]/u;
const QUANTITY_OR_CLOSE = /^[\p{N}\p{Pe}\p{Pf}%％‰°℃℉µμ]/u;

const HAN = /\p{sc=Han}/u;
const INLINE_PERIOD = /(?<=\b(?:[Ff]igs?|[Rr]efs?|vs|[a-z]\.[a-z]))\.(?=\s)/gu;
const PARAGRAPH_NUMBER = /(?<=^\d+)\.(?=\p{sc=Han})/gmu;
const VERSION_PERIOD = /(?<=\d+\.\d+)\.(?=[A-Za-z]\d)/gu;
const INITIAL_PERIOD = /(?<=(?<!\S)\p{Lu})\.(?=\s+\p{Lu})/gu;
const PANEL_LETTER = /\b[Ff]igs?\.\s*\d+[\dA-Z,~– -]*$/u;
const CITATION =
  /\([^()]*(?:\bet al\.\s*,?\s*\d{4}|\[\d+\]|\d{4},\s*p\.\s*\d+)[^()]*\)/gu;
const NUMBERED_START =
  /^\d+(?:(?:\s*\p{Pd}\s*\d+)?\s*(?:世纪|[年个])|\.?\p{sc=Han})/u;
const CITED_AFTER_STOP =
  /(?<=[.。])\s*(?:\[\s*\d+(?:[\s,;\p{Pd}]+\d+)*\s*\]|\d+(?:[\s,\p{Pd}]+\d+)*)/gu;
const OPEN_AFTER_STOP = /(?<=。\)*)[\p{Ps}\p{Pi}"]/gu;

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
      .replaceAll(VERSION_PERIOD, "·")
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
      .replaceAll(OPEN_AFTER_STOP, "·")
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
  /(?:\D\.\d|\.\s+\p{Ll}+\p{Lu}|[.!?！？]\s*[\p{sc=Greek}\p{Sm}])/u;
const UNCERTAIN_END = /(?:[\p{Ps}\p{Pi}]|[.!?。！？][”’"」』])$/u;
const UNCERTAIN_START = /^[\p{Ps}\p{Pi}\p{sc=Greek}\p{Sm}"\d]/u;

function uncertainBoundary(left: Part, right: Part, atEdge = false) {
  if (/。(?:\s*\[[^\]]+\])?$/u.test(left.text))
    return right.text.startsWith("[");
  return (
    UNCERTAIN_END.test(left.text) ||
    insideParentheses(left.text, right.text) ||
    (left.closed &&
      (UNCERTAIN_START.test(right.text) ||
        (atEdge && /^\p{Ll}/u.test(right.text))))
  );
}

function continuity(left: Part, right: Part) {
  if (uncertainBoundary(left, right, true)) return "interrupted";
  if (left.closed) return "break";
  if (
    left.issue ||
    right.issue ||
    Math.abs(left.size - right.size) >= 1 ||
    !(CONTINUATION.test(right.text) || QUANTITY_OR_CLOSE.test(right.text))
  )
    return "interrupted";
  return "join";
}

type Chars = readonly StructuredChar[];
type Band = ReturnType<typeof marginBand>;
const layouts = new WeakMap<
  Chars,
  {
    page: ReturnType<typeof printedPage>;
    band: Band;
  }
>();

function layoutOf(chars: Chars) {
  let layout = layouts.get(chars);
  if (!layout) {
    const page = printedPage(chars);
    layout = { page, band: marginBand(page.lines) };
    layouts.set(chars, layout);
  }
  return layout;
}

function dividePage(chars: Chars, before: Band | null, after: Band | null) {
  const { page, band } = layoutOf(chars);
  const { source, offsets, lines } = page;
  const nearby = new Set([
    ...(before?.values() ?? []),
    ...(after?.values() ?? []),
  ]);
  const { roles, edges } = lineRoles(lines, band, nearby);
  const ranges = sentenceRanges(page, roles, chars);
  const parts: Part[] = [];
  let previous: Part | undefined;
  for (const { start: from, end: to, segment } of ranges) {
    const line = lineIndexAt({ lines }, from);
    const last = lineIndexAt({ lines }, to - 1);
    const marker = source.slice(from, to).match(BULLET)?.[0];
    const start =
      marker && from + marker.length < to ? from + marker.length : from;
    const text = source.slice(start, to).trim();
    const role = roles[line]!;
    const { font, fontSize } = lines[line]!.facts;
    const closed = END.test(segment.trimEnd());
    const after = roles[last + 1];
    let issue: Part["issue"] = null;
    if (role === "formula" || role === "table") issue = role;
    else if (
      role === "body" &&
      ((to >= lines[last]!.end && !closed && after === "formula") ||
        (from === lines[line]!.start &&
          roles[line - 1] === "formula" &&
          CONTINUATION.test(text)))
    )
      issue = "formula";
    else if (
      role === "margin" ||
      (role === "heading" &&
        (from !== lines[line]!.start || to < lines[last]!.end)) ||
      UNRESOLVED_STOP.test(segment)
    )
      issue = "interrupted";
    const part: Part = {
      start: offsets[start]!,
      end: offsets[to - 1]! + 1,
      text,
      preceding: parts.at(-1)?.text ?? "",
      firstLine: line,
      lastLine: last,
      size: fontSize,
      mixedFace: lines
        .slice(line + 1, last + 1)
        .some(
          ({ facts }) =>
            facts.font !== font || Math.abs(facts.fontSize - fontSize) >= 0.5,
        ),
      closed,
      role,
      issue,
    };
    if (role === "body" && previous) {
      const adjacent = parts.at(-1) === previous;
      const above = lines[previous.lastLine]!;
      const column = changesColumn(above, lines[line]!);
      if (column) {
        edges.add(previous.lastLine);
        edges.add(line);
      }
      const edge = column ? continuity(previous, part) : null;
      if (adjacent && edge === "join") {
        previous = {
          ...previous,
          end: part.end,
          lastLine: last,
          closed,
          mixedFace:
            previous.mixedFace ||
            part.mixedFace ||
            above.facts.font !== font ||
            Math.abs(previous.size - fontSize) >= 0.5,
          text: `${previous.text}\n${part.text}`,
        };
        parts[parts.length - 1] = previous;
        continue;
      }
      const interrupted = column
        ? edge !== "break"
        : (adjacent && uncertainBoundary(previous, part)) ||
          (parts.at(-1)?.role === "caption" &&
            !previous.closed &&
            CONTINUATION.test(text));
      if (interrupted) {
        previous.issue ??= "interrupted";
        part.issue ??= "interrupted";
      }
    }
    parts.push(part);
    if (role === "body") previous = part;
  }
  return {
    parts,
    edges: [...edges],
    first: parts.find((part) => part.role === "body"),
    last: previous,
  };
}

const divided = new WeakMap<
  Chars,
  {
    before: Band | null;
    after: Band | null;
    result: ReturnType<typeof dividePage>;
  }
>();

export function pageSentences(
  chars: Chars,
  previous: Chars | null = null,
  next: Chars | null = null,
) {
  const before = previous && layoutOf(previous).band;
  const after = next && layoutOf(next).band;
  const cached = divided.get(chars);
  if (cached && cached.before === before && cached.after === after)
    return cached.result;
  const result = dividePage(chars, before, after);
  divided.set(chars, { before, after, result });
  return result;
}

export function sentenceAt(
  pageIndex: number,
  index: number,
  charsOf: (pageIndex: number) => readonly StructuredChar[] | null,
): SentenceCandidate | Part["issue"] {
  const page = (at: number) => {
    const chars = charsOf(at);
    return (
      chars &&
      pageSentences(chars, at > 0 ? charsOf(at - 1) : null, charsOf(at + 1))
    );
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
  const runs: [PdfRun, ...PdfRun[]] = [run(pageIndex, part)];
  const parts = [part];
  if (part === here.first && pageIndex > 0) {
    const before = page(pageIndex - 1)?.last;
    if (!before) return "interrupted";
    const edge = continuity(before, part);
    if (edge === "interrupted") return edge;
    if (edge === "join") {
      runs.unshift(run(pageIndex - 1, before));
      parts.unshift(before);
    }
  }
  const after = part === here.last ? page(pageIndex + 1)?.first : null;
  if (after) {
    const edge = continuity(part, after);
    if (edge === "interrupted") return edge;
    if (edge === "join") {
      runs.push(run(pageIndex + 1, after));
      parts.push(after);
    }
  }
  return {
    runs,
    parts,
    edge:
      runs.length > 1 ||
      here.edges.some(
        (line) => line >= part.firstLine && line <= part.lastLine,
      ),
  };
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
