import { regex } from "@zotlit/config/regex";
import type { FontFacts, LineFacts } from "@zotlit/db/pdf-record";

import type { Anchor } from "./anchors.ts";
import { letterKey } from "./anchors.ts";
import type { OutlinePage } from "./layout.ts";

export interface GeneratedEntry {
  readonly title: string;
  /** From 1. */
  readonly level: number;
  /** From 0. */
  readonly pageIndex: number;
  /** The top of the first line of the heading: a y value in points of the user space of the page. */
  readonly top: number;
}

type NumberingFamily =
  | "part"
  | "chapter"
  | "dotted"
  | "dot"
  | "bare"
  | "paren"
  | "chinese"
  | "chineseParen"
  | "roman"
  | "letter"
  | "letterParen"
  | "keyword"
  | "none";

interface Numbering {
  readonly family: NumberingFamily;
  /** The number, such as 2.1, for the families that a dotted number can continue. */
  readonly number?: string;
}

interface Heading extends Numbering {
  readonly title: string;
  readonly pageIndex: number;
  readonly top: number;
  readonly source: Anchor["source"] | "model";
  /** The level that the PDF names, or 0. */
  readonly anchorLevel: number;
  /** 0 until a rule gives it. */
  level: number;
  /** A heading of a larger or a heavier font has a higher rank. */
  readonly rank: number;
  readonly halfPoints: number;
  readonly style: string;
}

const PART = /^part\s+(?:[IVX]+|\d+)\b|^第.{1,3}[部篇]/iu;
const CHAPTER = regex.as<string, { captures: [string | undefined] }>(
  "^(?:chapter\\s+(\\d+)\\b|appendix\\s+[A-Z\\d]\\b|第.{1,3}章)",
  "iu",
);
const DOTTED = regex.as<string, { captures: [string] }>(
  "^(\\d{1,2}(?:\\s*\\.\\s*\\d{1,2}){1,4})(?:[.\\s、]|$)",
  "u",
);
const SINGLE = regex("^(\\d{1,2})\\s*([.、]|\\s)\\s*\\S", "u");
const OTHER_FAMILIES: readonly (readonly [NumberingFamily, RegExp])[] = [
  ["paren", /^(?:\(\d{1,2}\)|\d{1,2}\))/u],
  ["chinese", /^[一二三四五六七八九十]{1,3}[、.\s]/u],
  ["chineseParen", /^\([一二三四五六七八九十]{1,3}\)/u],
  ["roman", /^[IVX]{1,5}[.\s]\s*\S/u],
  ["letter", /^[A-Z]\.\s+\S/u],
  ["letterParen", /^\(?[a-zA-Z]\)\s*\S/u],
  [
    "keyword",
    /^\s*(?:#\s*)?(?:abstract|summary|resumen|resumo|r[eé]sum[eé]|introduction|background|methods?|materials?\s+and\s+methods?|methodology|results?|results?\s+and\s+discussion|discussion|conclusions?|concluding\s+remarks?|acknowledg(?:e)?ments?|references?|bibliography|notes?|appendix|appendices|funding|ethics|conflicts?\s+of\s+interest|competing\s+interests?|data\s+availability|supplementary\s+(?:information|materials?|data)?|figure\s+legends?|key\s+messages?|policy\s+points?|author\s+contributions?|additional\s+information|reporting\s+summary|摘要|引言|前言|绪论|材料与方法|资料与方法|方法|结果|讨论|结论|结语|致谢|参考文献|附录|초록|요약|핵심요약|서론|배경|연구\s*방법|방법|연구\s*결과|결과|고찰|논의|결론|참고문헌|감사의\s*글|부록|要旨|はじめに|序論|背景|方法|結果|考察|結論|おわりに|謝辞|参考文献|引用・参考文献)\s*[:：.]?\s*$/iu,
  ],
];

const ANCHOR_VOTES = { contents: 1, tag: 2 };

function numberingOf(text: string): Numbering {
  if (PART.test(text)) return { family: "part" };
  const chapter = CHAPTER.exec(text);
  if (chapter) return { family: "chapter", number: chapter[1] };
  const dotted = DOTTED.exec(text);
  if (dotted)
    return { family: "dotted", number: dotted[1].replaceAll(/\s/g, "") };
  const single = SINGLE.exec(text);
  if (single)
    return {
      family: single[2].trim() === "" ? "bare" : "dot",
      number: single[1],
    };
  const other = OTHER_FAMILIES.find(([, pattern]) => pattern.test(text));
  return { family: other?.[0] ?? "none" };
}

