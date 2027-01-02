import type { StructuredChar } from "#chars.ts";

import { withWholeRows } from "@zotlit/db/pdf-text/printed-rows";
import { isBlockEnd } from "@zotlit/shared/sentence";

import { pageText } from "#anchor/page-run.ts";
import { fontWeight } from "#chars.ts";
import { isWordBreakingHyphen, readableChars } from "#text-selection.ts";

export interface PrintedLine {
  readonly text: string;
  /** The line ends with a hyphen that is not in the text: the next line has the rest of the word. */
  readonly hyphenDropped: boolean;
  readonly endsParagraph: boolean;
  /** The top of the line, in points from the bottom of the page. */
  readonly y: number;
  readonly fontSize: number;
}

export interface LineOfChars<Char extends StructuredChar> {
  readonly printed: PrintedLine;
  readonly chars: readonly Char[];
}

export const median = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[values.length >> 1]!;

/** Keeps the space after the last character, so that its length is the place of the next one in the line. */
export const textFromStart = (chars: readonly StructuredChar[]): string =>
  chars
    .map(
      ({ c, ignorable, spaceAfter }) =>
        `${ignorable ? "" : c}${spaceAfter ? " " : ""}`,
    )
    .join("")
    .replaceAll(/\s+/gu, " ")
    .trimStart()
    // The fork decomposes each character, such as a Hangul syllable, into its parts.
    .normalize("NFC");

const ENDS_IN_WORD = /\S$/u;

function printedLine(chars: readonly StructuredChar[]): PrintedLine {
  const last = chars.at(-1)!;
  const text = textFromStart(chars);
  const endsWithHyphen =
    last.ignorable === true && isWordBreakingHyphen(last.c);
  const hyphenDropped = endsWithHyphen && ENDS_IN_WORD.test(text);
  return {
    text: endsWithHyphen && !hyphenDropped ? text + last.c : text.trimEnd(),
    hyphenDropped,
    endsParagraph: last.paragraphBreakAfter === true,
    y: Math.max(...chars.map(({ rect }) => rect[3])),
    fontSize: median(chars.map(({ fontSize }) => fontSize)),
  };
}

export function linesOfChars<Char extends StructuredChar>(
  structured: readonly Char[],
): LineOfChars<Char>[] {
  const lines: LineOfChars<Char>[] = [];
  let line: Char[] = [];
  const chars = readableChars(structured);
  for (const [at, char] of chars.entries()) {
    line.push(char);
    if (!char.lineBreakAfter && at < chars.length - 1) continue;
    const printed = printedLine(line);
    if (printed.text !== "") lines.push({ printed, chars: line });
    line = [];
  }
  return lines;
}

export type LineRole =
  | "body"
  | "caption"
  | "heading"
  | "margin"
  | "formula"
  | "table";

export function printedPage(readable: readonly StructuredChar[]) {
  const { source, offsets, lineStarts } = pageText(readable, []);
  const lines = withWholeRows(
    lineStarts.map((start, at) => {
      const end = (lineStarts[at + 1] ?? source.length) - 1;
      const own = readable.slice(offsets[start], offsets[end]! + 1);
      const last = own.at(-1)!;
      const fontSize = median(own.map(({ fontSize }) => fontSize));
      const gap = own.findIndex(
        (char, i) => i > 0 && char.rect[0] - own[i - 1]!.rect[2] > 3 * fontSize,
      );
      return {
        fontSize,
        font: own[own.length >> 1]!.fontName,
        gutter:
          gap < 0
            ? null
            : ([own[gap - 1]!.rect[2], own[gap]!.rect[0]] as const),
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
        rotation: last.rotation,
        baseline: median(own.map(({ baseline }) => baseline)),
      };
    }),
  ).map(({ start, end, ...facts }) => ({ pageIndex: 0, start, end, facts }));
  return { source, offsets, lines };
}

type Line = ReturnType<typeof printedPage>["lines"][number];

const CAPTION_LABEL =
  /^(?:(?:f\s*i\s*g(?:\s*u\s*r\s*e)?|t\s*a\s*b\s*l\s*e)\.?\s*\d+[a-z]?|[图圖表]\s*\d+)(?=\s|[.:：。](?!\d)|$)/iu;
const PANELS = /^(?:\([a-z]\)\s*)+$/iu;
const NOTE = /^(?:\d{1,3}|[*†‡])\s*[\p{Lu}\p{sc=Han}]/u;
const SECTION =
  /^(?:[一二三四五六七八九十百]+、|\d+(?:\.\d+)*(?:[.、]\s*|\.\d+\s+)[\p{sc=Han}\p{Lu}])/u;
const KEYWORDS = /^(?:\[?key\s*words?\b|[【[]?[关關][键鍵][词詞])/iu;
export const BULLET = /^(?:[•●▪◦‣]|\(\d+\)(?=\s+\p{Lu}))\s*/u;
const EQUATION_NUMBER = /^\(\d+[a-z]?\)$/u;
const SERIES = /,\s*(?:\.\s+[.·]\s*[.·]|·\s*·\s*·)/u;
export const END = /[.!?。！？]["”’')\]）」』]*(?:\s?\[[\d, –-]+\]|\d+)?$/u;

const FORMULA = /[=∑∫√≤≥≡∂∏∞±×→]/u;
const CELLS = /(?:^|\s)(?:[−+-]?\d+(?:[.,]\d+)?%?\s+){2}[−+-]?\d/u;
const GROUPED_COUNT = /\b\d{1,3}(?:\s\d{3}){2,}\s+\p{L}/u;

export function displayIssue(line: string) {
  if (CELLS.test(line) && !GROUPED_COUNT.test(line)) return "table";
  if (!FORMULA.test(line)) return null;
  const words = line.match(/\p{L}{3,}/gu)?.length ?? 0;
  if (words > 0 && /\bp\s*[=<>≤≥]\s*(?:\d|$)/iu.test(line)) return null;
  return words < 3 ? "formula" : null;
}

const width = ({ box }: Line["facts"]) => box[2] - box[0];

function nextRow(above: Line["facts"], below: Line["facts"]) {
  const drop = above.baseline - below.baseline;
  return drop > 0 && drop < 2 * above.fontSize;
}

function sameLeading(above: Line["facts"], below: Line["facts"]) {
  return (
    Math.abs(above.fontSize - below.fontSize) < 0.5 && nextRow(above, below)
  );
}

function aligned(above: Line["facts"], below: Line["facts"]) {
  return (
    Math.abs(above.box[0] - below.box[0]) < above.fontSize &&
    nextRow(above, below)
  );
}

function stacked(above: Line["facts"], below: Line["facts"]) {
  return (
    above.font === below.font &&
    Math.abs(above.fontSize - below.fontSize) < 0.5 &&
    aligned(above, below)
  );
}

function sidebars(lines: readonly Line[]) {
  let column: Line["facts"] | undefined;
  const rows = new Set<Line>();
  for (let i = 1; i < lines.length; i++) {
    const above = lines[i - 1]!.facts;
    const below = lines[i]!.facts;
    if (!stacked(above, below)) continue;
    rows.add(lines[i - 1]!);
    rows.add(lines[i]!);
    const narrower = width(above) < width(below) ? above : below;
    if (!column || width(narrower) > width(column)) column = narrower;
  }
  return [...rows].filter(
    ({ facts }) =>
      column !== undefined &&
      facts.fontSize <= column.fontSize - 1 &&
      width(facts) < 0.65 * width(column) &&
      (facts.box[2] < column.box[0] || facts.box[0] > column.box[2]),
  );
}

export function marginBand(lines: readonly Line[]) {
  const heights = lines.map(({ facts }) => facts.baseline);
  const top = Math.max(...heights);
  const bottom = Math.min(...heights);
  const depth = (top - bottom) / 10;
  const band = new Map<Line, string>();
  for (const line of lines) {
    const { baseline, fontSize, text, box } = line.facts;
    if (baseline < top - depth && baseline > bottom + depth) continue;
    const shape = text.replaceAll(/\d+/gu, "#").replaceAll(/\s+/gu, "");
    band.set(
      line,
      [
        Math.round(baseline),
        Math.round(box[0]),
        Math.round(fontSize * 2),
        shape,
      ].join(":"),
    );
  }
  return band;
}

function pageMargins(lines: readonly Line[], size: number) {
  const margins = new Set(sidebars(lines));
  const byHeight = lines.toSorted((a, b) => b.facts.box[3] - a.facts.box[3]);
  for (const edge of [byHeight, byHeight.toReversed()]) {
    if (edge.length < 2) break;
    const outer = edge[0]!.facts;
    const inner = edge[1]!.facts;
    const sameRow = Math.abs(inner.baseline - outer.baseline) < size / 2;
    const banner = sameRow && width(inner) > width(outer) ? inner : outer;
    const { gutter } = banner;
    if (/^\d+$/u.test(outer.text)) {
      margins.add(edge[0]!);
      if (sameRow) margins.add(edge[1]!);
      continue;
    }
    if (
      banner.endsParagraph &&
      gutter &&
      gutter[1] - gutter[0] > width(banner) / 3
    ) {
      margins.add(edge[0]!);
      if (
        sameRow ||
        (outer.fontSize < size && !inner.endsParagraph && stacked(inner, outer))
      )
        margins.add(edge[1]!);
      continue;
    }
    for (let i = 0; i < edge.length - 2; i++) {
      const box = edge[i]!.facts.box;
      if (Math.abs(box[3] - edge[0]!.facts.box[3]) > size * 2) break;
      const next = edge[i + 1]!.facts.box;
      const gap = Math.max(box[1] - next[3], next[1] - box[3]);
      const leading = Math.abs(next[3] - edge[i + 2]!.facts.box[3]);
      if (gap > size && Math.abs(box[3] - next[3]) > leading) {
        const body = edge[i + 1]!.facts;
        if (
          outer.font === body.font &&
          Math.abs(outer.fontSize - body.fontSize) < 0.5 &&
          Math.abs(outer.box[0] - body.box[0]) < size &&
          Math.abs(outer.box[2] - body.box[2]) < size
        )
          break;
        for (const line of edge.slice(0, i + 1)) margins.add(line);
        break;
      }
    }
  }
  return margins;
}

function tableLines(lines: readonly Line[]) {
  const table = new Set<Line>();
  let first = 0;
  let rows = 0;
  for (const [at, line] of lines.entries()) {
    const { gutter, box, fontSize, baseline } = line.facts;
    const start = lines[first]!.facts;
    const previous = lines[at - 1]?.facts;
    const drop = (previous?.baseline ?? baseline) - baseline;
    if (
      rows >= 2 &&
      lines[at + 1]?.facts.gutter &&
      previous &&
      !previous.endsParagraph &&
      previous.font === line.facts.font &&
      Math.abs(previous.fontSize - fontSize) < 0.5 &&
      Math.abs(lines[at - 2]!.facts.baseline - previous.baseline - drop) < 0.5
    ) {
      table.add(line);
      continue;
    }
    const sameRowGroup =
      start.gutter &&
      drop > 0 &&
      drop <= 2.5 * fontSize &&
      (gutter
        ? (Math.abs(start.box[0] - box[0]) < fontSize ||
            Math.abs(start.gutter[1] - gutter[1]) < fontSize) &&
          Math.max(start.gutter[0], gutter[0]) <
            Math.min(start.gutter[1], gutter[1])
        : box[0] > start.gutter[0] &&
          box[2] <=
            Math.max(start.box[2], lines[at - 1]!.facts.box[2]) + fontSize);
    if (!sameRowGroup) {
      first = at;
      rows = 0;
    }
    if (gutter) rows++;
    if (rows === 2 && gutter) {
      for (const member of lines.slice(first, at)) table.add(member);
    }
    if (rows >= 2) table.add(line);
  }
  return table;
}

function heading(
  lines: readonly Line[],
  at: number,
  { size, margins }: { size: number; margins: ReadonlySet<Line> },
) {
  const { facts } = lines[at]!;
  const { text, endsParagraph, fontSize, box } = facts;
  const before = lines[at - 1]?.facts;
  const next = lines[at + 1]?.facts;
  if (endsParagraph && KEYWORDS.test(text)) return true;
  if (END.test(text)) return false;
  if (
    before &&
    KEYWORDS.test(before.text) &&
    Math.abs(before.box[0] - box[0]) < size / 2 &&
    before.baseline - facts.baseline < 2 * size
  )
    return true;
  if (
    endsParagraph &&
    SECTION.test(text) &&
    (!before || before.endsParagraph || END.test(before.text))
  )
    return true;
  if (!next || margins.has(lines[at + 1]!)) return false;
  if (
    endsParagraph &&
    width(facts) + size < width(next) &&
    (fontSize >= Math.max(size, next.fontSize) + 1 ||
      fontWeight(facts.font).bold)
  )
    return true;
  if (!before || Math.abs(box[0] - next.box[0]) > size / 2) return false;
  const above = lines[at - 2]?.facts;
  const indent =
    box[0] - Math.min(before.box[0], above?.box[0] ?? before.box[0]);
  return (
    indent > size && width(facts) < 0.65 * Math.max(width(before), width(next))
  );
}

function separateFurniture(lines: readonly Line[], roles: LineRole[]) {
  const pairs = lines.flatMap((line, i) =>
    roles[i] === "body" &&
    roles[i + 1] === "body" &&
    stacked(line.facts, lines[i + 1]!.facts)
      ? [i]
      : [],
  );
  const faces = Map.groupBy(pairs, (i) => lines[i]!.facts.font);
  const body = [...faces.values()].sort((a, b) => b.length - a.length)[0];
  if (!body) return;
  const heights = body.flatMap((i) => [
    lines[i]!.facts.baseline,
    lines[i + 1]!.facts.baseline,
  ]);
  const top = Math.max(...heights);
  const bottom = Math.min(...heights);
  const first = roles.lastIndexOf("margin", body[0]) + 1;
  const last = body.at(-1)! + 1;
  for (const [start, end] of [
    [0, first],
    [last + 1, lines.length],
  ] as const) {
    if (
      !roles
        .slice(start, end)
        .some((role) => role === "margin" || role === "caption")
    )
      continue;
    const side = lines.slice(start, end);
    if (
      side.some(
        ({ facts }) => facts.baseline <= top && facts.baseline >= bottom,
      )
    )
      continue;
    const outOfOrder =
      start === 0
        ? side.some(({ facts }) => facts.baseline < bottom)
        : lines[start]!.facts.baseline > top;
    if (!outOfOrder) continue;
    for (let i = start; i < end; i++)
      if (roles[i] === "body") roles[i] = "margin";
  }
}

export function lineRoles(
  lines: readonly Line[],
  band: ReadonlyMap<Line, string>,
  nearby: ReadonlySet<string>,
) {
  const size = median(lines.map(({ facts }) => facts.fontSize));
  const margins = pageMargins(lines, size);
  for (const [line, shape] of band) {
    if (size - line.facts.fontSize >= 0.5 || nearby.has(shape))
      margins.add(line);
  }
  const table = tableLines(lines);
  let caption = false;
  let note: Line["facts"] | undefined;
  const roles = lines.map<LineRole>((line, at) => {
    const { facts } = line;
    const { text, fontSize } = facts;
    const before = lines[at - 1]?.facts;
    if (note && sameLeading(note, facts)) {
      note = facts;
      return "margin";
    }
    note = undefined;
    if (table.has(line)) {
      caption = false;
      return "table";
    }
    if (margins.has(line)) return "margin";
    const display = displayIssue(text);
    const startsBlock =
      !before || before.endsParagraph || END.test(before.text);
    const label = text.match(CAPTION_LABEL)?.[0];
    if (caption && label && before && sameLeading(before, facts))
      return "caption";
    if (display || !before || before.endsParagraph || !aligned(before, facts))
      caption = false;
    if (
      (table.has(lines[at + 1]!) &&
        (facts.fontSize < size - 0.5 || fontWeight(facts.font).bold)) ||
      (label !== undefined &&
        (HAN.test(label) ||
          /^\p{L}\s+\p{L}/u.test(label) ||
          fontWeight(facts.font).bold ||
          /^\s*(?:[.:：。]|$)/u.test(text.slice(label.length))) &&
        (startsBlock ||
          before.baseline <= facts.baseline ||
          before.baseline - facts.baseline > 2 * fontSize ||
          Math.abs(before.fontSize - fontSize) > 0.5))
    )
      caption = true;
    if (caption || PANELS.test(text)) return "caption";
    if (heading(lines, at, { size, margins })) return "heading";
    if (
      at >= lines.length / 2 - 1 &&
      NOTE.test(text) &&
      (fontSize < size - 0.5 || (before?.endsParagraph && !HAN.test(text)))
    ) {
      note = facts;
      return "margin";
    }
    if (EQUATION_NUMBER.test(text) || SERIES.test(text)) return "formula";
    return display ?? "body";
  });
  for (let i = lines.length - 2; i >= 0; i--) {
    if (roles[i] !== "body" || roles[i + 1] !== "heading") continue;
    const { facts } = lines[i]!;
    if (
      !facts.endsParagraph &&
      facts.fontSize > size &&
      stacked(facts, lines[i + 1]!.facts)
    )
      roles[i] = "heading";
  }
  separateFurniture(lines, roles);
  const bodySize = ({ facts }: Line) => Math.abs(facts.fontSize - size) < 0.5;
  const edges = new Set([
    lines.findIndex(bodySize),
    lines.findLastIndex(bodySize),
    roles.indexOf("body"),
    roles.lastIndexOf("body"),
  ]);
  return { roles, edges };
}

const HAN = /\p{sc=Han}/u;

export function changesColumn(line: Line, next: Line) {
  return (
    next.facts.baseline >= line.facts.baseline &&
    next.facts.box[0] - line.facts.box[2] > line.facts.fontSize
  );
}

export function insideParentheses(left: string, right: string) {
  return /[（(][^()（）]*$/u.test(left) && /^[^()（）]*[）)]/u.test(right);
}

export function endsBlock(lines: readonly Line[], at: number) {
  const line = lines[at]!;
  const next = lines[at + 1]!;
  if (changesColumn(line, next)) return true;
  if (BULLET.test(next.facts.text)) return true;
  if (!isBlockEnd(line, next)) return false;
  const before = lines[at - 1]?.facts;
  const current = line.facts;
  if (
    before &&
    !before.endsParagraph &&
    !END.test(current.text) &&
    before.font === current.font &&
    current.font === next.facts.font &&
    Math.abs(current.box[0] - next.facts.box[0]) < current.fontSize / 2 &&
    Math.abs(before.box[2] - next.facts.box[2]) < current.fontSize &&
    current.baseline > next.facts.baseline &&
    current.baseline - next.facts.baseline < 2 * current.fontSize
  )
    return false;
  if (insideParentheses(line.facts.text, next.facts.text)) return false;
  return !(
    HAN.test(line.facts.text) &&
    /^\p{Lu}/u.test(next.facts.text) &&
    HAN.test(next.facts.text) &&
    !END.test(line.facts.text) &&
    Math.abs(line.facts.fontSize - next.facts.fontSize) < 0.5
  );
}