function boldness(fontName: string): number {
  if (/bold|\.b|black|heavy|semib|demi|cmbx|\bb\d|w6|w7|w8/i.test(fontName))
    return 2;
  return /medi/i.test(fontName) ? 1 : 0;
}

function newHeading(
  found: Pick<Heading, "title" | "pageIndex" | "source" | "anchorLevel">,
  first: LineFacts,
  fontName: string,
): Heading {
  const text = found.title.normalize("NFKC").trim();
  const isCapitals =
    text === text.toUpperCase() && /[A-Z].*[A-Z].*[A-Z]/.test(text);
  const isItalic = /ital|obli|slant|cmti/i.test(fontName);
  const halfPoints = Math.round(first.fontSize * 2);
  const rank =
    halfPoints * 16 +
    boldness(fontName) * 4 +
    Number(isCapitals) * 2 -
    Number(isItalic);
  return {
    ...found,
    ...numberingOf(text),
    top: first.box[3],
    level: found.anchorLevel,
    rank,
    halfPoints,
    style: `${rank}/${first.font}`,
  };
}

function continuesLine(previous: LineFacts, next: LineFacts): boolean {
  const gap = previous.box[1] - next.box[3];
  return (
    previous.font === next.font &&
    Math.abs(previous.fontSize - next.fontSize) < 0.6 &&
    gap > -0.6 * next.fontSize &&
    gap < 1.3 * next.fontSize
  );
}

/** Whether the next line belongs to the title of the anchor, of which `title` is read. */
function continuesAnchor(anchor: Anchor, title: string, next: string): boolean {
  const target = letterKey(anchor.title);
  const before = letterKey(title);
  const after = before + letterKey(next);
  return (
    !before.endsWith(target) &&
    (target.startsWith(after) || after.endsWith(target))
  );
}

export interface DecodeSource {
  readonly pages: readonly OutlinePage[];
  readonly fonts: readonly FontFacts[];
  /** For each page, whether each line is a heading. */
  readonly headings: readonly (readonly boolean[])[];
  /** The first anchor of a line has priority. */
  readonly anchors: readonly Anchor[];
}

function collectHeadings({
  pages,
  fonts,
  headings,
  anchors,
}: DecodeSource): Heading[] {
  const anchorsOfPage = Map.groupBy(anchors, ({ pageIndex }) => pageIndex);
  const found: Heading[] = [];
  for (const [pageIndex, { lines }] of pages.entries()) {
    const isHeading = headings[pageIndex]!;
    const anchorOfLine = new Map(
      (anchorsOfPage.get(pageIndex) ?? [])
        .toReversed()
        .map((anchor) => [anchor.line, anchor]),
    );
    for (let index = 0; index < lines.length; index++) {
      const anchor = anchorOfLine.get(index);
      if (!anchor && !isHeading[index]) continue;
      const first = lines[index]!;
      let title = first.text;
      for (; index + 1 < lines.length; index++) {
        const line = lines[index]!;
        const next = lines[index + 1]!;
        const continues =
          !anchorOfLine.has(index + 1) &&
          (anchor
            ? continuesAnchor(anchor, title, next.text)
            : isHeading[index + 1]! &&
              continuesLine(line, next) &&
              numberingOf(next.text.normalize("NFKC").trim()).family ===
                "none");
        if (!continues) break;
        title += (line.hyphenDropped ? "" : " ") + next.text;
      }
      found.push(
        newHeading(
          {
            title: (anchor?.title ?? title).trim().normalize("NFC"),
            pageIndex,
            source: anchor?.source ?? "model",
            anchorLevel: anchor?.level ?? 0,
          },
          first,
          fonts[first.font]!.name,
        ),
      );
    }
  }
  return found;
}

const upperMedian = (sorted: readonly number[]): number =>
  sorted[sorted.length >> 1]!;

/** The level of each numbering family in one chapter. `base` is the level below the chapter. */
function familyLevels(
  chapter: readonly Heading[],
  base: number,
): Partial<Record<NumberingFamily, number>> {
  const of = (family: NumberingFamily): Heading[] =>
    chapter.filter((heading) => heading.family === family);
  const has = (family: NumberingFamily): boolean => of(family).length > 0;
  const sizes = (family: NumberingFamily): number[] =>
    of(family)
      .map(({ halfPoints }) => halfPoints)
      .toSorted((a, b) => a - b);
  const singleLevel = (family: "dot" | "bare"): number => {
    if (base > 1 || !has(family) || has("dotted")) return base;
    const size = upperMedian(sizes(family));
    const restarts =
      of(family).filter(({ number }) => number === "1").length >= 2;
    const isBelow =
      restarts ||
      (sizes("none").at(-1) ?? 0) >= size + 3 ||
      (family === "bare" && has("dot") && size <= upperMedian(sizes("dot")));
    return isBelow ? 2 : 1;
  };
  const dot = singleLevel("dot");
  const bare = singleLevel("bare");
  return {
    dot,
    bare,
    roman: base,
    chinese: base,
    chineseParen: base + 1,
    keyword: base,
    paren:
      Math.max(dot, bare) +
      (has("dotted") && !has("dot") && !has("bare") ? 2 : 1),
    letter: base + Number(has("roman") || has("dot") || base > 1),
    letterParen: base + (has("dot") || has("dotted") || has("paren") ? 2 : 1),
  };
}

/** Gives each numbered heading its level, and returns the level that each style has most. */
function applyNumbering(
  chapter: readonly Heading[],
  base: number,
): Map<string, number> {
  const levels = familyLevels(chapter, base);
  const votes = new Map<string, Map<number, number>>();
  for (const heading of chapter) {
    if (heading.level === 0)
      heading.level =
        heading.family === "dotted"
          ? base + heading.number!.split(".").length - 1
          : (levels[heading.family] ?? 0);
    if (heading.level === 0) continue;
    const tally = votes.get(heading.style) ?? new Map<number, number>();
    const weight =
      heading.source === "model"
        ? 1
        : ANCHOR_VOTES[heading.source] * (chapter.length + 1);
    tally.set(heading.level, (tally.get(heading.level) ?? 0) + weight);
    votes.set(heading.style, tally);
  }
  return new Map(
    [...votes].map(([style, tally]) => [
      style,
      [...tally].toSorted((a, b) => b[1] - a[1])[0]![0],
    ]),
  );
}

const startsChapter = ({ family }: Heading): boolean =>
  family === "chapter" || family === "part";

interface Nesting {
  /** The level below the chapter. */
  readonly base: number;
  readonly levelOfStyle: ReadonlyMap<string, number>;
}

/** How many of the open headings stay open above this one. */
function depthBelow(
  open: readonly Heading[],
  heading: Heading,
  { base, levelOfStyle }: Nesting,
): number {
  const { anchorLevel, family, number, level, style, rank } = heading;
  if (anchorLevel > 0) {
    const above = open.findLastIndex(
      (other) => other.anchorLevel < anchorLevel,
    );
    return Math.min(above + 1, anchorLevel - 1);
  }
  if (family === "dotted") {
    const parent = open.findLastIndex(
      (other) =>
        other.number !== undefined && number!.startsWith(`${other.number}.`),
    );
    if (parent >= 0) return parent + 1;
    const hasNumbers = open.some((other) => other.number !== undefined);
    return (hasNumbers ? base : level) - 1;
  }
  const known = level > 0 ? level : levelOfStyle.get(style);
  if (known !== undefined) return known - 1;
  let depth = open.length;
  while (depth >= base && open[depth - 1]!.rank <= rank) depth--;
  return Math.min(depth, Math.max(base, 4) - 1);
}

/** Puts the headings of the PDF and those of the model into one outline, in reading order. */
export function decodeOutline(source: DecodeSource): GeneratedEntry[] {
  const headings = collectHeadings(source);
  const open: Heading[] = [];
  for (let start = 0; start < headings.length;) {
    const next = headings.findIndex(
      (heading, index) => index > start && startsChapter(heading),
    );
    const end = next < 0 ? headings.length : next;
    const first = headings[start]!;
    const hasRoot = startsChapter(first);
    if (hasRoot && first.level === 0)
      first.level =
        first.family === "chapter" && open[0]?.family === "part" ? 2 : 1;
    const base = hasRoot ? first.level + 1 : 1;
    const levelOfStyle = applyNumbering(
      headings.slice(start + Number(hasRoot), end),
      base,
    );
    for (const heading of headings.slice(start, end)) {
      open.length = Math.min(
        open.length,
        depthBelow(open, heading, { base, levelOfStyle }),
      );
      heading.level = open.length + 1;
      if (!levelOfStyle.has(heading.style) && !startsChapter(heading))
        levelOfStyle.set(heading.style, heading.level);
      open.push(heading);
    }
    start = end;
  }
  return headings.map(({ title, level, pageIndex, top }) => ({
    title,
    level,
    pageIndex,
    top,
  }));
}
